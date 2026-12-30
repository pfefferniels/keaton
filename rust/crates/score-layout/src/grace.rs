//! Grace notes in the line-up: the line-up
//! leaves notes and rests with P7 >= 64 out of its events; this pass places every group of
//! them in front of the note it ornaments. It collects the item before the group (the
//! "before" anchor), the group, and the item at the next x (the "after" anchor), gives each
//! a left and a right width, shrinks a group that does not fit between its anchors, and
//! writes the grace notes' P3 from the after anchor leftwards.
//!
//! Lists are 1-based as in the engine; index 0 holds the zero a fresh engine has there.

use std::collections::BTreeMap;

use score_format::total_order;

use crate::events::LONG_VALUE;
use crate::num::{amod, wide};
use crate::rows::{hangs_between, Row, BARLINE, METER};

/// Accidental widths by 1 + P5 mod 10.
const ACCIDENTAL: [f32; 12] = [0.0, 1.0, 4.2, 4.6, 4.2, 5.7, 4.6, 0.0, 0.0, 0.0, 0.0, 0.0];
/// The left width of everything but notes and barlines.
const LEFT: f32 = 1.2;
/// Entries beyond this x get no shared widths and no place in the order.
const FURTHEST: f32 = 9999.0;
/// The kind of an anchor that stands for the start or end of the staff.
const VIRTUAL: i32 = -99;

/// Whether the item belongs to a grace group: a note or rest with P7 >= 64.
fn is_grace(row: &Row) -> bool {
    row.code() < 3 && row.par(7) >= LONG_VALUE
}

/// Whether a meter stands in its normal place: P4, P14 and P15 are 0.
fn plain_meter(row: &Row) -> bool {
    let n = row.len();
    (n < 15 || row.par(15) == 0.0) && row.par(4) == 0.0 && (n < 14 || row.par(14) == 0.0)
}

/// Items the scans for anchors pass over: those that hang between others, and displaced
/// meters.
fn is_spacer(row: &Row) -> bool {
    let code = row.code();
    hangs_between(code) || (code == METER && !plain_meter(row))
}

/// A grace note or an anchor of a grace group. The steps of [`GracePass`] change all fields
/// but `kind` and `staff`, and `barlines_between` replaces an anchor.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Entry {
    /// The item's P3; for a grace note, from the step `provisional` on, its new P3 to be.
    x: f32,
    /// The 1-based item whose P3 the entry stands for; `None` for a virtual anchor.
    item: Option<usize>,
    /// The staff of the group, also for an anchor taken from a barline of another staff.
    staff: i32,
    /// The item number, 1 for a virtual anchor or a barline put in place of an anchor.
    /// The step `sort` negates it, and `shrink_groups` sets an after anchor's to 1 when
    /// its groups are done.
    mark: i64,
    /// The code of a grace note, -code for an after anchor, -100-code for a before
    /// anchor, and `VIRTUAL` for either anchor at an end of the staff.
    kind: i32,
    /// The room needed left of `x`, in P3 units; 0 until the step `widths`.
    left: f32,
    /// The room needed right of `x`, in P3 units; 0 until the step `widths`.
    right: f32,
}

/// The state of one grace-note pass over the staves `lo..=hi`. [`GracePass::run`] takes `e`
/// through these steps:
///
/// 1. `collect_bars` and `collect_groups` fill `bars` and `e` from the rows;
/// 2. `snap` makes nearly equal `x` equal, `provisional` puts the grace notes close
///    before their after anchor, and `barlines_between` replaces anchors by barlines
///    nearer to them;
/// 3. `widths` sets `left` and `right` by the item, `sort` gives the order by x in which
///    `group_widths` evens them out and `join_before_anchors` moves before anchors, and
///    `shrink_groups` scales them down where the room is short;
/// 4. `place` works out the final `x` and writes it to the rows.
pub struct GracePass<'a> {
    /// The file's rows, sorted, with everything but grace notes lined up.
    rows: &'a mut [Row],
    lo: i32,
    hi: i32,
    /// The right limit of the line, the after anchor of a group that ends its staff.
    right_limit: f32,
    /// The staff step by staff; 25 for a staff that is not in it.
    steps: &'a BTreeMap<i32, f32>,
    /// The groups in item order, each its before anchors, its grace notes and its after
    /// anchors; index 0 is unused.
    e: Vec<Entry>,
    /// P3 and item number (1-based) of the system's barlines, one per P3.
    bars: Vec<(f32, usize)>,
}

impl<'a> GracePass<'a> {
    /// A pass over the staves `lo..=hi` that has not run yet; `rows` are sorted and lined
    /// up.
    pub fn new(rows: &'a mut [Row], (lo, hi): (i32, i32), right_limit: f32, steps: &'a BTreeMap<i32, f32>) -> Self {
        GracePass { rows, lo, hi, right_limit, steps, e: Vec::new(), bars: Vec::new() }
    }

    /// Item `i` (1-based).
    fn item(&self, i: usize) -> &Row {
        &self.rows[i - 1]
    }

    /// Appends an entry for `item`, at its P3 and staff or at the x and staff of `at`.
    fn add(&mut self, item: Option<usize>, kind: i32, at: Option<(f32, i32)>) {
        let (x, staff) = match (item, at) {
            (_, Some(at)) => at,
            (Some(i), None) => (self.item(i).x(), self.item(i).staff()),
            (None, None) => (0.0, 0),
        };
        let mark = item.map_or(1, |i| i as i64);
        self.e.push(Entry { x, item, staff, mark, kind, left: 0.0, right: 0.0 });
    }

    /// Moves the grace notes of the system: sets their P3, and nothing else.
    pub fn run(&mut self) {
        self.e = vec![Entry { x: 0.0, item: None, staff: 0, mark: 0, kind: 0, left: 0.0, right: 0.0 }];
        self.collect_bars();
        self.collect_groups();
        if self.e.len() == 1 {
            // The grace notes are on staves the line-up passed over.
            return;
        }
        self.snap();
        self.provisional();
        self.barlines_between();
        self.widths();
        let mut order = self.sort();
        self.group_widths(&order);
        self.join_before_anchors(&mut order);
        self.shrink_groups();
        self.place();
    }

    /// Fills `bars` with the system's barlines, the first of those less than 0.005 apart.
    fn collect_bars(&mut self) {
        for i in 1..=self.rows.len() {
            let row = self.item(i);
            if (self.lo..=self.hi).contains(&row.staff()) && row.code() == BARLINE {
                let x = row.x();
                if !self.bars.iter().any(|(b, _)| (wide(x) - wide(*b)).abs() < wide(0.005)) {
                    self.bars.push((x, i));
                }
            }
        }
    }

    /// Fills `e` with the grace groups of the system.
    fn collect_groups(&mut self) {
        let n = self.rows.len();
        let mut i = 1;
        while i <= n {
            let row = self.item(i);
            if row.staff() > self.hi {
                return;
            }
            if row.staff() < self.lo || !is_grace(row) {
                i += 1;
                continue;
            }
            match self.group(i) {
                Some(next) => i = next,
                None => return,
            }
        }
    }

    /// Appends the grace group that starts at item `i`. Its before anchors are the
    /// nearest earlier item of the staff that is no spacer, with the notes and rests at
    /// its x if it is one, or a virtual anchor at 0. Its after anchors are the next such
    /// item and the notes and rests at its x, or a virtual one at the right limit.
    ///
    /// Returns the next item to look at, `None` at the end of the file. After a group
    /// that ends its staff that is the second item of the next one.
    fn group(&mut self, mut i: usize) -> Option<usize> {
        let n = self.rows.len();
        let staff = self.item(i).staff();
        let mut j = i - 1;
        while j > 0 && self.item(j).staff() == staff && is_spacer(self.item(j)) {
            j -= 1;
        }
        if j == 0 || self.item(j).staff() != staff {
            self.add(None, VIRTUAL, Some((0.0, staff)));
        } else {
            loop {
                let code = self.item(j).code();
                self.add(Some(j), -100 - code, None);
                if code > 2 {
                    break;
                }
                j -= 1;
                if j < 1 {
                    break;
                }
                let prev = self.item(j);
                let last_x = self.e[self.e.len() - 1].x;
                if prev.staff() != staff || prev.x() != last_x || prev.code() > 2 {
                    break;
                }
            }
        }
        let code = self.item(i).code();
        self.add(Some(i), code, None);
        loop {
            i += 1;
            if i > n || self.item(i).staff() != staff {
                self.add(None, VIRTUAL, Some((self.right_limit, staff)));
                return Some(i + 1);
            }
            let row = self.item(i);
            if is_grace(row) {
                let code = row.code();
                self.add(Some(i), code, None);
                continue;
            }
            if !is_spacer(row) {
                break;
            }
        }
        let anchor_x = self.item(i).x();
        loop {
            let code = self.item(i).code();
            self.add(Some(i), -code, None);
            loop {
                i += 1;
                if i > n {
                    return None;
                }
                let row = self.item(i);
                if row.staff() != staff || row.x() != anchor_x {
                    return Some(i);
                }
                if row.code() < 3 {
                    break;
                }
            }
        }
    }

    /// Entries less than 0.01 apart move to the x of the first of them.
    fn snap(&mut self) {
        for k in 1..self.e.len() {
            let v = self.e[k].x;
            let near = |later: &&mut Entry| (wide(later.x) - wide(v)).abs() < wide(0.01);
            self.e[k + 1..].iter_mut().filter(near).for_each(|later| later.x = v);
        }
    }

    /// Grace notes go 0.11 apart in front of their after anchor, chords together.
    fn provisional(&mut self) {
        let last = self.e.len() - 1;
        let mut prev = 0.0f32;
        let mut cur = self.e[last].x;
        for c in (1..last).rev() {
            if self.e[c].kind < 0 {
                prev = 0.0;
                cur = self.e[c].x;
                continue;
            }
            if prev != self.e[c].x {
                cur -= 0.11;
            }
            prev = self.e[c].x;
            self.e[c].x = cur;
        }
    }

    /// A barline of the system between an anchor and the grace note next to it replaces the
    /// anchor; of several, the one collected last.
    fn barlines_between(&mut self) {
        let n = self.e.len() - 1;
        for c in 2..n {
            if self.e[c].kind < 0 || self.e[c - 1].kind == -14 {
                continue;
            }
            let (to, from) = (self.e[c].x, self.e[c - 1].x);
            if let Some(&(b, w)) = self.bars.iter().rev().find(|(b, _)| *b <= to && from <= *b) {
                let anchor = &mut self.e[c - 1];
                (anchor.x, anchor.item, anchor.kind, anchor.mark) = (b, Some(w), -114, 1);
            }
        }
        for c in (2..n).rev() {
            if self.e[c].kind < 0 || self.e[c + 1].kind == -14 {
                continue;
            }
            let (from, to) = (self.e[c].x, self.e[c + 1].x);
            if let Some(&(b, w)) = self.bars.iter().rev().find(|(b, _)| from <= *b && *b <= to) {
                let anchor = &mut self.e[c + 1];
                (anchor.x, anchor.item, anchor.kind, anchor.mark) = (b, Some(w), -14, 1);
            }
        }
    }

    /// Sets `left` and `right` of every entry that stands for an item, by the staff's size;
    /// grace notes count 0.6 times.
    fn widths(&mut self) {
        let nothing = Row::default();
        let mut last_right = 0.0;
        for c in 1..self.e.len() {
            let entry = self.e[c];
            let k = entry.kind % 100;
            if !(matches!(k, -18 | -17 | -14) || k > -4) {
                continue;
            }
            let row = entry.item.map_or(&nothing, |i| self.item(i));
            let (left, right) = entry_widths(k.abs(), row, last_right);
            last_right = right;
            let mut size = self.steps.get(&entry.staff).copied().unwrap_or(25.0) / 25.0;
            if entry.kind > 0 {
                size *= 0.6;
            }
            self.e[c].right = size * right;
            self.e[c].left = size * left;
        }
    }

    /// The entries' indices by x, the last of equal ones first. Negates their marks.
    fn sort(&mut self) -> Vec<usize> {
        let mut order: Vec<usize> = (1..self.e.len()).rev().filter(|&c| self.e[c].x <= FURTHEST).collect();
        order.sort_by(|&a, &b| total_order(self.e[a].x, self.e[b].x));
        order.iter().for_each(|&c| self.e[c].mark = -self.e[c].mark);
        order
    }

    /// Entries at the same x share the largest widths. `order` holds the indices by x.
    fn group_widths(&mut self, order: &[usize]) {
        let n = order.len();
        let mut c = 0;
        while c + 1 < n {
            if self.e[order[c]].x == self.e[order[c + 1]].x {
                let x = self.e[order[c]].x;
                let mut m = c;
                let mut left_max = -99.0f32;
                let mut right_max = -99.0f32;
                while m < n && x >= self.e[order[m]].x {
                    left_max = left_max.max(self.e[order[m]].left);
                    right_max = right_max.max(self.e[order[m]].right);
                    m += 1;
                }
                for &o in &order[c..m] {
                    self.e[o].left = left_max;
                    self.e[o].right = right_max;
                }
                c = m - 1;
            }
            c += 1;
        }
    }

    /// Of two before anchors next to each other in `order`, on different staves and at
    /// different x, the left becomes a copy of the right one on its own staff, here and
    /// in `order`.
    fn join_before_anchors(&mut self, order: &mut [usize]) {
        for c in 0..order.len().saturating_sub(1) {
            let (a, b) = (self.e[order[c]], self.e[order[c + 1]]);
            if a.staff == b.staff || a.x == b.x {
                continue;
            }
            if a.kind < -99 && b.kind < -99 {
                let staff = a.staff;
                self.e[order[c]] = Entry { staff, ..b };
                order[c] = order[c + 1];
            }
        }
    }

    /// How much of its width the group before entry `c` may keep to fit between its
    /// anchors, at most 1, and the index of its before anchor.
    fn fit(&self, c: usize) -> (f32, usize) {
        let mut previous_x = 0.0f32;
        let mut total = self.e[c].left;
        let mut j = c - 1;
        while j > 0 && self.e[j].kind > -101 {
            if self.e[j].kind >= 0 && self.e[j].x != previous_x {
                previous_x = self.e[j].x;
                total = (wide(total) + wide(self.e[j].right) + wide(self.e[j].left)) as f32;
            }
            j -= 1;
        }
        total += self.e[j].right;
        let room = self.e[c].x - self.e[j].x;
        let ratio = room / total;
        (if ratio > 1.0 { 1.0 } else { ratio }, j)
    }

    /// Scales `left` and `right` of the groups that end at the same x by the least share
    /// any of them may keep, their anchors' included. Groups without any room keep
    /// theirs.
    fn shrink_groups(&mut self) {
        let len = self.e.len();
        for c in (2..len).rev() {
            let entry = self.e[c];
            if !(-100 < entry.kind && entry.kind < 0 && entry.mark < 1) {
                continue;
            }
            let x = entry.x;
            self.e[c].mark = 1;
            let (mut ratio, mut j) = self.fit(c);
            while let Some(m) = (1..j).rev().find(|&m| self.e[m].x == x) {
                let (r, before) = self.fit(m);
                j = before;
                self.e[m].mark = 1;
                ratio = ratio.min(r);
            }
            if ratio == 1.0 || ratio <= 0.0 {
                continue;
            }
            let mut m = len - 1;
            while m >= 3 {
                if self.e[m].x == x {
                    let mut k = m;
                    while k > 0 {
                        self.e[k].left *= ratio;
                        self.e[k].right *= ratio;
                        if self.e[k].kind < -100 {
                            break;
                        }
                        k -= 1;
                    }
                    m = k;
                }
                if m == 0 {
                    break;
                }
                m -= 1;
            }
        }
    }

    /// The gap before every entry: the right width of the entry before (of the last at
    /// another x) plus its own left width; each grace note's pass overwrites those after it.
    fn distances(&self) -> Vec<f32> {
        let e = &self.e;
        let n = e.len() - 1;
        let mut dist = vec![0.0f32; n + 2];
        for c in (1..n).filter(|&c| e[c].kind >= 0) {
            dist[c] = e[c - 1].right + e[c].left;
            let mut carry = e[c].right;
            for (d, slot) in dist.iter_mut().enumerate().take(n + 1).skip(c + 1) {
                *slot = carry + e[d].left;
                if e[d].x != e[d - 1].x {
                    carry = e[d].right;
                }
                if e[d].kind < 0 {
                    break;
                }
            }
        }
        dist
    }

    /// Goes from each after anchor leftwards and moves every grace note (chord) one gap
    /// further left, never closer than 0.1 to the before anchor. Sets `x` and the items'
    /// P3.
    fn place(&mut self) {
        let n = self.e.len() - 1;
        let dist = self.distances();
        let mut c = n;
        loop {
            let mut cur = self.e[c].x;
            let mut prev = 0.0f32;
            loop {
                c -= 1;
                if c < 2 {
                    return;
                }
                if self.e[c].kind < 0 {
                    break;
                }
                if prev != self.e[c].x {
                    cur -= dist[c + 1];
                }
                prev = self.e[c].x;
                let before = self.e[c - 1];
                if before.kind < 0 && wide(cur) < wide(before.x) + wide(0.1) {
                    cur = before.x + 0.1;
                }
                self.e[c].x = cur;
                if let Some(i) = self.e[c].item {
                    self.rows[i - 1].set_x(cur);
                }
            }
        }
    }
}

/// The left and right width of an entry of item code `code`, for a staff of size 1.
/// `last_right` is the right width of the entry before, which a key signature keeps.
fn entry_widths(code: i32, row: &Row, last_right: f32) -> (f32, f32) {
    match code {
        1 => note_widths(row),
        2 => (LEFT, 3.1),
        3 => (LEFT, if row.par(4) >= 100.0 { 5.6 } else { 7.0 }),
        14 => barline_widths(row),
        17 => (LEFT, last_right),
        _ => {
            let two_digits = row.par(5) > 9.0 || (row.par(6) > 9.0 && row.par(5) < 90.0);
            (LEFT, if two_digits { 8.1 } else { 5.6 })
        }
    }
}

/// The widths of a note: left its accidental, right its head with the shift (P10), ledger
/// lines and dots.
fn note_widths(row: &Row) -> (f32, f32) {
    let mut least = 1.0f32;
    let mut right = if row.par(6) == 2.0 { 4.6 } else { 4.1 };
    let shift = row.par(10);
    if shift != 0.0 {
        if shift.abs() < 10.0 {
            right += shift;
        }
        if shift == 10.0 {
            right += right;
        }
        if shift == 20.0 {
            least += right;
        }
    }
    let mut ledger = 0.0f32;
    let pitch = amod(row.par(4), 100.0);
    if pitch >= 13.0 || pitch <= 0.0 {
        right += 0.5;
        ledger = 1.0;
    }
    let accidental = amod(row.par(5), 10.0);
    let index = (wide(accidental) + 1.0) as i32;
    // A negative index reads from the end.
    let width = ACCIDENTAL[usize::try_from(index.rem_euclid(ACCIDENTAL.len() as i32)).unwrap_or(0)];
    let mut left = (wide(amod(accidental, 1.0)) * 10.0 + wide(width)) as f32;
    if left <= 1.0 {
        least += ledger;
    }
    if left < least {
        left = least;
    }
    let tens = (wide(row.par(9)) / 10.0).trunc() as f32;
    let dots = (wide(amod(row.par(9), 1.0)) * 10.0 + wide(tens)) as f32;
    let least_dots = if row.par(5) < 20.0 && amod(row.par(9), 10.0) >= 1.0 { 1.6 } else { 0.0 };
    (left, right + if dots < least_dots { least_dots } else { dots })
}

/// The widths of a barline by its type (P5).
fn barline_widths(row: &Row) -> (f32, f32) {
    let kind = row.par(5);
    let left = match kind {
        1.0 => 2.7,
        2.0 => 3.7,
        3.0 => 6.0,
        k if k > 5.0 => 5.0,
        _ => 2.4,
    };
    (left, if kind >= 4.0 { 4.9 } else { 1.5 })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(p: &[f32]) -> Row {
        Row { p: p.to_vec(), ..Row::default() }
    }

    #[test]
    fn note_widths_count_accidental_head_and_dots() {
        assert_eq!(note_widths(&row(&[1.0, 1.0, 20.0, 5.0, 10.0])), (1.0, 4.1));
        // A sharp moves the left edge, a ledger line and a dot the right one.
        assert_eq!(note_widths(&row(&[1.0, 1.0, 20.0, 13.0, 12.0])), (4.6, 4.6));
        assert_eq!(note_widths(&row(&[1.0, 1.0, 20.0, 5.0, 10.0, 2.0, 65.0, 0.0, 10.0])), (1.0, 5.6));
    }

    #[test]
    fn a_key_keeps_the_width_before_it() {
        assert_eq!(entry_widths(17, &Row::default(), 7.0), (LEFT, 7.0));
        assert_eq!(entry_widths(18, &row(&[18.0, 1.0, 20.0, 0.0, 12.0, 8.0]), 7.0), (LEFT, 8.1));
        assert_eq!(barline_widths(&row(&[14.0, 1.0, 20.0, 1.0, 5.0])), (2.4, 4.9));
    }

    #[test]
    fn grace_notes_stand_before_the_note_they_ornament() {
        let note = |x: f32, p7: f32| row(&[1.0, 1.0, x, 5.0, 10.0, 0.0, p7]);
        let mut rows = [note(10.0, 1.0), note(20.0, 65.0), note(30.0, 65.0), note(100.0, 1.0)];
        GracePass::new(&mut rows, (1, 1), 200.0, &BTreeMap::new()).run();
        let x = rows.each_ref().map(Row::x);
        assert_eq!((x[0], x[3]), (10.0, 100.0));
        assert!(90.0 < x[1] && x[1] < x[2] && x[2] < x[3], "{x:?}");
    }
}

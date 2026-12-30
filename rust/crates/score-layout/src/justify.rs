//! J, the justification: every staff of the system gets columns with the room their items
//! need on either side, the staves' columns are merged, and gaps that are too narrow widen
//! at the expense of gaps with room to spare.
//!
//! The engine keeps some of the column pass's values in globals from one item and one
//! staff to the next (and mixes item store offsets with list indices in one of them);
//! `State` holds those, starting from zero as in a fresh engine.

use std::collections::BTreeMap;

use score_format::total_order;

use crate::events::p14_or_p15;
use crate::num::{amod, fmod, trunc, wide};
use crate::rows::{self, Row, BARLINE, BEAM, CLEF, KEY, METER, NOTE, REST, STAFF};

/// The engine's f32 table, indexed from -5: shifted head, wide head, head, then the
/// accidental widths by P5 mod 10 (9 more above P5 = 100).
const TABLE: [f32; 24] = [
    0.0, 0.0, 0.0, 2.833, 5.0, 4.5, 2.0, 2.4, 2.1, 4.0, 2.5, 2.0, 3.4, 2.0, 2.8, 4.1, 4.6, 4.1, 6.2, 4.5, 0.0, 0.0, 0.0, 0.0,
];
/// Widths of a normal note head, a whole or breve and a head on the other side of the stem.
const HEAD: f32 = 4.5;
const WIDE_HEAD: f32 = 5.0;
const SHIFTED_HEAD: f32 = 2.833;
/// Room after a clef, barline, key or meter that does not shrink with the staff, in P3
/// units.
const AFTER_CLEF: f32 = 1.8;
const AFTER_BARLINE: f32 = 1.5;
const AFTER_KEY: f32 = 2.8;
const AFTER_METER: f32 = 0.9;
/// Item codes (P1) only this pass names; `LINE` covers hairpins.
const NUMBER: i32 = 10;
const LINE: i32 = 4;

/// The entry of [`TABLE`] for an index from -5 on, 0 outside it.
fn table(index: i32) -> f32 {
    usize::try_from(index + 5).ok().and_then(|i| TABLE.get(i)).copied().unwrap_or(0.0)
}

/// The fraction of P5 or P9, an extra shift in tenths of 10 units. Fractions above 0.9
/// stand for a shift the other way and count from 0.9 down.
fn tenths(value: f32) -> f32 {
    let fraction = amod(value, 1.0);
    if fraction > 0.9 {
        0.9 - fraction
    } else {
        fraction
    }
}

/// The parameters J may move: those that hold an x inside its range.
struct Selection {
    /// (1-based item, parameter), in item order; `None` once a stretch has placed it.
    refs: Vec<Option<(usize, usize)>>,
}

/// Selects the parameters of the items on staves `lo..=hi` with an x from `x0` to `x1`
/// (200 for 0), 0.001 of slack on both sides: P3 of every item, P6 of codes 4 to 8, and
/// the further x parameters of code-4 lines with P7 = 100, beams, and codes 7 and 8 with
/// P7 from 20 on. A hairpin without a right end keeps its P6 = 0. A staff item without
/// one gets `right` as P6.
fn select_box(rows: &mut [Row], (lo, hi): (i32, i32), (x0, x1): (f32, f32), right: f32) -> Selection {
    let low = x0 - 0.001;
    let high = (if x1 != 0.0 { x1 } else { 200.0 }) + 0.001;
    let mut refs = Vec::new();
    for (index, row) in rows.iter_mut().enumerate() {
        let i = index + 1;
        let (staff, code) = (row.staff(), row.code());
        if !(lo..=hi).contains(&staff) {
            continue;
        }
        let mut maybe = |row: &Row, k: usize| {
            if k <= row.len() && low <= row.par(k) && row.par(k) <= high {
                refs.push(Some((i, k)));
            }
        };
        maybe(row, 3);
        let n = row.len();
        if !(n > 5 && 3 < code && code < 9) {
            continue;
        }
        if code == STAFF && row.par(6) == 0.0 {
            row.set(6, right);
        }
        if code == LINE && n >= 7 && row.par(7) < 0.0 && row.par(6) == 0.0 {
            continue;
        }
        maybe(row, 6);
        if n <= 7 {
            continue;
        }
        if code == LINE {
            if row.par(7) == 100.0 {
                maybe(row, 8);
                for k in (10..=n.min(16)).step_by(2) {
                    maybe(row, k);
                }
            }
        } else if code == BEAM {
            row.secondary_beam_ends(row.par(7) >= 0.0).into_iter().for_each(|k| maybe(row, k));
        } else if (code == 7 || code == STAFF) && trunc(row.par(7)) > 19 && row.par(8) > 0.0 {
            maybe(row, 8);
        }
    }
    Selection { refs }
}

/// Globals of the column pass that carry over between items and staves. All start at 0 but
/// `start`, which is 1.
#[derive(Default)]
struct State {
    /// P3 to P14 of the item loaded last, by parameter number. Reading an item changes it
    /// in place: P4 and P5 of notes lose their hundreds, P5 of a rest too, P8 of a
    /// barline becomes its size factor, P3 of a clef follows when the clef moves.
    p: [f32; 15],
    /// P2 of the item loaded last.
    p_staff: i32,
    /// Items numbered below it are passed over, except barlines. A staff with columns
    /// leaves the number of items it collected here, a count the engine takes for an item
    /// number.
    start: usize,
    /// Where the head laid out last needs ledger lines: 1 above the staff, -1 below, 0
    /// nowhere. Each chord starts at 0.
    ledger_cur: i32,
    /// The last clef was a small one (P4 >= 100); it gets no `AFTER_CLEF`.
    small_clef: bool,
    /// Three values in one global: in `flag_room` the x of the chord looked at, then the
    /// room the flag needs; in `chord` the most any head needs right of the stem's head.
    /// A chord before a barline compares with what the chord before it left.
    g938: f32,
    /// The collected item the chord laid out last starts at.
    chord_first: usize,
    /// The collected item the chord laid out last ends at, but the item store offset of
    /// the item looked at while a stem or flag is searched. It equals `chord_first` after
    /// a single note, as long as no search came between.
    chord_scan: usize,
    /// P4 mod 100, P5 mod 100 and P9 mod 10 of the first note of the chord laid out last.
    prev_p4m: f32,
    prev_p5: f32,
    prev_p9m: f32,
}

impl State {
    /// Loads P3 to P14 of `row` into `p`, zeros beyond its end, and its staff; returns
    /// its number of parameters. A note with P6 <= -4 loads without accidental, stem,
    /// dots and flags (P5, P9).
    fn load(&mut self, row: &Row) -> usize {
        self.p[3..=14].iter_mut().zip(3..).for_each(|(p, k)| *p = row.par(k));
        self.p_staff = row.staff();
        if self.p[6] <= -4.0 && row.par(1) == 1.0 {
            self.p[5] = 0.0;
            self.p[9] = 0.0;
        }
        row.len()
    }
}

/// Left and right need of a barline after an item of code `prev`: by its type (P5, with P13
/// and P14), and P7 more on either side. `p[8]` holds the size factor.
fn barline_widths(p: &[f32; 15], length: usize, prev: i32) -> (f32, f32) {
    let mut right = 2.5f32;
    let mut left = 1.0f32;
    let kind = trunc(p[5]);
    if length >= 5 && (1..=6).contains(&kind) {
        let (f, p13, p14) = (wide(p[8]), wide(p[13]), wide(p[14]));
        let at = |a: f32| (f * wide(a)) as f32;
        match kind {
            4 => {
                left = at(2.0);
                right = (f * 6.0 + p13 + p14) as f32;
            }
            5 => {
                left = (f * wide(5.4) + p13 + p14) as f32;
                right = (f * 6.0 + p13 + p14) as f32;
            }
            6 => {
                left = (f * wide(4.3) + p14) as f32;
                right = (f * 7.0 + p13 + p14) as f32;
            }
            _ => {
                let base = match kind {
                    1 => at(2.2),
                    2 => at(3.3),
                    _ => (f * wide(5.4) + p14) as f32,
                };
                left = p[13] + base;
            }
        }
    }
    if prev == CLEF || prev == KEY {
        left -= 1.0;
    }
    if p[7] != 0.0 {
        left -= p[7];
        right += p[7];
    }
    (left, right)
}

/// Left and right need of a rest: by its flags or length (P5), dots (P6) and shift (P10).
/// Hundreds go from `p[5]`.
fn rest_widths(row: &Row, p: &mut [f32; 15]) -> (f32, f32) {
    let mut left = 0.0f32;
    let mut right = 4.5f32;
    let mut p5 = p[5];
    if p5.abs() >= 100.0 {
        p5 = fmod(p5, 100.0);
        p[5] = p5;
        right = 5.0;
    }
    if p5 >= 0.0 {
        if p5 > 1.0 {
            right = ((wide(p5) - 1.0) * wide(0.5) + wide(right)) as f32;
        }
    } else {
        right = if p5 == -4.0 { 9.5 } else { 6.0 };
        if row.len() > 8 && row.par(9) != 0.0 {
            right = 1.0;
        }
    }
    if p[6] != 0.0 {
        right = (wide(p[6]) * wide(1.75) + wide(right)) as f32;
    }
    if row.len() > 9 && row.par(10) != 0.0 {
        left = -row.par(10);
        right += row.par(10);
    }
    (left, right)
}

/// Left and right need of a key signature after an item of code `prev`: 2.8 times P7 for
/// each accidental after the first.
fn key_widths(p: &[f32; 15], prev: i32) -> (f32, f32) {
    let left = if prev == NOTE { 2.0 } else { 0.0 };
    let count = (wide(p[5]) - (wide(p[5]) / 100.0).trunc() * 100.0).abs() as f32;
    let right = if prev == CLEF { 5.5 } else { 4.5 };
    let scale = if p[7] != 0.0 { p[7] } else { 1.0 };
    (left, ((wide(count) - 1.0) * wide(2.8) * wide(scale) + wide(right)) as f32)
}

/// Left and right need of a meter after an item of code `prev`. A second fraction (P8 and
/// P9) counts with its shifts. After a barline, the last of `rights`, the barline's need,
/// is 1.5 less.
fn meter_widths(row: &Row, prev: i32, rights: &mut [f32]) -> (f32, f32) {
    let mut left = 0.0f32;
    let mut right = 7.5f32;
    if prev == BARLINE {
        if let Some(last) = rights.last_mut() {
            *last -= 1.5;
        }
        left = 0.5;
    }
    if prev == NOTE {
        left = 2.0;
    }
    if prev == KEY {
        left = -1.5;
    }
    let p = |k: usize| row.par(k);
    if (p(5) >= 10.0 || p(6) >= 10.0) && p(5) <= 90.0 {
        right += 2.5;
    }
    let last = (1..=row.len()).rev().find(|&k| p(k) != 0.0).unwrap_or(0);
    if last > 7 {
        let mut extra = 0.0f32;
        if last < 12 || p(12) == 0.0 {
            extra = 4.5;
            if last > 9 && p(10) != 0.0 {
                extra = 4.5 + p(10);
            }
        }
        if last > 10 && p(11) != 0.0 {
            extra += p(11);
        }
        let gap: f32 = if p(8) > 10.0 || p(9) > 10.0 { 6.0 } else { 3.5 };
        right = (wide(extra) + wide(right) + wide(gap)) as f32;
    }
    (left, right)
}

/// The columns of a staff or, merged, of the system: places where items start, in order.
struct Columns {
    /// The x of each column; the first is the left end of the range.
    x: Vec<f32>,
    /// The room, in P3 units, that the items need between each column and the next. A
    /// list as long as `x` holds an unused value at its end.
    need: Vec<f32>,
}

/// The column pass for one staff. `collect` fills `xs`, `who` and `n`; then `one_item`
/// takes the collected items in order and adds each to the last column of `cols`,
/// `rights` and `lefts` or starts a new one, which `run` turns into the staff's
/// [`Columns`].
///
/// Needs are in P3 units of a staff of size 1 until `run` scales them.
struct StaffColumns<'a, 'b> {
    /// The file's rows; only P3 of a clef can change.
    rows: &'a mut [Row],
    /// What the staves before left.
    st: &'b mut State,
    /// Item store offset of every item (1-based, index 0 unused).
    words: &'b [usize],
    /// The lowest staff of the system.
    lo: i32,
    /// The staff step, 25 for a staff of size 1.
    step: f32,
    /// The staff of the pass.
    staff: i32,
    /// The range J works on, in P3 units.
    x_left: f32,
    x_right: f32,
    /// The x of the collected items, 1-based, with a 0 before and after them. The notes
    /// of a chord take the x of its first note as it is laid out.
    xs: Vec<f32>,
    /// The 1-based item number of each entry of `xs`, 0 before and after.
    who: Vec<usize>,
    /// The number of collected items.
    n: usize,
    /// The staff's size.
    scale: f32,
    /// The x of each column so far.
    cols: Vec<f32>,
    /// The most any item of the column needs right of the column's x.
    rights: Vec<f32>,
    /// The most any item of the column needs left of the column's x, and what the item
    /// before the column adds.
    lefts: Vec<f32>,
    /// The code of the item added last, 0 at the start.
    prev_code: i32,
    /// P12 of the last note of the chord laid out last; a comparison can turn 1 into -1.
    prev_p12: f32,
    /// As [`State::ledger_cur`], for the head before the one at hand; 0 again after an
    /// item that is no note and after a head with an accidental or one left of the stem.
    ledger: i32,
}

impl StaffColumns<'_, '_> {
    /// Item `i` (1-based), 0 the last one.
    fn item(&self, i: usize) -> &Row {
        rows::item(self.rows, i)
    }

    /// The row of collected item `j`; the file's last row for the zeros around them.
    fn collected(&self, j: usize) -> &Row {
        self.item(self.who[j])
    }

    /// The item store offset of collected item `j`, 0 for none.
    fn w_of(&self, j: usize) -> usize {
        match self.who.get(j) {
            Some(&w) if j > 0 && j <= self.n + 1 && w != 0 => self.words[w],
            _ => 0,
        }
    }

    /// Collects the items of the staff that take room, by x: notes, rests, clefs, keys,
    /// meters, code-4 lines without a right end and with P7 <= -1, numbers with P16, and
    /// the barlines of the system that reach this staff. Leaves out items that are hidden
    /// or displaced, items outside the range and, but for barlines, those before
    /// [`State::start`]. Stops at the first item of a higher staff.
    fn collect(&mut self) {
        let x0 = self.x_left - 0.001;
        let x1 = self.x_right + 0.001;
        let mut picked: Vec<(f32, usize)> = Vec::new();
        for i in 1..=self.rows.len() {
            let row = &self.rows[i - 1];
            let code = row.code();
            let numbered = code == NUMBER && row.len() > 15 && row.par(16) != 0.0;
            if !(code < 5 || code == BARLINE || numbered || (code > 16 && !p14_or_p15(row))) {
                continue;
            }
            let length = self.st.load(row);
            let p = self.st.p;
            if self.staff < self.st.p_staff {
                break;
            }
            if !(x0 <= p[3] && p[3] <= x1) {
                continue;
            }
            if code == BARLINE {
                if self.lo <= self.st.p_staff && p[4] >= 0.0 && p[5] <= 7.0 {
                    let span = if p[4] != 0.0 { p[4] } else { 1.0 };
                    if f64::from(self.staff) < f64::from(self.st.p_staff) + wide(span) {
                        picked.push((p[3], i));
                    }
                }
                continue;
            }
            if !(self.st.start <= i && self.staff == self.st.p_staff) {
                continue;
            }
            let skip = match code {
                NOTE => p[7] < 0.0,
                REST => p[6] < 0.0 || p[7] < 0.0,
                CLEF => p[5] > 5.0,
                LINE => row.par(6) != 0.0 || length < 7 || row.par(7) > -1.0,
                METER => (wide(if p[7] != 0.0 { p[7] } else { 1.0 }) * wide(p[4])).abs() > 2.0,
                _ => false,
            };
            if !skip {
                picked.push((p[3], i));
            }
        }
        picked.sort_by(|a, b| total_order(a.0, b.0));
        self.n = picked.len();
        self.xs = std::iter::once(0.0).chain(picked.iter().map(|e| e.0)).chain(std::iter::once(0.0)).collect();
        self.who = std::iter::once(0).chain(picked.iter().map(|e| e.1)).chain(std::iter::once(0)).collect();
    }

    /// The staff's columns, the first at the left end of the range, and what the gap
    /// after each needs. `None` for a staff with fewer than two items in the range.
    fn run(mut self) -> Option<Columns> {
        self.collect();
        let n = self.n;
        if n <= 1 {
            return None;
        }
        self.scale = self.step * 0.04;
        self.cols = vec![self.x_left - 0.001];
        self.rights = vec![0.0];
        self.lefts = vec![0.0];
        self.prev_p12 = 0.0;
        self.ledger = 0;
        let mut k = 0;
        loop {
            k = self.one_item(k + 1);
            if k >= n {
                break;
            }
        }
        self.st.start = k;
        let rights = if self.cols.len() != 1 {
            let lefts = self.lefts.iter().skip(1).copied().chain(std::iter::once(0.0));
            self.rights.iter().zip(lefts).map(|(r, l)| ((wide(*r) + wide(l)) * wide(self.scale)) as f32).collect()
        } else {
            self.rights.clone()
        };
        Some(Columns { x: self.cols, need: rights })
    }

    /// Adds collected item `k`, a note with its whole chord, to the columns; returns the
    /// last collected item that took. An up-stem note at the end of the list is not
    /// added.
    fn one_item(&mut self, k: usize) -> usize {
        let w = self.who[k];
        let row = rows::item(self.rows, w);
        let code = trunc(row.par(1));
        let length = self.st.load(row);
        let p4m = amod(self.st.p[4], 100.0);
        let (k, left, right) = if code < 2 {
            match self.note(k, w, length, p4m) {
                None => return k,
                Some(found) => found,
            }
        } else {
            self.ledger = 0;
            let (left, right) = self.other(k, code, length);
            (k, left, right)
        };
        self.add_to_column(code, left, right);
        k
    }

    /// The chord that starts at collected item `k`, item `w`: its last collected item,
    /// and its left and right need. `None` when the stem that is searched from `k` on
    /// points up and nothing follows it. `length` is the item's number of parameters,
    /// `p4m` its P4 mod 100.
    fn note(&mut self, k: usize, w: usize, length: usize, p4m: f32) -> Option<(usize, f32, f32)> {
        let n = self.n;
        let p6i = trunc(self.st.p[6]);
        let mut head = if p6i < 20 && matches!(p6i % 10, 2 | 3) { WIDE_HEAD } else { HEAD };
        let mut j = k;
        if trunc(self.st.p[5]) > 100 {
            self.st.p[5] = amod(self.st.p[5], 100.0);
        }
        let mut stem = (wide(self.st.p[5]) / 10.0) as i32;
        let mut broke = false;
        while stem != 1 {
            if stem != 0 || n <= j {
                broke = true;
                break;
            }
            j += 1;
            self.st.chord_scan = self.w_of(j);
            let other = self.collected(j);
            if other.par(1) != 1.0 || self.st.p[3] != other.x() {
                broke = true;
                break;
            }
            stem = (trunc(other.par(5)) % 100) / 10;
        }
        if !broke {
            if j >= n {
                return None;
            }
            head = self.flag_room(j, head);
        }
        Some(self.chord(k, w, length, head, p4m, p6i))
    }

    /// The width `head` of the note at collected item `j`, whose stem points up, and the
    /// room its flag needs before a chord with a down stem or a barline: 0.5, or 1.5 when
    /// P9 is 0. A following chord that has an up stem as well needs none.
    fn flag_room(&mut self, mut j: usize, head: f32) -> f32 {
        let n = self.n;
        self.st.chord_scan = self.w_of(j + 1);
        let mut at = j + 1;
        let mut jump = self.collected(at).code() == BARLINE;
        if !jump {
            self.st.g938 = self.collected(at).x();
            while self.collected(at).code() == NOTE {
                let other = self.collected(at);
                let tail = trunc(other.par(5)) % 100;
                if tail > 19 {
                    jump = true;
                    break;
                }
                if tail > 9 || self.st.g938 != other.x() || n <= j {
                    break;
                }
                j += 1;
                self.st.chord_scan = self.w_of(j);
                at = j;
            }
            if !jump {
                return head;
            }
        }
        loop {
            j += 1;
            if n <= j {
                break;
            }
            self.st.chord_scan = self.w_of(j + 1);
            let other = self.collected(j + 1);
            if other.code() != NOTE || self.st.g938 != other.x() {
                break;
            }
            let tail = trunc(other.par(5)) % 100;
            if tail >= 10 {
                if tail <= 19 {
                    return head;
                }
                break;
            }
        }
        self.st.g938 = if self.st.p[9] != 0.0 { 0.5 } else { 1.5 };
        self.st.g938 + head
    }

    /// The chord that starts at collected item `k`, as [`StaffColumns::note`] returns it.
    /// Notes less than 0.1 right of the one before belong to it and take its x. The needs
    /// of the heads count from the stem's head, `head` wide, times 0.7 for small notes
    /// and P15.
    fn chord(&mut self, k: usize, w: usize, length: usize, head: f32, p4m: f32, p6i: i32) -> (usize, f32, f32) {
        let n = self.n;
        if self.ledger != self.st.ledger_cur {
            self.ledger = 0;
        }
        self.st.ledger_cur = 0;
        let first = k;
        let mut m = k + 1;
        let mut count = n as i64 - k as i64 + 1;
        let mut k = k;
        let p5_first = self.st.p[5];
        while count > 0 {
            k = m;
            let joins = m <= n && self.collected(m).par(1) == 1.0 && self.xs[m] - self.xs[m - 1] < 0.1;
            if !joins {
                break;
            }
            self.xs[m] = self.xs[m - 1];
            m += 1;
            count -= 1;
        }
        k -= 1;
        let mut size: f32 = if self.st.p[4].abs() >= 100.0 { 0.7 } else { 1.0 };
        if length > 14 && self.item(w).par(15) != 0.0 {
            size *= self.item(w).par(15);
        }
        let mut left_max = 0.0f32;
        self.st.g938 = 0.0;
        for m in first..=k {
            if self.collected(m).par(1) != 1.0 {
                continue;
            }
            let (left, right) = self.note_extent(m, head, p4m, p6i, p5_first, size);
            left_max = left_max.max(left);
            self.st.g938 = self.st.g938.max(right);
        }
        let left = size * left_max;
        let right = ((wide(head) + wide(self.st.g938)) * wide(size)) as f32;
        self.st.chord_first = first;
        self.st.chord_scan = k;
        self.st.prev_p4m = p4m;
        self.st.prev_p5 = p5_first;
        self.st.prev_p9m = if length > 8 { amod(self.item(w).par(9), 10.0) } else { 0.0 };
        self.prev_p12 = self.st.p[12];
        (k, left, right)
    }

    /// Left and right need of the head at collected item `m`: its accidental, dots, shift
    /// (P10), ledger lines, and parentheses (P6 10 to 19). The right need counts from the
    /// head's edge. `head`, `p4m`, `p6i` and `p5_first` belong to the chord's first note,
    /// `size` to all of it.
    ///
    /// An accidental may move in under the chord before when that was a single note at
    /// least 4 steps away, and does not count when the two notes are apart in P12.
    fn note_extent(&mut self, m: usize, head: f32, p4m: f32, p6i: i32, p5_first: f32, size: f32) -> (f32, f32) {
        let mut left_acc = 0.0f32;
        let mut right_acc = 0.0f32;
        let mut extra = 0.0f32;
        let row = rows::item(self.rows, self.who[m]);
        let mut n3 = self.st.load(row) as i64;
        if n3 > 8 && self.st.p[9] != 0.0 {
            let dots = self.st.p[9];
            let units = trunc(dots) % 10;
            let tens = (trunc(dots) % 100) / 10;
            if units != 0 && amod(self.st.p[5], 100.0) < 20.0 {
                extra = size * 2.3;
            }
            let fraction = ((wide(tenths(dots)) * wide(10.0)) + f64::from(tens) * wide(1.7)) as f32;
            if extra < fraction {
                extra = fraction;
            }
        }
        let mut shift = 0.0f32;
        if n3 > 9 && row.par(10) != 0.0 {
            shift = row.par(10);
            if shift == 110.0 {
                shift = 10.0;
            }
            if shift == 10.0 || shift == 20.0 {
                let width = if head == WIDE_HEAD { HEAD } else { SHIFTED_HEAD };
                if shift < 20.0 {
                    right_acc = width;
                } else {
                    right_acc = -right_acc;
                    self.ledger = 0;
                    left_acc = width;
                }
            } else if shift >= 0.0 {
                n3 = -1;
                right_acc = shift;
            } else {
                left_acc = -shift;
            }
        }
        right_acc += extra;
        let p5i = trunc(self.st.p[5]);
        let mut accidental = p5i % 10;
        if accidental != 0 {
            self.ledger = 0;
            if p5i > 100 {
                accidental += 9;
            }
            let mut width = table(accidental);
            let p12 = self.st.p[12];
            let mut skip = false;
            if self.prev_code == NOTE && self.st.chord_scan == self.st.chord_first {
                if self.prev_p12 != p12 {
                    skip = true;
                    if self.st.prev_p5 < 20.0 && p5_first < 20.0 {
                        let t = if p12 == 1.0 { -1.0 } else { p12 };
                        if self.prev_p12 == 1.0 {
                            self.prev_p12 = -1.0;
                        }
                        skip = t >= self.prev_p12;
                    }
                } else if (wide(self.st.prev_p4m) - wide(p4m)).abs() >= 4.0 {
                    if self.st.prev_p5 < 20.0 {
                        if p4m < self.st.prev_p4m {
                            width -= 1.5;
                        }
                    } else if self.st.prev_p4m < p4m || self.st.prev_p9m == 0.0 {
                        width -= 1.5;
                    }
                }
            }
            if !skip {
                left_acc = (wide(tenths(self.st.p[5])) * wide(10.0) + (wide(width) + wide(left_acc))) as f32;
                if n3 < 0 {
                    left_acc -= shift;
                }
            }
        }
        self.st.p[4] = amod(self.st.p[4], 100.0);
        self.st.ledger_cur = i32::from(self.st.p[4] > 12.0);
        if self.st.p[4] < 2.0 {
            self.st.ledger_cur = -1;
        }
        if self.st.ledger_cur == 0 || self.st.ledger_cur != self.ledger {
            self.ledger = self.st.ledger_cur;
        } else if left_acc < 1.3 {
            left_acc = 1.3;
        }
        if 9 < p6i && p6i < 20 {
            left_acc += 1.7;
            right_acc += 1.8;
        }
        (left_acc, right_acc)
    }

    /// Left and right need of collected item `k`, which is no note, of code `code` and with
    /// `length` parameters.
    fn other(&mut self, k: usize, code: i32, length: usize) -> (f32, f32) {
        let row = rows::item(self.rows, self.who[k]);
        match code {
            BARLINE => {
                self.st.p[8] = if length > 16 { row.par(17) / self.scale } else { 1.0 };
                barline_widths(&self.st.p, length, self.prev_code)
            }
            REST => rest_widths(row, &mut self.st.p),
            CLEF => self.clef_widths(k),
            LINE => {
                let left = match self.prev_code {
                    c if c == CLEF || c > 16 => 0.0,
                    BARLINE => 0.2,
                    _ => 1.3,
                };
                if length >= 15 {
                    self.p15_shift(row, left, 1.8)
                } else {
                    (left, 1.8)
                }
            }
            NUMBER => {
                let width = if self.st.p[6] != 0.0 { self.st.p[6] * 4.0 } else { 4.0 };
                self.p15_shift(row, 0.2, width)
            }
            KEY => key_widths(&self.st.p, self.prev_code),
            _ => {
                let (left, right) = meter_widths(row, self.prev_code, &mut self.rights);
                if self.n == k {
                    return (left, right - 2.5);
                }
                let f = if self.scale < 1.0 { ((1.0 - wide(self.scale)) / 2.0 + wide(self.scale)) as f32 } else { self.scale };
                (left, if f < 1.0 { right * f } else { right })
            }
        }
    }

    /// Left and right need of clef `k`. The column before it gives way: a barline's need
    /// gets less, and so does the start's, else the clef itself may move right.
    fn clef_widths(&mut self, k: usize) -> (f32, f32) {
        let right = if self.st.p[4] >= 100.0 { 6.5 } else { 7.5 };
        self.st.small_clef = self.st.p[4] >= 100.0;
        if self.prev_code == BARLINE {
            self.shorten_right();
            return (0.0, right);
        }
        let left = if self.prev_code == NOTE { 1.0 } else { 0.0 };
        if self.n != k {
            if self.cols.len() == 1 {
                self.shorten_right();
            } else {
                self.move_clef_clear(k, right);
            }
        }
        (left, right)
    }

    /// Moves a clef that is too close to the column before right, when the `right` it
    /// needs and the next item leave room. Changes the clef's P3, loaded and in the rows.
    fn move_clef_clear(&mut self, k: usize, right: f32) {
        let x = self.st.p[3];
        if wide(self.scale) * wide(right) <= wide(self.xs[k + 1]) - wide(x) {
            let mut t = self.rights[self.rights.len() - 1];
            if wide(x) - wide(self.xs[k - 1]) < wide(t) {
                t += self.xs[k - 1];
                if wide(t) < wide(self.xs[k + 1]) - wide(0.2) {
                    self.st.p[3] = t;
                    self.rows[self.who[k] - 1].set_x(t);
                }
            }
        }
    }

    /// Takes 1 off the right need of the last column, down to 2.
    fn shorten_right(&mut self) {
        if let Some(last) = self.rights.last_mut() {
            let mut t = *last;
            if t >= 3.0 {
                t -= 1.0;
            }
            if t < 3.0 {
                t = 2.0;
            }
            *last = t;
        }
    }

    /// The needs `left` and `right` of an item that P15 moves right.
    fn p15_shift(&self, row: &Row, left: f32, right: f32) -> (f32, f32) {
        let t = row.par(15) / self.scale;
        (left - t, t + right)
    }

    /// Adds the item loaded last, of code `code`, to the last column, or to a new one
    /// when it is 0.03 or more right of it. A column needs what the neediest of its items
    /// does; a meter sets the left need. A note, rest, clef, or line right after a
    /// barline, clef, key or meter adds the room that does not shrink with the staff.
    fn add_to_column(&mut self, code: i32, left: f32, right: f32) {
        let x = self.st.p[3];
        let last_col = self.cols[self.cols.len() - 1];
        if (wide(x) - wide(last_col)).abs() >= wide(0.03) {
            self.cols.push(x);
            self.rights.push(0.0);
            self.lefts.push(0.0);
        }
        let last = self.lefts.len() - 1;
        if code == METER || self.lefts[last] < left {
            self.lefts[last] = left;
        }
        if self.rights[last] < right {
            self.rights[last] = right;
        }
        if code < 3 || code == LINE {
            let scale = self.scale;
            let mut extra = 0.0f32;
            if self.prev_code == BARLINE {
                extra = AFTER_BARLINE / scale - 2.5;
            }
            if self.prev_code == KEY {
                extra = AFTER_KEY / scale - 2.8;
            }
            if self.prev_code == METER {
                extra = AFTER_METER / scale - 3.7;
            }
            if self.prev_code == CLEF && !self.st.small_clef {
                extra = AFTER_CLEF / scale - 1.8;
            }
            if extra > 0.0 {
                self.lefts[last] += extra;
            }
        }
        self.prev_code = code;
    }
}

/// Adds the column `cut` to `out`, inside a gap that ends at `end` and needs
/// `widths[index]`. The part of that need before `cut`, in proportion but at least
/// `least`, goes to the new gap; `widths[index]` keeps the rest.
fn split_gap(out: &mut Columns, cut: f32, end: f32, widths: &mut [f32], index: usize, least: f32) {
    let prev = out.x[out.x.len() - 1];
    let mut part = (((wide(cut) - wide(prev)) * wide(widths[index])) / (wide(end) - wide(prev))) as f32;
    if part < least {
        part = least;
    }
    out.need.push(part);
    widths[index] -= part;
    out.x.push(cut);
}

/// The columns of both lists, which start at the left end of the range; columns at most 0.1
/// apart are one. A gap needs what the needier of the staves does, where the other's gaps
/// divide it in proportion. Ends with the first list or 0.2 before `x_right`.
fn merge_columns(master: Columns, staff: Columns, x_left: f32, x_right: f32) -> Columns {
    let (mx, mut mw) = (master.x, master.need);
    let (cx, mut cw) = (staff.x, staff.need);
    let mut out = Columns { x: vec![x_left], need: Vec::new() };
    let stop = x_right - 0.2;
    let (mut i, mut j) = (0, 0);
    loop {
        let (Some(&c_next), Some(_)) = (cx.get(i + 1), cw.get(i)) else {
            return out;
        };
        let mut ac = c_next;
        let mut advanced_staff = false;
        let mut a8;
        loop {
            let (Some(&m_next), Some(_)) = (mx.get(j + 1), mw.get(j)) else {
                return out;
            };
            a8 = m_next;
            if (wide(ac) - wide(a8)).abs() <= wide(0.1) {
                break;
            }
            if ac < a8 {
                split_gap(&mut out, ac, a8, &mut mw, j, cw[i]);
                advanced_staff = true;
                break;
            }
            split_gap(&mut out, a8, ac, &mut cw, i, mw[j]);
            j += 1;
        }
        if !advanced_staff {
            if a8 < ac {
                ac = a8;
            }
            let need = if mw[j] < cw[i] { cw[i] } else { mw[j] };
            out.need.push(need);
            out.x.push(ac);
            if stop <= ac {
                return out;
            }
            j += 1;
        }
        i += 1;
    }
}

/// The widening of narrow gaps. For each gap in turn, `stretch` moves the parameters inside
/// it and `shift_from` those behind it, both by `amount`.
struct Distributor<'a> {
    /// The file's rows.
    rows: &'a mut [Row],
    /// What may move; a stretched parameter leaves it.
    selection: Selection,
    /// The right limit of the line.
    right_limit: f32,
    /// The least value `stretch` gives: 0.2 behind the start of the gap stretched last.
    floor: f32,
    /// How much the gap at hand widens, in P3 units; below 0 it narrows.
    amount: f32,
}

impl Distributor<'_> {
    /// The value of a selected parameter.
    fn value(&self, (i, k): (usize, usize)) -> f32 {
        self.rows[i - 1].par(k)
    }

    /// Sets a selected parameter.
    fn put(&mut self, (i, k): (usize, usize), v: f32) {
        self.rows[i - 1].set(k, v);
    }

    /// Spreads the selected parameters from `a` to `b` in proportion, so that `b` moves
    /// by `amount`, and drops them from the selection. A gap that would shrink to a fifth
    /// or less keeps its places.
    fn stretch(&mut self, a: f32, b: f32) {
        let span = b - a;
        if span == 0.0 {
            return;
        }
        // The numerator is stored as f32 before the division.
        let mut factor = (self.amount + span) / span;
        if factor <= 0.2 {
            factor = 1.0;
        }
        for n in 0..self.selection.refs.len() {
            let Some(r) = self.selection.refs[n] else {
                continue;
            };
            let value = self.value(r);
            if a <= value && value <= b {
                let v = ((wide(value) - wide(a)) * wide(factor) + wide(a)) as f32;
                self.put(r, if v < self.floor { self.floor } else { v });
                self.selection.refs[n] = None;
            }
        }
        self.floor = a + 0.2;
    }

    /// Moves the selected parameters from `x` on by `amount`.
    fn shift_from(&mut self, x: f32) {
        for n in 0..self.selection.refs.len() {
            if let Some(r) = self.selection.refs[n] {
                let value = self.value(r);
                if x <= value {
                    self.put(r, self.amount + value);
                }
            }
        }
    }

    /// Widens the gaps between the columns `xs` that are narrower than their `needs` (0
    /// where missing); the wider gaps give the room, each in proportion to what it has to
    /// spare. Needs that together exceed the range from `x_left` to `x_right` are cut by
    /// the same amount each. Nothing moves when no gap is too narrow or none has room to
    /// spare; otherwise a P3 within 0.01 of 0 or of the right limit then becomes exactly
    /// that.
    fn run(&mut self, x_left: f32, x_right: f32, mut xs: Vec<f32>, mut needs: Vec<f32>) {
        let n = xs.len();
        let gaps = n.saturating_sub(1);
        needs.resize(needs.len().max(gaps), 0.0);
        let need = needs[..gaps].iter().fold(0.0f32, |sum, w| sum + w);
        let avail = x_right - x_left;
        if avail < need {
            let cut = ((wide(need) - wide(avail)) / gaps as f64) as f32;
            needs[..gaps].iter_mut().for_each(|w| *w -= cut);
        }
        let free: Vec<f32> = (0..gaps).map(|k| ((wide(xs[k + 1]) - wide(xs[k])) - wide(needs[k])) as f32).collect();
        let (plus, minus) = free.iter().fold((0.0f32, 0.0f32), |(plus, minus), &f| if f >= 0.0 { (f + plus, minus) } else { (plus, minus - f) });
        if minus == 0.0 || plus == 0.0 {
            return;
        }
        let ratio = minus / plus;
        self.floor = -9999.0;
        for i in 1..n {
            let mut amount = -free[i - 1];
            if amount < 0.0 {
                amount *= ratio;
            }
            self.amount = amount;
            if amount == 0.0 {
                continue;
            }
            if amount < 0.0 {
                self.stretch(xs[i - 1], xs[i]);
                self.shift_from(xs[i]);
                xs[i..n].iter_mut().for_each(|x| *x += amount);
            } else {
                let old = xs[i];
                self.shift_from(old);
                xs[i..n].iter_mut().for_each(|x| *x += amount);
                self.stretch(xs[i - 1], old);
            }
        }
        let right = self.right_limit;
        for row in self.rows.iter_mut().filter(|r| r.len() >= 3) {
            if wide(row.x()).abs() < wide(0.01) {
                row.set_x(0.0);
            }
            if (wide(right) - wide(row.x())).abs() < wide(0.01) {
                row.set_x(right);
            }
        }
    }
}

/// J on staves `lo..=hi` between `x_left` and `x_right`, for a line with the right limit
/// `right`: moves the x parameters of the system's items in that range so that every gap
/// gets the room its items need, as far as there is any. `rows` are sorted, and `steps`
/// gives the staff steps by staff.
pub fn justify(rows: &mut [Row], (lo, hi): (i32, i32), (x_left, x_right): (f32, f32), right: f32, steps: &BTreeMap<i32, f32>) {
    let selection = select_box(rows, (lo, hi), (x_left, x_right), right);
    let words: Vec<usize> = std::iter::once(0)
        .chain(rows.iter().scan(1, |offset, row| {
            let at = *offset;
            *offset += row.store_words();
            Some(at)
        }))
        .collect();
    let mut state = State { start: 1, ..State::default() };
    let mut master: Option<Columns> = None;
    for staff in lo..=hi {
        let columns = StaffColumns {
            rows: &mut *rows,
            st: &mut state,
            words: &words,
            lo,
            step: steps.get(&staff).copied().unwrap_or(25.0),
            staff,
            x_left,
            x_right,
            xs: Vec::new(),
            who: Vec::new(),
            n: 0,
            scale: 1.0,
            cols: Vec::new(),
            rights: Vec::new(),
            lefts: Vec::new(),
            prev_code: 0,
            prev_p12: 0.0,
            ledger: 0,
        }
        .run();
        let Some(mut columns) = columns else {
            continue;
        };
        if 0.1 < wide(x_right) - wide(columns.x[columns.x.len() - 1]) {
            columns.x.push(x_right);
            columns.need.push(0.0);
        }
        master = Some(match master {
            None => columns,
            Some(m) => merge_columns(m, columns, x_left, x_right),
        });
    }
    let Some(master) = master else {
        return;
    };
    let start = usize::from(master.x.len() > 1 && wide(master.x[1]) - wide(master.x[0]) <= wide(0.1));
    let xs = master.x[start..].to_vec();
    let needs = master.need.get(start..).map(<[f32]>::to_vec).unwrap_or_default();
    Distributor { rows, selection, right_limit: right, floor: -9999.0, amount: 0.0 }.run(x_left, x_right, xs, needs);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(p: &[f32]) -> Row {
        Row { p: p.to_vec(), ..Row::default() }
    }

    fn loaded(p: &[f32]) -> [f32; 15] {
        let mut state = State::default();
        state.load(&row(p));
        state.p
    }

    #[test]
    fn stemless_shaped_notes_load_without_accidental_and_dots() {
        assert_eq!(loaded(&[1.0, 1.0, 20.0, 5.0, 12.0, -4.0, 1.0, 0.0, 10.0])[5], 0.0);
        assert_eq!(loaded(&[1.0, 1.0, 20.0, 5.0, 12.0, 1.0, 1.0, 0.0, 10.0])[9], 10.0);
    }

    #[test]
    fn fractions_near_one_shift_the_other_way() {
        assert_eq!(tenths(12.5), 0.5);
        assert!((tenths(1.95) + 0.05).abs() < 1e-6);
    }

    #[test]
    fn only_x_parameters_inside_the_box_are_selected() {
        let mut rows = [
            row(&[8.0, 1.0, 0.0, 0.0, 0.0, 0.0]),
            row(&[1.0, 1.0, 20.0, 5.0, 10.0, 30.0]),
            row(&[5.0, 1.0, 20.0, 5.0, 5.0, 250.0]),
            row(&[4.0, 1.0, 30.0, 0.0, 0.0, 0.0, -1.0]),
            row(&[1.0, 2.0, 20.0, 5.0]),
        ];
        let selection = select_box(&mut rows, (1, 1), (0.0, 0.0), 200.0);
        assert_eq!(selection.refs, [(1, 3), (1, 6), (2, 3), (3, 3), (4, 3)].map(Some));
        assert_eq!(rows[0].par(6), 200.0);
    }

    #[test]
    fn needs_follow_the_item_before() {
        let bar = |prev| barline_widths(&{ let mut p = loaded(&[14.0, 1.0, 20.0, 1.0, 1.0]); p[8] = 1.0; p }, 5, prev);
        assert_eq!((bar(NOTE), bar(CLEF)), ((2.2, 2.5), (1.2, 2.5)));
        let key = loaded(&[17.0, 1.0, 20.0, 0.0, -102.0]);
        assert_eq!((key_widths(&key, NOTE), key_widths(&key, CLEF)), ((2.0, 7.3), (0.0, 8.3)));
        let mut rights = [2.5];
        assert_eq!(meter_widths(&row(&[18.0, 1.0, 20.0, 0.0, 12.0, 8.0]), BARLINE, &mut rights), (0.5, 10.0));
        assert_eq!(rights, [1.0]);
    }

    #[test]
    fn rests_need_room_for_flags_and_dots() {
        let need = |p: &[f32]| rest_widths(&row(p), &mut loaded(p));
        assert_eq!(need(&[2.0, 1.0, 20.0, 0.0, 0.0]), (0.0, 4.5));
        assert_eq!(need(&[2.0, 1.0, 20.0, 0.0, 3.0]), (0.0, 5.5));
        assert_eq!(need(&[2.0, 1.0, 20.0, 0.0, 0.0, 1.0]), (0.0, 6.25));
    }

    #[test]
    fn merged_gaps_need_what_the_needier_staff_does() {
        let columns = |x: &[f32], need: &[f32]| Columns { x: x.to_vec(), need: need.to_vec() };
        let merged = merge_columns(columns(&[0.0, 40.0, 100.0], &[8.0, 4.0]), columns(&[0.0, 20.0, 40.0, 100.0], &[3.0, 6.0, 9.0]), 0.0, 100.0);
        assert_eq!((merged.x, merged.need), (vec![0.0, 20.0, 40.0, 100.0], vec![4.0, 6.0, 9.0]));
    }

    #[test]
    fn narrow_gaps_take_from_the_wide_ones() {
        let mut rows = [0.0, 5.0, 100.0].map(|x| row(&[1.0, 1.0, x, 5.0]));
        let refs = vec![Some((1, 3)), Some((2, 3)), Some((3, 3))];
        let mut gaps = Distributor { rows: &mut rows, selection: Selection { refs }, right_limit: 200.0, floor: 0.0, amount: 0.0 };
        gaps.run(0.0, 100.0, vec![0.0, 5.0, 100.0], vec![10.0, 10.0]);
        let x = rows.each_ref().map(Row::x);
        assert!((x[1] - 10.0).abs() < 1e-4 && (x[2] - 100.0).abs() < 1e-4, "{x:?}");
    }
}

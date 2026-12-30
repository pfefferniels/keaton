//! CN on items with two ends, lines, slurs, beams and trills (codes 4–7),
//! and CV, CNL, CNR on slurs, as the engine does them: its note search with
//! a retry, and its slur routines for the end levels, CNL and CNR.
//! Ending brackets (slurs with P8 = 1 or 2) go to the barlines instead.
//!
//! The engine collects parameter changes as (parameter, value) pairs in
//! slots and applies every pair written: the left end goes to the nearest
//! note or rest, the right end to the one nearest to it, searching 2 units
//! further right while it would land where the left end did.

use score_render::staff::StaffTable;

use crate::codes::{has_right_end, BARLINE, BEAM, LINE, NOTE, REST, SLUR};
use crate::num::{self, amod};
use crate::params::Draft;

/// The page's right limit (RIGHT) for the default page.
const RIGHT: f32 = 200.0;
/// How far right the search for an end moves on.
const RETRY_STEP: f32 = 2.0;
/// The search moves on to here at least: far left of the page, but where a step
/// still counts.
const SEARCH_LEFT: f32 = -1000.0;
/// A slur ending at the staff's first note starts this far before it (ties further).
const LEAD: f32 = 4.0;
const TIE_LEAD: f32 = 5.0;
/// Note width unit of beams' width compensation (f32 2.8333, not 2.83333).
const WIDTH_UNIT: f32 = 2.8333;
/// Points of multi-point lines and secondary beams that CN also moves.
const EXTRA_POINTS: [usize; 4] = [11, 12, 14, 15];
/// Of those, the ones searched again when they land where the point before did.
const RETRIED_POINTS: [usize; 2] = [12, 15];
/// A point landing where a P6 or P12 pair did is not searched again.
const SETTLED_BEFORE: [usize; 2] = [6, 12];
/// Tremolo beams over half and whole notes: the offset P14, and the note's
/// own offset codes 10 / 20 in steps.
const TREMOLO_OFFSET: f32 = 1.6;
const SHORT_TREMOLO_OFFSET: f32 = -1.23;
const NOTE_OFFSET: f32 = 3.26;
/// An ending bracket's right end stops this many units (of the barline's
/// staff, first and second ending) before the barline.
const ENDING_GAPS: [f32; 2] = [2.3, 1.0];
/// Barline type P5 = 3, at which endings keep or shorten their ends.
const DOUBLE_BAR: f32 = 3.0;
/// CV: a slur clears a stem this far (times 0.6 at cue size), a head by 2.
const STEM_CLEARANCE: f32 = 8.4;
const HEAD_CLEARANCE: f32 = 2.0;
/// A stemless note's stem length for CV.
const NO_STEM: f32 = -6.0;
/// CNL: the left end this much of a STEP before the first note (ties more, at least 6).
const CNL_GAP: f32 = 0.2;
const CNL_TIE_GAP: f32 = 0.38;
const CNL_TIE_MIN: f32 = 6.0;
/// CNR for slurs with P8 = -1: the right end this much before the barline.
const CNR_GAP: f32 = 0.6;
const CNR_STEP_GAP: f32 = 0.056;

/// The ending number of an ending bracket (a slur with P8 = 1 or 2), or `None`
/// for any other item.
pub fn ending(item: &Draft) -> Option<usize> {
    (item.code() == SLUR && matches!(item.get(8), 1.0 | 2.0)).then(|| item.get(8) as usize)
}

/// Whether `other` is something CN can put an end of `item` at: notes and
/// rests, or barlines for an ending bracket.
pub fn is_target(item: &Draft, other: &Draft) -> bool {
    match ending(item) {
        Some(_) => other.code() == BARLINE,
        None => matches!(other.code(), 1 | 2),
    }
}

/// CN: the parameter changes of a line, slur, beam or trill, in the order the
/// engine makes them; none without a target. `targets` are the items of the
/// staff CN works on that [`is_target`] accepts, in file order, without the
/// item.
pub fn centred(item: &Draft, targets: &[&Draft], staves: &StaffTable) -> Vec<(usize, f32)> {
    let mut search = Search::new(item, targets, staves);
    let Some(ends) = search.ends() else { return search.pairs };
    let e = |k: usize| item.get(k);
    if item.code() == SLUR {
        if ends.right == Some(ends.first) {
            search.same_note_levels(ends.first);
        }
        return search.pairs;
    }
    if ends.two && (amod(e(7), 10.0) != 0.0 || e(11) != 0.0) {
        let last = if e(7) < 0.0 { 11 } else { 15 };
        EXTRA_POINTS.iter().filter(|&&k| k <= last && k <= item.len() && e(k) > 0.0).for_each(|&k| {
            if RETRIED_POINTS.contains(&k) {
                search.retried_pair(k, e(k));
            } else {
                search.pair(k, e(k));
            }
        });
    }
    search.pairs
}

/// CV on a slur: CN's ends, then levels just clear of the end notes, with
/// `targets` as for [`centred`]. `None`
/// where the engine's result is undefined (no note, or an ending bracket
/// without barlines); the slur then stays as it is.
pub fn vertically_centred(slur: &Draft, targets: &[&Draft], staves: &StaffTable) -> Option<Vec<(usize, f32)>> {
    let mut search = Search::new(slur, targets, staves);
    let ends = search.ends()?;
    if ends.two && !ends.before_start && ends.right.is_none() {
        return None;
    }
    if ends.right == Some(ends.first) {
        search.same_note_levels(ends.first);
        return Some(search.pairs);
    }
    search.end_levels(ends.first, ends.right);
    if matches!(slur.get(8), -2.0 | -3.0) {
        let level = tie_level(search.chord_step(ends.first), slur.get(7));
        search.pairs.iter_mut().skip(2).take(2).for_each(|pair| pair.1 = level);
    }
    Some(search.pairs)
}

/// CNL: the slur's left end before the staff's first note, its right end at
/// the note nearest to it. `notes` are the staff's notes in file order, `step`
/// is its step unit; nothing without a note.
pub fn to_line_start(slur: &Draft, notes: &[&Draft], step: f32) -> Vec<(usize, f32)> {
    let Some(start) = line_start(slur, notes, step) else { return Vec::new() };
    let mut pairs = vec![(3, start)];
    pairs.extend(last_nearest(notes, slur.get(6)).map(|x| (6, x)));
    pairs
}

/// Where CNL puts the slur's left end: a little before the first of `notes`;
/// `None` without a note.
fn line_start(slur: &Draft, notes: &[&Draft], step: f32) -> Option<f32> {
    let first = notes.iter().map(|n| n.get(3)).reduce(f32::min)?;
    let gap = if slur.get(8) < -1.0 { (step * CNL_TIE_GAP).max(CNL_TIE_MIN) } else { step * CNL_GAP };
    Some(first - gap)
}

/// CNR: the slur's right end at the staff's last barline (or one spanning
/// it), its left end at the note nearest to it; nothing without a barline.
/// `barlines` are those of all staves, `notes` the staff's notes in file order,
/// `step` is the staff's step unit.
pub fn to_line_end(slur: &Draft, barlines: &[&Draft], notes: &[&Draft], step: f32) -> Vec<(usize, f32)> {
    let Some(end) = line_end(slur, barlines, step) else { return Vec::new() };
    let mut pairs = vec![(6, end)];
    pairs.extend(last_nearest(notes, slur.get(3)).map(|x| (3, x)));
    pairs
}

/// Where CNR puts the slur's right end: at the last of `barlines` on its
/// staff or spanning it; `None` without one.
fn line_end(slur: &Draft, barlines: &[&Draft], step: f32) -> Option<f32> {
    let staff = slur.get(2).trunc();
    let reaching = |bar: &&&Draft| {
        let s = bar.get(2).trunc();
        staff == s || (bar.len() > 3 && s <= staff && staff <= s + bar.get(4) - 1.0)
    };
    let last = barlines.iter().filter(reaching).map(|b| b.get(3)).reduce(f32::max)?;
    Some(if slur.get(8) == -1.0 {
        ((f64::from(last) - f64::from(CNR_GAP)) - f64::from(step) * f64::from(CNR_STEP_GAP)) as f32
    } else {
        last
    })
}

/// One of the two ends of a slur.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    /// The left end, P3 and P4.
    Start,
    /// The right end, P6 and P5.
    End,
}

/// A place an end of a slur belongs at.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SlurEnd {
    pub side: Side,
    /// The note or rest it is at, as an index of the items; `None` for the
    /// start or end of the line.
    pub item: Option<usize>,
    /// P3 of a start, P6 of an end.
    pub at: f32,
    /// P4 or P5; `None` where the end may have any level.
    pub level: Option<f32>,
}

/// Every place an end of `slur` belongs at among `items`, the items of the
/// page: at the notes of its staff just clear of their heads and stems, as CV
/// puts it (a tie at each note, a slur once for notes that sound together);
/// at rests; before the first note as CNL, and at the last barline as CNR
/// puts it. None for endings, which belong to barlines.
pub fn slur_ends(slur: &Draft, items: &[Draft], staves: &StaffTable) -> Vec<SlurEnd> {
    if slur.code() != SLUR || ending(slur).is_some() {
        return Vec::new();
    }
    let (staff, below) = (slur.get(2) as i32, slur.get(7) < 0.0);
    let on_staff: Vec<(usize, &Draft)> =
        items.iter().enumerate().filter(|(_, d)| matches!(d.code(), NOTE | REST) && d.get(2) as i32 == staff).collect();
    let notes: Vec<(usize, &Draft)> = on_staff.iter().copied().filter(|(_, d)| d.code() == NOTE).collect();
    let chord = |x: f32| notes.iter().filter(move |(_, d)| d.get(3) == x);
    let tie = matches!(slur.get(8), -2.0 | -3.0);
    let places = on_staff.iter().filter_map(|&(i, d)| {
        let x = d.get(3);
        if d.code() == REST {
            return Some((i, x, None));
        }
        if tie {
            return Some((i, x, Some(tie_level(amod(d.get(4), 100.0).trunc() as i32, slur.get(7)))));
        }
        // The first of the notes at a place stands for them all.
        let first = chord(x).next().is_some_and(|&(j, _)| j == i);
        first.then(|| (i, x, clear_of(chord(x).map(|&(_, note)| note), below)))
    });
    let step = staves.get(staff).step as f32;
    let barlines: Vec<&Draft> = items.iter().filter(|d| d.code() == BARLINE).collect();
    let heads: Vec<&Draft> = notes.iter().map(|&(_, d)| d).collect();
    let of_line = [(Side::Start, line_start(slur, &heads, step)), (Side::End, line_end(slur, &barlines, step))];
    places
        .flat_map(|(i, at, level)| [Side::Start, Side::End].map(|side| SlurEnd { side, item: Some(i), at, level }))
        .chain(of_line.into_iter().filter_map(|(side, at)| Some(SlurEnd { side, item: None, at: at?, level: None })))
        .collect()
}

/// The P3 of the note nearest `x` (the last of equal distances); `None` without
/// notes, or where that note is at 0.
fn last_nearest(notes: &[&Draft], x: f32) -> Option<f32> {
    let distances = notes.iter().map(|n| ((x - n.get(3)).abs(), n.get(3)));
    distances.reduce(|best, next| if best.0 < next.0 { best } else { next }).map(|(_, at)| at).filter(|&at| at != 0.0)
}

/// The level of both ends of a tie with curve `curve` (P7) on a note at step
/// `d`: above the note for a curve up, below it for one down.
fn tie_level(d: i32, curve: f32) -> f32 {
    let above = curve > 0.0;
    let level = if d % 2 == 0 {
        d as f32 - 0.45 + if above { 0.9 } else { 0.0 }
    } else if above {
        (d + 1) as f32
    } else {
        (d - 1) as f32
    };
    match d {
        d if d > 10 && above => (d + 1) as f32,
        d if d < 4 && curve < 0.0 => (d - 1) as f32,
        _ => level,
    }
}

/// A note width in P3 spaces: STEP * 2.8333 / 25, with the STEP drawing the
/// beam leaves (staff step times the beam's size factor P18).
fn width_unit(item: &Draft, staves: &StaffTable) -> f32 {
    let size = if item.get(18) == 0.0 { 1.0 } else { item.get(18) };
    let step = (staves.get(item.get(2) as i32).step * f64::from(size)) as f32;
    step * WIDTH_UNIT / 25.0
}

/// The level of a slur end; one exactly on an odd step inside the staff moves
/// one step out, down if `below`.
fn off_line(level: f32, below: bool) -> f32 {
    if amod(level, 2.0) != 1.0 {
        return level;
    }
    match below {
        false if (level.trunc() as i32) < 12 => level + 1.0,
        true if (level.trunc() as i32) > 2 => level - 1.0,
        _ => level,
    }
}

/// How high (above) or low (below) a slur end clears `note`.
fn clearing_level(note: &Draft, below: bool) -> f32 {
    let n = note.len();
    let v = if n > 3 { amod(note.get(4), 100.0) } else { 0.0 };
    let stem = if n > 4 { note.get(5).trunc() as i32 % 100 } else { 0 };
    let length = if stem < 10 { NO_STEM } else if n > 7 { amod(note.get(8), 100.0) } else { 0.0 };
    let flags = if n > 8 { amod(note.get(9), 10.0).trunc() as i32 - 1 } else { 0 };
    let length = if flags > 0 { (flags * 2) as f32 + length } else { length };
    let off = match below {
        true if stem < 20 => return -HEAD_CLEARANCE + v,
        false if stem > 19 => return HEAD_CLEARANCE + v,
        true => -STEM_CLEARANCE - length,
        false => length + STEM_CLEARANCE,
    };
    let off = if note.get(4).abs() >= 100.0 { off * 0.6 } else { off };
    off + v
}

/// The level clear of all of `notes`, which stand at one place: above the
/// highest or below the lowest, stems included; `None` without notes.
fn clear_of<'a>(notes: impl Iterator<Item = &'a Draft>, below: bool) -> Option<f32> {
    let level = notes.map(|note| clearing_level(note, below)).reduce(|a, b| if below { a.min(b) } else { a.max(b) })?;
    Some(off_line(level, below))
}

/// The ends found, as indices of targets.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Ends {
    /// The target of the left end.
    first: usize,
    /// The target of the right end.
    right: Option<usize>,
    /// Whether the item has two ends at all.
    two: bool,
    /// Whether the right end went to the left end's note and the left end before
    /// it.
    before_start: bool,
}

/// The engine's search for the targets of one item's ends.
struct Search<'a> {
    item: &'a Draft,
    targets: &'a [&'a Draft],
    staves: &'a StaffTable,
    /// The slots: the parameters changed so far and their values.
    pairs: Vec<(usize, f32)>,
    /// The slot the next pair goes into.
    cursor: usize,
    /// The note width beams make up for.
    width: f32,
}

impl<'a> Search<'a> {
    /// A search with no changes yet.
    fn new(item: &'a Draft, targets: &'a [&'a Draft], staves: &'a StaffTable) -> Self {
        Search { item, targets, staves, pairs: Vec::new(), cursor: 0, width: width_unit(item, staves) }
    }

    /// Writes `pair` into the next slot.
    fn put(&mut self, pair: (usize, f32)) {
        match self.pairs.get_mut(self.cursor) {
            Some(slot) => *slot = pair,
            None => self.pairs.push(pair),
        }
        self.cursor += 1;
    }

    /// Both ends: P3 to the nearest target; P6 to the target nearest to it,
    /// or, when the left end lands at or after P6 on the staff's notes, P6 to
    /// that note and P3 a little before it. `None` without a target.
    fn ends(&mut self) -> Option<Ends> {
        let item = self.item;
        let e = |k: usize| item.get(k);
        let code = item.code();
        let first = self.pair(3, e(3))?;
        let left = self.pairs[0].1;
        let two = has_right_end(code)
            && (e(7) >= 0.0 || code != LINE || e(6) != 0.0)
            && (e(11) != 0.0 || code != BEAM || e(7) >= 0.0);
        if !two {
            return Some(Ends { first, right: None, two, before_start: false });
        }
        if ending(item).is_some() || left < e(6) {
            let right = self.retried_pair(6, e(6));
            return Some(Ends { first, right, two, before_start: false });
        }
        let lead = if e(8) <= -2.0 { LEAD + TIE_LEAD } else { LEAD };
        self.pairs = vec![(6, left), (3, left - lead)];
        Some(Ends { first, right: None, two, before_start: true })
    }

    /// Both ends of a slur on one note: P4 = P5 = that note's level ± 1.
    fn same_note_levels(&mut self, note: usize) {
        let level = (self.targets[note].get(4) % 100.0) + if self.item.get(7) < 0.0 { -1.0 } else { 1.0 };
        self.pairs.truncate(2);
        self.pairs.extend([(4, level), (5, level)]);
    }

    /// P4 and P5 clear of the end notes and their chords, the
    /// highest note above, the lowest below.
    fn end_levels(&mut self, first: usize, right: Option<usize>) {
        let below = self.item.get(7) < 0.0;
        let staff = self.item.get(2).trunc();
        for (param, end) in [(4, Some(first)), (5, right)] {
            let Some(end) = end else { break };
            let note = self.targets[end];
            if note.code() != NOTE {
                continue;
            }
            let x = note.get(3);
            let chord = self.targets.iter().enumerate().filter(|&(j, other)| {
                j == end || (other.code() == NOTE && other.get(3) == x && other.get(2).trunc() == staff)
            });
            if let Some(level) = clear_of(chord.map(|(_, other)| *other), below) {
                self.put((param, level));
            }
        }
    }

    /// Of the notes of the staff at the P3 of target `first`, the step nearest to
    /// P4 (the last of equals).
    fn chord_step(&self, first: usize) -> i32 {
        let note = self.targets[first];
        let (x, staff) = (note.get(3), note.get(2).trunc());
        let chord = self.targets.iter().filter(|o| o.code() == NOTE && o.get(2).trunc() == staff && o.get(3) == x);
        chord
            .fold((f32::MAX, 0), |(best, step), o| {
                let v = o.get(4) % 100.0;
                let d = (v - self.item.get(4)).abs();
                if d <= best { (d, v.trunc() as i32) } else { (best, step) }
            })
            .1
    }

    /// Parameter `param` to the target nearest `x` (the first of
    /// equals); returns the target's index, or `None` without a target.
    fn pair(&mut self, param: usize, x: f32) -> Option<usize> {
        if let Some(number) = ending(self.item) {
            return self.ending_pair(param, x, number);
        }
        let found = self.nearest(x)?;
        let target = self.targets[found];
        self.put((param, self.value(target)));
        if let Some(offset) = self.tremolo_offset(target) {
            self.put((14, offset));
        }
        Some(found)
    }

    /// The index of the target nearest to P3 = `x` (the first of equals), or `None`
    /// without a target.
    fn nearest(&self, x: f32) -> Option<usize> {
        num::nearest(self.targets.iter().map(|t| (t.get(3) - x).abs()).enumerate())
    }

    /// An end of ending bracket `number` at a barline: the first ending's
    /// left end keeps its place at a double bar, its right end stops short of
    /// the barline; the second ending's left end stops short only at a double
    /// bar and its right end needs a barline more than 4 P3 spaces on. Otherwise
    /// the search moves 2 spaces right, up to the page's right limit. Returns the
    /// barline's index, or `None` without barlines.
    fn ending_pair(&mut self, param: usize, mut x: f32, number: usize) -> Option<usize> {
        loop {
            let found = self.nearest(x)?;
            let bar = self.targets[found];
            let at = if bar.len() > 2 { bar.get(3) } else { 0.0 };
            let double = bar.len() > 4 && bar.get(5) == DOUBLE_BAR;
            let step = self.staves.get(bar.get(2) as i32).step as f32;
            let short = || (f64::from(at) - f64::from(ENDING_GAPS[number - 1] * step) / 25.0) as f32;
            let value = match (self.cursor, number) {
                (0, 1) => Some(if double { self.item.get(3) } else { at }),
                (0, _) => Some(if double { short() } else { self.item.get(3) }),
                (_, 1) => (at != 0.0).then(short),
                (_, _) => (at - self.pairs[0].1 > 4.0).then_some(at),
            };
            if let Some(value) = value {
                self.put((param, value));
                return Some(found);
            }
            x = (x + RETRY_STEP).max(SEARCH_LEFT);
            if x > RIGHT {
                self.put((param, self.item.get(6).min(RIGHT)));
                return Some(found);
            }
        }
    }

    /// The P3 an end takes at `target`; beams make up for a note's width (P20).
    fn value(&self, target: &Draft) -> f32 {
        let x = if target.len() > 2 { target.get(3) } else { 0.0 };
        let compensated = self.item.code() == BEAM
            && self.item.get(20) == 0.0
            && target.get(7) < 20.0
            && target.len() >= 20
            && target.get(20) != 0.0;
        if compensated { (self.width * target.get(20) + x) - self.width } else { x }
    }

    /// P14 of a tremolo beam (P7 < 0) over a half or whole note; `None` for other
    /// beams and notes.
    fn tremolo_offset(&self, target: &Draft) -> Option<f32> {
        let e7 = self.item.get(7);
        let head = target.get(6).round() as i32;
        if self.item.code() != BEAM || e7 >= 0.0 || target.len() <= 5 || target.code() != NOTE || !(2..4).contains(&head) {
            return None;
        }
        let base = if e7 >= -10.0 { SHORT_TREMOLO_OFFSET } else { TREMOLO_OFFSET };
        let own = match target.get(10) {
            10.0 => NOTE_OFFSET,
            20.0 => -NOTE_OFFSET,
            other if target.len() > 9 => other,
            _ => 0.0,
        };
        Some(own + base)
    }

    /// As [`Search::pair`], but while the new point lands where the point
    /// before did (unless that one was P6 or P12), the search goes on 2 P3 spaces
    /// further right; past the page's right limit the point goes to the limit.
    fn retried_pair(&mut self, param: usize, mut x: f32) -> Option<usize> {
        loop {
            let found = self.pair(param, x)?;
            let n = self.cursor;
            let Some(&(before, previous)) = n.checked_sub(2).and_then(|i| self.pairs.get(i)) else { return Some(found) };
            if self.pairs[n - 1].1 != previous || SETTLED_BEFORE.contains(&before) {
                return Some(found);
            }
            if x + RETRY_STEP >= RIGHT - 0.5 {
                self.pairs[n - 1].1 = RIGHT;
                return Some(found);
            }
            x += RETRY_STEP;
            self.cursor -= 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(x: f32, p4: f32, p5: f32) -> Draft {
        Draft::new(&[1.0, 1.0, x, p4, p5, 0.0, 1.0])
    }

    fn slur(p3: f32, p6: f32, p8: f32) -> Draft {
        Draft::new(&[5.0, 1.0, p3, 5.0, 5.0, p6, 2.0, p8])
    }

    #[test]
    fn endings_go_to_barlines_and_the_rest_to_notes() {
        let bar = Draft::new(&[14.0, 1.0, 100.0]);
        assert_eq!([1.0, 2.0, 3.0].map(|p8| ending(&slur(0.0, 10.0, p8))), [Some(1), Some(2), None]);
        assert!(is_target(&slur(0.0, 10.0, 1.0), &bar) && !is_target(&slur(0.0, 10.0, 0.0), &bar));
        assert!(is_target(&slur(0.0, 10.0, 0.0), &note(5.0, 1.0, 10.0)));
    }

    #[test]
    fn of_equally_near_notes_the_last_counts_and_one_at_0_does_not() {
        let nearest = |xs: &[f32]| {
            let notes: Vec<Draft> = xs.iter().map(|&x| note(x, 1.0, 10.0)).collect();
            last_nearest(&notes.iter().collect::<Vec<_>>(), 100.0)
        };
        assert_eq!((nearest(&[110.0, 90.0, 120.0]), nearest(&[0.0]), nearest(&[])), (Some(90.0), None, None));
    }

    #[test]
    fn slur_ends_stay_off_the_lines() {
        assert_eq!((off_line(5.0, false), off_line(5.0, true)), (6.0, 4.0));
        assert_eq!((off_line(13.0, false), off_line(1.0, true), off_line(4.0, false)), (13.0, 1.0, 4.0));
        assert_eq!((tie_level(5, 2.0), tie_level(5, -2.0), tie_level(12, 2.0), tie_level(2, -2.0)), (6.0, 4.0, 13.0, 1.0));
    }

    #[test]
    fn slurs_clear_heads_by_2_and_stems_by_more() {
        let (up, down) = (note(100.0, 6.0, 10.0), note(100.0, 6.0, 20.0));
        assert_eq!((clearing_level(&up, true), clearing_level(&down, false)), (4.0, 8.0));
        assert_eq!((clearing_level(&up, false), clearing_level(&down, true)), (STEM_CLEARANCE + 6.0, 6.0 - STEM_CLEARANCE));
        assert_eq!(clearing_level(&note(100.0, 106.0, 10.0), false), STEM_CLEARANCE * 0.6 + 6.0);
    }

    #[test]
    fn slur_ends_are_where_the_words_put_them() {
        let staves = StaffTable::default();
        let rest = Draft::new(&[2.0, 1.0, 60.0, 0.0, 0.0, 0.0, 1.0]);
        let elsewhere = Draft::new(&[1.0, 2.0, 50.0, 6.0, 10.0, 0.0, 1.0]);
        let bar = Draft::new(&[14.0, 1.0, 100.0]);
        // A chord at 20 with its stem down, a note at 80 with its stem up.
        let items = [note(20.0, 6.0, 20.0), note(20.0, 9.0, 20.0), elsewhere, rest, note(80.0, 4.0, 10.0), bar];
        let ends = |slur: &Draft, side: Side| -> Vec<(Option<usize>, f32, Option<f32>)> {
            slur_ends(slur, &items, &staves).iter().filter(|e| e.side == side).map(|e| (e.item, e.at, e.level)).collect()
        };
        let above = slur(20.0, 80.0, 0.0);
        let at_notes = [(Some(0), 20.0, Some(12.0)), (Some(3), 60.0, None), (Some(4), 80.0, Some(STEM_CLEARANCE + 4.0))];
        assert_eq!(ends(&above, Side::Start)[..3], at_notes);
        assert_eq!(ends(&above, Side::End)[..3], at_notes);
        assert_eq!(ends(&above, Side::End)[3], (None, 100.0, None));
        assert!(ends(&above, Side::Start)[3].1 < 20.0);
        // CV agrees.
        let targets: Vec<&Draft> = [&items[0], &items[1], &items[3], &items[4]].to_vec();
        let fitted = vertically_centred(&above, &targets, &staves).unwrap();
        assert_eq!(fitted, [(3, 20.0), (6, 80.0), (4, 12.0), (5, STEM_CLEARANCE + 4.0)]);
        // A tie at each note of the chord; an ending nowhere.
        assert_eq!(ends(&slur(20.0, 80.0, -2.0), Side::Start)[..2], [(Some(0), 20.0, Some(6.0 - 0.45 + 0.9)), (Some(1), 20.0, Some(10.0))]);
        assert!(slur_ends(&slur(20.0, 80.0, 1.0), &items, &staves).is_empty());
    }

    #[test]
    fn line_slurs_start_before_the_first_note_and_end_at_the_last_barline() {
        let notes = [note(50.0, 1.0, 10.0), note(20.0, 1.0, 10.0), note(80.0, 1.0, 10.0)];
        let notes: Vec<&Draft> = notes.iter().collect();
        assert_eq!(to_line_start(&slur(30.0, 70.0, -1.0), &notes, 25.0), [(3, 15.0), (6, 80.0)]);
        assert_eq!(to_line_start(&slur(30.0, 70.0, -2.0), &notes, 25.0), [(3, 10.5), (6, 80.0)]);
        assert_eq!(to_line_start(&slur(30.0, 70.0, -1.0), &[], 25.0), []);
        let bars = [[14.0, 1.0, 100.0, 1.0], [14.0, 0.0, 200.0, 2.0], [14.0, 3.0, 250.0, 1.0]].map(|bar| Draft::new(&bar));
        let bars: Vec<&Draft> = bars.iter().collect();
        assert_eq!(to_line_end(&slur(30.0, 70.0, 0.0), &bars, &notes, 25.0), [(6, 200.0), (3, 20.0)], "the bar of staff 0 spans two staves");
        assert_eq!(to_line_end(&slur(30.0, 70.0, 0.0), &bars[2..], &notes, 25.0), []);
    }
}

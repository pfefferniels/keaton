//! Pass 4: beams as code-6 items, and the stems of the beamed notes.
//!
//! Follows SCORE's beam routine and its beam-line routine; the stems reach the beams later,
//! on the stored items (stems.rs).

use crate::connect::{ConnectEntry, Connection, Side};
use crate::line::{item, Element, Line, Note, Reached, STEM_DOWN as DOWN, STEM_UP as UP};
use crate::marks::recompute_clearance;
use crate::notes::{StaffShift, StemMode};

/// Steepest beam slope in steps per P3 unit (a preference, 0.1 by default).
const MAX_SLOPE: f32 = 0.1;
/// Slopes are tried up to here: between notes at the same P3 a beam has no slope at all.
const STEEPEST: f32 = 1000.0;

/// A note, chord or rest as the automatic beaming sees it.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Slot {
    Note { quarters: f32, flagged: bool, grace: bool },
    Rest { quarters: f32 },
}

/// The notes, chords and rests of the line, in order.
fn slots(line: &Line) -> Vec<Slot> {
    line.elements
        .iter()
        .filter_map(|e| match e {
            Element::Note(n) => Some(Slot::Note { quarters: n.rhythm.quarters(), flagged: n.rhythm.tails() > 0, grace: n.is_grace() }),
            Element::Rest { rhythm, .. } => Some(Slot::Rest { quarters: rhythm.quarters() }),
            _ => None,
        })
        .collect()
}

/// Whether it is a grace note.
fn is_grace(slot: &Slot) -> bool {
    matches!(slot, Slot::Note { grace: true, .. })
}

/// Runs of two or more grace notes, with note numbers counted over the whole line.
fn grace_runs(slots: &[Slot]) -> Vec<Connection> {
    let numbered: Vec<(usize, bool)> = slots
        .iter()
        .scan(0, |number, slot| {
            if matches!(slot, Slot::Note { .. }) {
                *number += 1;
            }
            Some((*number, is_grace(slot)))
        })
        .collect();
    numbered
        .chunk_by(|a, b| a.1 == b.1)
        .filter(|run| run[0].1 && run.len() >= 2)
        .map(|run| Connection::new(run[0].0, run[run.len() - 1].0))
        .collect()
}

/// The groups of `xB`/`xBy`. Grace-note runs are beamed first. Then, after
/// `pickup` notes or rests, flagged notes are collected until a note without flags, or
/// until the time reaches the next multiple of `eighths` eighths; a rest after a flagged
/// note does not end a group. Grace notes in the pickup are skipped without being counted,
/// which shifts the note numbers after it, as in the engine.
///
/// # Preconditions
///
/// `eighths` is above 0; the walk has no end otherwise.
fn every_eighths(line: &Line, eighths: u32, pickup: u32) -> Vec<Connection> {
    let slots = slots(line);
    let pickup = pickup as usize;
    let counted: Vec<usize> = slots.iter().enumerate().filter(|(_, s)| !is_grace(s)).map(|(i, _)| i).collect();
    let start = match pickup {
        0 => 0,
        n if n > counted.len() => return Vec::new(),
        n => counted[n - 1] + 1,
    };
    let numbered_in_pickup = slots[..start].iter().filter(|s| matches!(s, Slot::Note { grace: false, .. })).count();

    // The engine treats 9 as a dotted quarter.
    let window = if eighths == 9 { 1.5f32 } else { eighths as f32 } / 2.0;
    let full = window - 0.001;
    let mut groups = grace_runs(&slots);
    let mut close = |group: &mut Option<(usize, usize)>| {
        if let Some((first, last)) = group.take().filter(|(first, last)| first < last) {
            groups.push(Connection::new(first, last));
        }
    };
    let mut number = numbered_in_pickup;
    let mut flagged = true;
    let mut time = 0.0f32;
    let mut group = None;
    for slot in &slots[start..] {
        match *slot {
            Slot::Note { grace: true, .. } => {
                number += 1;
                continue;
            }
            Slot::Note { quarters, flagged: f, .. } => {
                number += 1;
                flagged = f;
                if f {
                    group = Some((group.map_or(number, |(first, _)| first), number));
                }
                time += quarters;
            }
            Slot::Rest { quarters } => time += quarters,
        }
        if !flagged || time >= full {
            close(&mut group);
        }
        if time >= full {
            time -= window;
            while full < time {
                time -= window;
            }
            if time.abs() <= 0.001 {
                time = 0.0;
            }
        }
    }
    close(&mut group);
    groups
}

/// Level of the head a beam is measured from: the last in item order, which is
/// the head nearest the beam.
fn beam_side_level(note: &Note) -> f32 {
    note.heads.last().map_or(0.0, |h| h.level as f32)
}

/// The levels of the beam's ends (in note-level terms), and its direction: the one given,
/// or when that is 0 the side with the notes nearer the middle line. `levels` and `xs`
/// hold the beamed notes in order, at least one; `x1` and `x2` are the beam's ends.
fn beam_line(levels: &[f32], xs: &[f32], (x1, x2): (f32, f32), direction: i32) -> (f32, f32, i32) {
    let n = levels.len();
    let mut end = levels[n - 1];
    let mut start = levels[0];
    let highest = levels.iter().copied().fold(levels[0], f32::max);
    let lowest = levels.iter().copied().fold(levels[0], f32::min);
    let direction = if direction != 0 {
        direction
    } else {
        let above = highest - 7.0;
        let below = 7.0 - lowest;
        if above == below {
            let over = levels.iter().filter(|l| **l > 7.0).count();
            let under = levels.iter().filter(|l| **l < 7.0).count();
            if over < under {
                UP
            } else {
                DOWN
            }
        } else if above < below {
            UP
        } else {
            DOWN
        }
    };
    let extreme = if direction == UP { highest } else { lowest };
    let mut span = 0.0f32;
    let flat = if start == end {
        start != extreme
    } else if levels.iter().filter(|l| **l == extreme).count() >= 2 {
        true
    } else {
        span = x2 - x1;
        match inner_extreme(levels, xs, x1, start, end, direction, span) {
            None => false,
            Some(_) if start != extreme && end != extreme => true,
            Some((x, level)) => {
                // The beam passes a step clear of the inner note, pivoting on the extreme end.
                let through = if direction == DOWN { level + 1.0 } else { level - 1.0 };
                let (fixed_y, moving_y) = if direction == DOWN { (end, start) } else { (start, end) };
                if fixed_y <= moving_y {
                    start = pivot(x2, x, x1, end, through);
                } else {
                    end = pivot(x1, x, x2, start, through);
                }
                false
            }
        }
    };
    if flat {
        start = extreme;
        end = extreme;
    }

    let rising = if direction == DOWN {
        (start, end) = (start.min(14.0), end.min(14.0));
        start < end
    } else {
        (start, end) = (start.max(0.0), end.max(0.0));
        end < start
    };
    let mut difference = (start - end).abs();
    if difference > 1.5 && MAX_SLOPE < difference / span {
        if difference >= 3.0 {
            difference -= 1.0;
            let step = if direction == DOWN { 1.0 } else { -1.0 };
            if rising {
                start += step;
            } else {
                end += step;
            }
        }
        let (fixed_start, fixed_end) = (start, end);
        let mut slope = MAX_SLOPE;
        while slope < (difference / span).min(STEEPEST) {
            let mut excess = difference - span * slope;
            if direction == DOWN {
                excess = -excess;
            }
            if rising {
                end = excess + fixed_end;
            } else {
                start = excess + fixed_start;
            }
            if (end - start).abs() >= 1.0 {
                break;
            }
            slope += 0.01;
        }
    }
    let (start, end) = half_steps(start, end, direction);
    (start, end, direction)
}

/// The inner note sticking out furthest beyond the straight line between the ends, if it
/// does so by more than a step: (x, level).
fn inner_extreme(levels: &[f32], xs: &[f32], x1: f32, start: f32, end: f32, direction: i32, span: f32) -> Option<(f32, f32)> {
    let slope = (end - start) / span;
    let worst = levels.iter().zip(xs).skip(1).take(levels.len().saturating_sub(2)).fold(
        None::<(f32, f32, f32)>,
        |worst, (&level, &x)| {
            let line = (x - x1) * slope + start;
            let off = level - line;
            let beyond = if direction == DOWN { off < 0.0 } else { off > 0.0 };
            let worse = match worst {
                None => true,
                Some((_, _, w)) => (direction == DOWN && off < w) || (direction == UP && off > w),
            };
            if beyond && worse {
                Some((x, level, off))
            } else {
                worst
            }
        },
    );
    worst.filter(|(_, _, off)| if direction == DOWN { *off < -1.0 } else { *off > 1.0 }).map(|(x, level, _)| (x, level))
}

/// The level at `x_at` of the line through (`x_from`, `y_from`) and (`x_to`, `y_to`).
fn pivot(x_from: f32, x_to: f32, x_at: f32, y_from: f32, y_to: f32) -> f32 {
    let slope = ((y_to as f64 - y_from as f64) / (x_to as f64 - x_from as f64)) as f32;
    (x_at - x_from) * slope + y_from
}

/// Ends rounded down to half steps; a level beam on an odd step moves half a step off it
/// when it lies within the staff.
fn half_steps(start: f32, end: f32, direction: i32) -> (f32, f32) {
    let a = (start * 2.0) as i32;
    let b = (end * 2.0) as i32;
    let mut shift = 0.0;
    if a == b && (a / 2) % 2 != 0 {
        if direction == DOWN && a > 13 {
            shift = 0.5;
        } else if direction == UP && a < 15 {
            shift = -0.5;
        }
    }
    (a as f32 / 2.0 + shift, b as f32 / 2.0 + shift)
}

/// What both ends move by, in steps: away from the notes for groups with three or more
/// beams (`most_tails`), towards them for level beams far from the middle.
fn end_offset(direction: i32, start: f32, end: f32, most_tails: i32) -> f32 {
    let start_step = start as i32;
    let mut offset = 0;
    if most_tails > 2 {
        let lift = if (direction >= DOWN && start_step > 13) || (start_step < 1 && direction < DOWN) { 4 } else { 2 };
        offset = most_tails * 3 + lift - 9;
    }
    if direction < DOWN {
        if start_step >= 10 && end as i32 == start_step {
            offset -= 2;
        }
    } else {
        offset = -offset;
        if start_step < 5 && end as i32 == start_step {
            offset += 2;
        }
    }
    offset as f32 / 2.0
}

/// Which way a one-note secondary beam points at each note: -1 left, 1 right, 0 by
/// position. `tails` are the notes' flags, `fewest` the beams all of them share. Grace
/// notes (no tails counted) are passed over when looking at the neighbours.
fn stub_directions(tails: &[i32], fewest: i32) -> Vec<i32> {
    let n = tails.len();
    let flagged: Vec<usize> = (0..n).filter(|&i| tails[i] != 0).collect();
    let mut directions = vec![0; n];
    for (k, &i) in flagged.iter().enumerate() {
        let here = tails[i];
        let before = k.checked_sub(1).map_or(0, |p| tails[flagged[p]]);
        let after = flagged.get(k + 1).map_or(0, |&j| tails[j]);
        directions[i] = if here == fewest {
            0
        } else if i == n - 1 {
            if before < here {
                -1
            } else {
                0
            }
        } else if after != here && after < here && before < here {
            if before < after {
                1
            } else {
                -1
            }
        } else {
            0
        };
    }
    directions
}

/// Secondary beams in slots of three parameters (code, left x, right x; 0 marks the open
/// side of a stub), consumed level by level as in the engine's beam routine. `xs` are the
/// notes' P3; for the others see [`stub_directions`].
fn secondary_beams(tails: &[i32], xs: &[f32], fewest: i32) -> Vec<[f32; 3]> {
    let n = tails.len();
    let stubs = stub_directions(tails, fewest);
    let mut tails = tails.to_vec();
    let mut segments = Vec::new();
    let mut above = fewest;
    let mut i = 0;
    while i < n {
        let here = tails[i];
        if here == 0 || here == fewest {
            if here == fewest {
                above = fewest;
            }
            i += 1;
            continue;
        }
        let mut level = here;
        let mut deepest_end = i;
        let mut j = i;
        let mut stopped = false;
        while j + 1 < n {
            j += 1;
            let t = tails[j];
            if t == 0 {
                continue;
            }
            if t <= fewest {
                stopped = true;
                break;
            }
            deepest_end = j;
            level = level.min(t);
        }
        let last = if stopped { deepest_end } else { j };
        let (left, right) = if last == i {
            if stubs[i] >= 0 {
                (xs[i], 0.0)
            } else {
                (0.0, xs[i])
            }
        } else {
            (xs[i], xs[last])
        };
        segments.push([(above * 9 + level) as f32, left, right]);
        for t in tails[i..=last].iter_mut().filter(|t| **t == level) {
            *t = fewest;
        }
        above = level;
        i = (i..=last).find(|&k| tails[k] > level).unwrap_or(last + 1);
    }
    segments
}

/// The beam builder, which goes through the groups in the order typed.
struct Beamer<'a> {
    line: &'a mut Line,
    /// Stem direction a note got from its first beam or cannot change
    /// ([`fixed_direction`]), 0 for none, by note number, with a 0 at either end.
    beamed: Vec<i32>,
}

impl Beamer<'_> {
    /// Turns the stem of note `number` to `direction`, and with it the order of its
    /// heads, its dots and its mark. Nothing changes when it points there already.
    fn set_direction(&mut self, number: usize, direction: i32) {
        let first_entry = self.line.first_entry(number).unwrap_or(1);
        if let Some(note) = self.line.note_mut(number) {
            let down = direction == DOWN;
            if note.down != down {
                note.set_stem(down);
                if note.heads.len() > 1 {
                    note.table_extension = 0.0;
                    note.redot_after_turn(first_entry);
                }
                recompute_clearance(note);
            }
        }
    }

    /// The beam items of one group: one for every two secondary beams, at least one.
    /// Turns the stems of the group's notes and moves the tremolos on them.
    ///
    /// None when the group ends past the last note, joins a grace note and a normal one,
    /// or holds a note without flags; in the last case the stems have been turned all the
    /// same.
    ///
    /// The direction is that of the first note's or the last note's earlier beam or typed
    /// sign; without them down, unless the lowest stem head is further from the middle
    /// line than the highest.
    fn beam(&mut self, group: Connection) -> Vec<score_format::Item> {
        let count = self.line.note_count() + 1;
        let first = if group.first == 0 || group.first == 99 { 1 } else { group.first };
        let last = if group.last <= first { first + 1 } else { group.last };
        if first == 0 || last >= count {
            return Vec::new();
        }
        let grace = |n: usize| self.line.note(n).is_some_and(Note::is_grace);
        if grace(first) != grace(last) {
            return Vec::new();
        }
        let first_grace = grace(first);
        // The beam is encoded for small notes (|P4| >= 100) when the first note is one.
        let small_first = self.line.note(first).is_some_and(Note::is_small);
        // A note that already has a beam direction keeps it, whatever the sign says.
        let typed = |side: Option<Side>| match side {
            Some(Side::Above) => UP,
            Some(Side::Below) => DOWN,
            None => 0,
        };
        let known = |n: usize, side: Option<Side>| if self.beamed[n] != 0 { self.beamed[n] } else { typed(side) };
        let mut direction = match known(first, group.sides[0]) {
            0 => known(last, group.sides[1]),
            d => d,
        };

        if self.beamed[first] == 0 {
            let stem_levels: Vec<i32> = (first..=last)
                .filter_map(|n| self.line.note(n))
                .filter(|n| !n.is_small())
                .map(|n| n.stem_level())
                .collect();
            let lowest = stem_levels.iter().copied().min().unwrap_or(99);
            let highest = stem_levels.iter().copied().max().unwrap_or(-99);
            if direction == 0 {
                direction = if 7 - lowest <= highest - 7 { DOWN } else { UP };
            }
            for n in first..=last {
                if self.beamed[n] == 0 {
                    self.beamed[n] = direction;
                    self.set_direction(n, direction);
                } else {
                    let first_entry = self.line.first_entry(n).unwrap_or(1);
                    if let Some(note) = self.line.note_mut(n) {
                        note.turn_heads(direction == DOWN, first_entry);
                    }
                }
            }
        }

        let mut tails = Vec::new();
        let mut levels = Vec::new();
        let mut xs = Vec::new();
        let mut fewest = 99;
        let mut most = 0;
        for n in first..=last {
            let staff_steps = self.line.placement_steps(n, Reached::LastHead);
            let note = match self.line.note(n) {
                Some(note) => note,
                None => return Vec::new(),
            };
            let own = if note.is_grace() { 1 } else { note.rhythm.tails() };
            if own == 0 {
                return Vec::new();
            }
            let counted = if note.is_grace() { 0 } else { own };
            if counted != 0 {
                fewest = fewest.min(counted);
                most = most.max(counted);
            }
            if first_grace || counted != 0 {
                levels.push(beam_side_level(note) + staff_steps);
                xs.push(note.x);
            }
            tails.push(counted);
        }
        if levels.len() < 2 {
            return Vec::new();
        }
        let note_xs: Vec<f32> = (first..=last).filter_map(|n| self.line.note(n)).map(|n| n.x).collect();
        let (start, end, direction) = beam_line(&levels, &xs, (note_xs[0], note_xs[note_xs.len() - 1]), direction);

        let (y1, y2, fewest) = if first_grace || small_first {
            let size = if (start as i32) < 0 { -100.0 } else { 100.0 };
            let offset = if direction >= DOWN { -0.8 } else { 0.8 };
            let mut y1 = offset + start + size;
            if small_first && y1 > 90.0 && y1 < 100.0 {
                y1 = -100.0 - (100.0 - y1);
            }
            (y1, offset + end, if first_grace { 2 } else { fewest })
        } else {
            let offset = end_offset(direction, start, end, most);
            (offset + start, offset + end, fewest)
        };

        let head =[6.0, self.line.staff, note_xs[0], y1, y2, note_xs[note_xs.len() - 1], (fewest + direction) as f32, group.tuplet as f32, 0.0];
        let segments = if tails.iter().any(|t| *t != 0 && *t != tails[0]) { secondary_beams(&tails, &note_xs, fewest) } else { Vec::new() };
        self.point_unclaimed_stems(first..=last, direction);
        self.attach_tremolos(first..=last, &head, direction);
        if segments.is_empty() {
            return vec![item(&head)];
        }
        segments
            .chunks(2)
            .map(|pair| {
                let mut params = head.to_vec();
                params.extend(pair.iter().flatten());
                item(&params)
            })
            .collect()
    }

    /// Notes of the group that no beam has claimed yet (possible when the group's
    /// first note had its direction already) point their stems the beam's way, or away
    /// from the staff they were moved to. Only the stem changes; heads and marks stay.
    fn point_unclaimed_stems(&mut self, numbers: std::ops::RangeInclusive<usize>, direction: i32) {
        let unclaimed: Vec<usize> = numbers.filter(|n| self.beamed[*n] == 0).collect();
        for n in unclaimed {
            if let Some(note) = self.line.note_mut(n) {
                note.down = match note.shift {
                    StaffShift::Main => direction == DOWN,
                    StaffShift::Above => true,
                    StaffShift::Below => false,
                };
            }
        }
    }

    /// A tremolo of pass 3 on a beamed note takes the beam's ends and direction.
    fn attach_tremolos(&mut self, numbers: std::ops::RangeInclusive<usize>, beam: &[f32; 9], direction: i32) {
        let notes: Vec<(f32, i32)> = numbers.filter_map(|n| self.line.note(n)).map(|n| (n.x, n.rhythm.tails())).collect();
        for tremolo in self.line.attachments.iter_mut() {
            let p: Vec<f32> = tremolo.values();
            let is_tremolo = p.first() == Some(&6.0) && p.get(6).is_some_and(|v| *v < 0.0);
            let Some(&(x, tails)) = notes.iter().find(|(x, _)| is_tremolo && p.get(2) == Some(x)) else {
                continue;
            };
            let mut q = p.clone();
            q.resize(q.len().max(11), 0.0);
            q[2..6].copy_from_slice(&beam[2..6]);
            q[6] = -(direction as f32);
            q[9] = (tails * 10) as f32 + q[9] - 10.0;
            q[10] = x;
            *tremolo = item(&q);
        }
    }
}

/// A stem direction no beam can change: SU/SD fix the stems of the notes typed under them,
/// and pass 2 fixes the other grace stems upward.
fn fixed_direction(note: &Note) -> i32 {
    match (note.stem_mode, note.is_grace()) {
        (StemMode::Up, _) | (StemMode::Ordinary, true) => UP,
        (StemMode::Down, _) => DOWN,
        (StemMode::Ordinary, false) => 0,
    }
}

/// Beams the line's notes: adds the beam items to the attachments and turns the stems.
/// Groups that cannot be beamed are passed over, as in the engine.
pub(crate) fn apply(line: &mut Line, entries: &[ConnectEntry]) {
    let groups: Vec<Connection> = entries
        .iter()
        .flat_map(|entry| match *entry {
            ConnectEntry::Pair(c) => vec![c],
            ConnectEntry::EveryEighths { eighths, pickup } => every_eighths(line, eighths, pickup),
        })
        .collect();
    let beamed: Vec<i32> = std::iter::once(0).chain(line.notes().map(fixed_direction)).chain(std::iter::once(0)).collect();
    let mut beamer = Beamer { line, beamed };
    let made: Vec<score_format::Item> = groups.into_iter().flat_map(|g| beamer.beam(g)).collect();
    line.attachments.extend(made);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(grace: bool) -> Slot {
        Slot::Note { quarters: 0.5, flagged: true, grace }
    }

    #[test]
    fn grace_notes_are_beamed_in_runs_of_two_or_more() {
        let slots = [note(false), note(true), note(true), Slot::Rest { quarters: 1.0 }, note(true), note(false)];
        assert_eq!(grace_runs(&slots), [Connection::new(2, 3)]);
    }

    #[test]
    fn beams_turn_to_the_side_with_the_notes_nearer_the_middle() {
        let line = |levels: &[f32], direction| beam_line(levels, &[10.0, 60.0], (10.0, 60.0), direction);
        assert_eq!(line(&[4.0, 4.0], 0), (4.0, 4.0, UP));
        assert_eq!(line(&[10.0, 10.0], 0), (10.0, 10.0, DOWN));
        assert_eq!(line(&[4.0, 4.0], DOWN), (4.0, 4.0, DOWN));
    }

    #[test]
    fn a_line_through_two_points() {
        assert_eq!(pivot(0.0, 10.0, 5.0, 2.0, 4.0), 3.0);
        assert_eq!(pivot(0.0, 10.0, 20.0, 2.0, 4.0), 6.0);
    }

    #[test]
    fn beam_ends_are_rounded_down_to_half_steps() {
        assert_eq!(half_steps(3.3, 5.9, UP), (3.0, 5.5));
        assert_eq!(half_steps(6.0, 6.0, UP), (6.0, 6.0));
        assert_eq!(half_steps(7.0, 7.0, UP), (6.5, 6.5));
        assert_eq!(half_steps(7.0, 7.0, DOWN), (7.5, 7.5));
    }

    #[test]
    fn many_beams_move_away_from_the_notes() {
        assert_eq!(end_offset(UP, 5.0, 6.0, 1), 0.0);
        assert_eq!((end_offset(UP, 5.0, 6.0, 3), end_offset(DOWN, 7.0, 6.0, 3)), (1.0, -1.0));
        assert_eq!((end_offset(UP, 10.0, 10.0, 1), end_offset(DOWN, 4.0, 4.0, 1)), (-1.0, 1.0));
    }

    #[test]
    fn stubs_point_at_the_neighbour_with_more_beams() {
        assert_eq!(stub_directions(&[1, 2, 1], 1), [0, -1, 0]);
        assert_eq!(stub_directions(&[2, 1], 1), [1, 0]);
        assert_eq!(stub_directions(&[1, 2], 1), [0, -1]);
        assert_eq!(stub_directions(&[1, 3, 2], 1), [0, 1, 0]);
    }

    #[test]
    fn secondary_beams_join_neighbours_and_leave_stubs_open() {
        let beams = |tails: &[i32]| secondary_beams(tails, &[10.0, 20.0, 30.0], 1);
        assert_eq!(beams(&[1, 1, 1]), [[0.0; 3]; 0]);
        assert_eq!(beams(&[2, 2, 1]), [[11.0, 10.0, 20.0]]);
        assert_eq!(beams(&[1, 1, 2]), [[11.0, 0.0, 30.0]]);
        assert_eq!(beams(&[2, 1, 1]), [[11.0, 10.0, 0.0]]);
    }
}

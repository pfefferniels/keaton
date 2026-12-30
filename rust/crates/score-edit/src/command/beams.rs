//! Commands that fit notes to the beams and chords around them (WinScore
//! help, code 1 "Stems", code 6 "Stem Adjustments").

use score_render::staff::StaffTable;
use score_render::Document as RenderDocument;

use crate::codes::{BEAM, NOTE};
use crate::command::{auto_beam, Run};
use crate::error::EditError;
use crate::group::Region;
use crate::params::Draft;

/// P5 of a note: stem and accidental.
const STEM: usize = 5;
/// P7 of a note, in quarters; P7 of a beam: `10 × direction + beams`.
const DURATION: usize = 7;
/// P8 of a note: how many scale steps its stem is longer than normal.
const STEM_LENGTH: usize = 8;
/// P9 of a note: `10 × dots + tails`; P9 of a beam: where notes with stems
/// against it sit.
const DOTS_TAILS: usize = 9;
/// P15 of a note: its size, 0 for 1.
const SIZE_FACTOR: usize = 15;
/// P18 of a beam: its size, 0 for 1.
const BEAM_SIZE_FACTOR: usize = 18;
/// Head width in step units (f32 2.83333).
const HEAD_WIDTH: f32 = 2.83333;
/// Cue beams and their notes are drawn at this size, their beams this thick.
const CUE_SIZE: f32 = 0.6;
const CUE_THICKNESS: f32 = 0.8;
/// Steps between beam levels.
const BEAM_SPACING: f32 = 1.5;
/// How far a note may lie beyond the beam's ends and still belong to it.
const REACH: f32 = 0.1;
/// An opposite stem's P8 counts from 14 steps.
const OPPOSITE_BASE: f64 = 14.0;

/// What the AD… words change: ADX/ADJX/ADFX also fit stems going against
/// the beam's direction, ADF/ADFX shorten inner stems in the French manner.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StemFit {
    /// Notes with stems against the beam's direction are fitted too.
    pub opposite: bool,
    /// The stems between the outer ones end at the innermost beam.
    pub french: bool,
}

/// The engine keeps these intermediates as REAL*4.
fn f(x: f64) -> f64 {
    f64::from(x as f32)
}

/// A parameter as the engine calculates with it.
fn c(x: f32) -> f64 {
    f64::from(x)
}

/// `x` without its fraction.
fn trunc(x: f64) -> i64 {
    x.trunc() as i64
}

/// The engine's AMOD, kept as REAL*4.
fn amod(x: f64, y: f64) -> f64 {
    f(x - trunc(x / y) as f64 * y)
}

/// The stem direction digit of a note's P5: 1 up, 2 down, 0 none.
fn stem(draft: &Draft) -> i64 {
    trunc(amod(c(draft.get(STEM)), 100.0) / 10.0)
}

/// The hundreds of a P4: 0 at normal size, 1 at cue size.
fn cue_hundreds(p4: f32) -> i64 {
    trunc(c(p4) / 100.0).abs()
}

/// A beam line from P3 to P3 (0 for none).
type Span = (f64, f64);

/// The ends of the beam and of its second and third beams, as the engine
/// moves them before it measures.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Lines {
    main: Span,
    second: Span,
    third: Span,
}

/// P8 of one note under `beam` before the division by the note's size factor.
/// `note_stem` is the note's stem direction and `step` the step unit the engine
/// measures with; `staff_offset` converts a cross-staff note's P4 to the
/// beam's staff.
fn stem_length(beam: &Draft, note: &Draft, note_stem: i64, fit: StemFit, step: f64, staff_offset: f64) -> f64 {
    let b = |k: usize| c(beam.get(k));
    let ip7 = trunc(b(7));
    let up_beam = ip7 / 10 == 1;
    let cue = cue_hundreds(note.get(4)) > 0;
    let note_level = f(staff_offset + amod(c(note.get(4)), 100.0));
    let size = if cue { c(CUE_SIZE) } else { 1.0 };
    let h = f(size * c(HEAD_WIDTH) * step / 25.0);
    let beams = ip7 % 10;
    let thickness = if b(17) == 0.0 { 1.0 } else { b(17) };
    let thickness = if cue { f(thickness * c(CUE_THICKNESS)) } else { thickness };
    let (ip10, ip13) = (trunc(b(10)), trunc(b(13)));
    let extra = f((beams - 1) as f64 * c(BEAM_SPACING));
    let or_end = |v: f64, end: f64| if v == -1.0 { end } else { v };
    let nudge = |v: f64| if v != 0.0 && up_beam { f(h + v) } else { v };
    let shift = |v: f64| match v {
        10.0 => h,
        20.0 => -h,
        v => v,
    };
    let gap = |ip: i64, (from, to): Span| -> f64 {
        match ip {
            ip if ip < 0 && from != 0.0 && to != 0.0 => f(-((ip / 10) as f64 * c(BEAM_SPACING))),
            ip if ip < 0 => 0.0,
            ip => {
                let unit = if ip % 10 == 0 { 1 } else { ip % 10 };
                f((ip / 10 + unit - beams) as f64 * c(BEAM_SPACING))
            }
        }
    };
    let main = if up_beam { (f(h + b(3)), f(h + b(6))) } else { (b(3), b(6)) };
    let mut lines = Lines { main, second: (or_end(b(11), b(3)), or_end(b(12), b(6))), third: (or_end(b(14), b(3)), or_end(b(15), b(6))) };
    let mut second = 0.0;
    if ip10 != 0 {
        lines.second = (nudge(lines.second.0), nudge(lines.second.1));
        second = gap(ip10, lines.second);
    }
    let mut third = 0.0;
    if ip13 == 0 {
        lines.main = (f(shift(lines.third.0) + lines.main.0), f(shift(lines.third.1) + lines.main.1));
    } else {
        lines.third = (nudge(lines.third.0), nudge(lines.third.1));
        third = gap(ip13, lines.third);
    }
    let x = if note_stem == 1 { f(h + c(note.get(3))) } else { c(note.get(3)) };
    let x = if note.get(10) != 0.0 { f(shift(c(note.get(10))) + x) } else { x };
    let ip9 = trunc(b(9));
    let towards = if up_beam { -h } else { h };
    let moved = |digit: i64, (from, to): Span| {
        let from = if digit == 1 || digit == 3 { f(towards + from) } else { from };
        let to = if digit == 2 || digit == 3 { f(towards + to) } else { to };
        (from, to)
    };
    lines = Lines { main: moved(ip9 / 100, lines.main), second: moved(ip9 % 100 / 10, lines.second), third: moved(ip9 % 10, lines.third) };
    let span = f(lines.main.1 - lines.main.0);
    let (left, right) = (f(amod(b(4), 100.0) - note_level), f(b(5) - note_level));
    let (left, right) = if note_stem == 1 { (left, right) } else { (f(-left), f(-right)) };
    let level = f(((x - lines.main.0) / span) * (right - left) + left);
    let reach = c(REACH);
    let under = |(from, to): Span| x < to + reach && from - reach < x;
    let same = ip7 / 10 == note_stem;
    let counts = |ip: i64| if same { ip < 0 } else { ip > 0 };
    let add = if under(lines.second) && counts(ip10) { second } else { 0.0 };
    let add = if add < third && under(lines.third) && counts(ip13) { third } else { add };
    let length = if same {
        f(add + f(level / size))
    } else {
        f(add + ((extra + f(level / size)) - OPPOSITE_BASE) + thickness)
    };
    let inner = (lines.main.0 - x).abs() > reach && (lines.main.1 - x).abs() > reach;
    if !(fit.french && inner) {
        return length;
    }
    let within = |(from, to): Span, ip: i64| to != 0.0 && ip != 0 && from != 0.0 && from + reach <= x && x <= to - reach;
    let cut = if within(lines.second, ip10) { second } else { 0.0 };
    let cut = if within(lines.third, ip13) && cut < third { third } else { cut };
    f((length - extra) - cut)
}

/// Whether `note` takes part in the stem pass for `beam`: a stemmed note, but
/// no half note, of its staff and size between its ends, its stem in the beam's
/// direction unless `opposite`.
fn under_beam(beam: &Draft, note: &Draft, opposite: bool) -> bool {
    let reach = c(REACH);
    let note_stem = stem(note);
    note.code() == NOTE
        && trunc(c(note.get(2))) == trunc(c(beam.get(2)))
        && (c(beam.get(3)) - reach..=c(beam.get(6)) + reach).contains(&c(note.get(3)))
        && note_stem != 0
        && note.get(6) != 1.0
        && (trunc(c(beam.get(DURATION))) / 10 == note_stem || opposite)
        && cue_hundreds(beam.get(4)) == cue_hundreds(note.get(4))
}

/// Whether `draft` is a beam that stems are fitted to; tremolo beams (P7 < 0)
/// are not.
fn is_fitting_beam(draft: &Draft) -> bool {
    draft.code() == BEAM && draft.get(DURATION) >= 0.0
}

/// The cross-staff shift of a note with P12 set, in steps of `step`.
fn cross_staff_offset(note: &Draft, staves: &StaffTable) -> f64 {
    if note.get(12) == 0.0 {
        return 0.0;
    }
    let s = trunc(c(note.get(2))) as i32;
    let other = s + trunc(3.0 - c(note.get(12)) * 2.0) as i32;
    let d = trunc(f64::from(staves.get(s).level0) - f64::from(staves.get(other).level0));
    f(-(d as f64 / (staves.get(s).step * 7.0)))
}

/// `note` with P8 = `length` (divided by its size factor) and P9 without flags.
fn with_stem(note: &Draft, length: f64) -> Draft {
    let length = if note.get(SIZE_FACTOR) == 0.0 { length } else { f(length / c(note.get(SIZE_FACTOR))) };
    let mut out = note.clone();
    out.set(STEM_LENGTH, length as f32);
    let tails = c(note.get(DOTS_TAILS));
    if tails != 0.0 {
        out.set(DOTS_TAILS, f(tails - trunc(amod(tails, 10.0)) as f64) as f32);
    }
    out
}

/// The STEP global drawing `item` leaves: its staff's step times its size
/// factor (P15 of notes, P18 of beams), which the stem pass measures with.
fn drawn_step(item: &Draft, staves: &StaffTable, size_param: usize) -> f64 {
    let size = if item.get(size_param) == 0.0 { 1.0 } else { c(item.get(size_param)) };
    f(staves.get(item.get(2) as i32).step * size)
}

/// A note of the selected beam, fitted to it.
fn fitted(beam: &Draft, note: &Draft, fit: StemFit, staves: &StaffTable) -> Draft {
    let step = drawn_step(beam, staves, BEAM_SIZE_FACTOR);
    with_stem(note, stem_length(beam, note, stem(note), fit, step, cross_staff_offset(note, staves)))
}

/// Why a selected note keeps its stem.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Unfitted {
    /// The engine fits only notes shorter than a quarter.
    TooLong,
    /// No beam lies over the note, or it has no stem to fit.
    NoBeam,
}

/// ADJ on a note in edit mode: the longest stem any beam of
/// staff `on` over the note asks for. The engine compares the note's cue
/// hundreds with the beam's P1 / 100, which is always 0, so cue notes find
/// no beam; and it measures with the STEP that drawing the note left.
fn note_fitted(note: &Draft, beams: &[&Draft], on: f32, fit: StemFit, staves: &StaffTable) -> Result<Draft, Unfitted> {
    if note.get(DURATION) >= 1.0 {
        return Err(Unfitted::TooLong);
    }
    let note_stem = stem(note);
    if note_stem == 0 || note.get(6) == 1.0 || cue_hundreds(note.get(4)) != 0 {
        return Err(Unfitted::NoBeam);
    }
    let reach = c(REACH);
    let own = staves.get(note.get(2) as i32);
    let step = drawn_step(note, staves, SIZE_FACTOR);
    let same_staff = on == note.get(2);
    let longest = beams
        .iter()
        .filter(|b| b.get(2) == on && (c(b.get(3)) - reach..=c(b.get(6)) + reach).contains(&c(note.get(3))))
        .filter(|b| trunc(c(b.get(DURATION))) >= 1)
        .filter(|b| !same_staff || trunc(c(b.get(DURATION))) / 10 == note_stem || fit.opposite)
        .map(|b| stem_length(b, note, note_stem, fit, step, cross_staff_offset(note, staves)))
        .reduce(f64::max)
        .ok_or(Unfitted::NoBeam)?;
    let offset = if same_staff {
        0.0
    } else {
        let d = staves.get(on as i32).level0 - own.level0;
        let shift = f(f64::from(d) / (step * 7.0));
        if note.get(STEM) >= 20.0 { -shift } else { shift }
    };
    Ok(with_stem(note, f(offset + longest)))
}

/// The stem pass over `items` for `beam`, as AUTO and SPL end; nothing where
/// `beam` is not one that stems are fitted to.
fn fit_under(items: &mut [Draft], beam: &Draft, fit: StemFit, staves: &StaffTable) {
    if !is_fitting_beam(beam) {
        return;
    }
    items.iter_mut().filter(|d| under_beam(beam, d, fit.opposite)).for_each(|note| *note = fitted(beam, note, fit, staves));
}

impl Run<'_, '_> {
    /// AUTO, AUTOX, SPLn: the selected beams get their secondary beams from
    /// their notes' durations (further ones as new beams after them), and the
    /// notes' stems are fitted to them. Other selected items stay, and so do beams
    /// that [`auto_beam::run`] refuses.
    pub fn auto_beam(&mut self, word: auto_beam::Word) -> Result<(), EditError> {
        let staves = RenderDocument::new(self.tx.doc().file()).staves;
        self.selection().into_iter().for_each(|id| {
            let Some(edit) = self.tx.doc().index_of(id) else { return };
            let before = self.drafts();
            if before[edit].code() != BEAM {
                return;
            }
            let Some(outcome) = auto_beam::run(&before, edit, word) else { return };
            let mut items = outcome.items;
            if let Some(beam) = &outcome.stem_beam {
                fit_under(&mut items, beam, StemFit { opposite: word == auto_beam::Word::AutoX, french: false }, &staves);
            }
            self.store_drafts(&items);
            outcome.inserted.iter().enumerate().for_each(|(k, copy)| {
                self.tx.insert(edit + 1 + k, copy.to_item());
            });
        });
        Ok(())
    }

    /// ADJ (any AD… word but ADOF) with no item in edit mode: the stems under every
    /// beam of the area `staff left right top`, or of the whole file when no
    /// staff is given, fitted as plain ADJ does. Beams times items.
    pub fn adjust_stems_in_area(&mut self, numbers: &[f32]) -> Result<(), EditError> {
        let area = numbers.first().filter(|&&staff| staff != 0.0).and_then(|_| Region::parse(numbers));
        let staves = RenderDocument::new(self.tx.doc().file()).staves;
        let mut items = self.drafts();
        let beams: Vec<Draft> = items
            .iter()
            .filter(|d| is_fitting_beam(d))
            .filter(|d| area.as_ref().is_none_or(|a| (a.bottom..=a.top).contains(&d.get(2)) && a.contains_x(d.get(3))))
            .cloned()
            .collect();
        let plain = StemFit { opposite: false, french: false };
        beams.iter().for_each(|beam| fit_under(&mut items, beam, plain, &staves));
        self.store_drafts(&items);
        Ok(())
    }

    /// ADOF: each selected beam's P9 marks where notes with stems against
    /// it sit; CNX centres the beams first. Other selected items stay.
    pub fn stem_offsets(&mut self) -> Result<(), EditError> {
        let all = self.drafts();
        self.selected_places().into_iter().filter(|&i| all[i].code() == BEAM).for_each(|i| {
            let mut beam = all[i].clone();
            beam.set(DOTS_TAILS, auto_beam::stem_side_flags(&beam, &all));
            self.tx.replace_at(i, beam.to_item());
        });
        Ok(())
    }

    /// `ADJ [staff]`, ADJX, ADX, ADF, ADFX: the stems of the notes under each
    /// selected beam (tremolo beams with P7 < 0 are left alone), or of each
    /// selected note (`staff` names the beam's staff if not its own). A selected
    /// note without a beam stays; so does one of a quarter or longer, which the
    /// session's message then says.
    pub fn adjust_stems(&mut self, fit: StemFit, staff: Option<f32>) -> Result<(), EditError> {
        let all = self.drafts();
        let staves = RenderDocument::new(self.tx.doc().file()).staves;
        let beams: Vec<&Draft> = all.iter().filter(|d| d.code() == BEAM).collect();
        let mut too_long = false;
        let notes: Vec<(usize, Draft)> = self
            .selected_places()
            .into_iter()
            .flat_map(|place| -> Vec<(usize, Draft)> {
                let chosen = &all[place];
                match chosen.code() {
                    BEAM if is_fitting_beam(chosen) => all
                        .iter()
                        .enumerate()
                        .filter(|(_, d)| under_beam(chosen, d, fit.opposite))
                        .map(|(i, d)| (i, fitted(chosen, d, fit, &staves)))
                        .collect(),
                    NOTE => match note_fitted(chosen, &beams, staff.unwrap_or(chosen.get(2)), fit, &staves) {
                        Ok(note) => vec![(place, note)],
                        Err(why) => {
                            too_long |= why == Unfitted::TooLong;
                            Vec::new()
                        }
                    },
                    _ => Vec::new(),
                }
            })
            .collect();
        if too_long {
            self.session.message = Some("Adjust stems only for 1/8, 1/16, etc.".to_owned());
        }
        notes.into_iter().for_each(|(i, note)| self.tx.replace_at(i, note.to_item()));
        Ok(())
    }

    /// `CH [value]`: on a stemmed note, every note of its chord (same staff and
    /// P3) takes its duration, or `value`. Stemless chord notes do nothing.
    pub fn chord_rhythm(&mut self, value: Option<f32>) -> Result<(), EditError> {
        let all = self.drafts();
        let stemmed = self.selected_places().into_iter().map(|i| &all[i]).filter(|d| d.code() == NOTE && stem(d) != 0);
        stemmed.for_each(|note| {
            let duration = value.unwrap_or(note.get(DURATION));
            let in_chord = |d: &Draft| d.code() == NOTE && d.get(2) == note.get(2) && d.get(3) == note.get(3);
            all.iter().enumerate().filter(|(_, d)| in_chord(d)).for_each(|(i, d)| {
                let mut chord_note = d.clone();
                chord_note.set(DURATION, duration);
                self.tx.replace_at(i, chord_note.to_item());
            });
        });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ADJ: StemFit = StemFit { opposite: false, french: false };
    const ADX: StemFit = StemFit { opposite: true, french: false };

    #[test]
    fn stems_reach_the_beam_line() {
        let beam = Draft::new(&[6.0, 1.0, 100.0, 13.0, 15.0, 130.0, 11.0]);
        let note = Draft::new(&[1.0, 1.0, 110.0, 8.0, 10.0, 0.0, 0.5, 0.0, 11.0]);
        assert!(under_beam(&beam, &note, false));
        let length = stem_length(&beam, &note, 1, ADJ, 25.0, 0.0);
        assert!((length - 5.666_666).abs() < 1e-5, "{length}");
        let down = Draft::new(&[1.0, 1.0, 110.0, 8.0, 20.0, 0.0, 0.5, 0.0, 1.0]);
        assert!(!under_beam(&beam, &down, false) && under_beam(&beam, &down, true));
    }

    #[test]
    fn opposite_stems_count_from_fourteen_steps() {
        let beam = Draft::new(&[6.0, 1.0, 100.0, 13.0, 15.0, 120.0, 11.0]);
        let note = Draft::new(&[1.0, 1.0, 110.0, 8.0, 20.0, 0.0, 0.5]);
        let length = stem_length(&beam, &note, 2, ADX, 25.0, 0.0);
        assert!((length + 18.716_67).abs() < 1e-4, "{length}");
    }

    #[test]
    fn notes_that_no_beam_can_fit_say_why() {
        let staves = RenderDocument::new(&score_format::MusFile::empty()).staves;
        let beam = Draft::new(&[6.0, 1.0, 100.0, 13.0, 15.0, 130.0, 11.0]);
        let fitted = |params: &[f32]| note_fitted(&Draft::new(params), &[&beam], 1.0, ADJ, &staves).err();
        assert_eq!(fitted(&[1.0, 1.0, 110.0, 8.0, 10.0, 0.0, 0.5]), None);
        assert_eq!(fitted(&[1.0, 1.0, 110.0, 8.0, 10.0, 0.0, 1.0]), Some(Unfitted::TooLong));
        assert_eq!(fitted(&[1.0, 1.0, 110.0, 8.0, 0.0, 0.0, 0.5]), Some(Unfitted::NoBeam));
        assert_eq!(fitted(&[1.0, 1.0, 140.0, 8.0, 10.0, 0.0, 0.5]), Some(Unfitted::NoBeam));
        assert_eq!(fitted(&[1.0, 1.0, 110.0, 8.0, 20.0, 0.0, 0.5]), Some(Unfitted::NoBeam));
    }

    #[test]
    fn a_fitted_stem_counts_in_the_notes_own_size_and_has_no_tails() {
        let mut note = Draft::new(&[1.0, 1.0, 110.0, 8.0, 10.0, 0.0, 0.5, 0.0, 11.0]);
        note.set(SIZE_FACTOR, 0.5);
        let stemmed = with_stem(&note, 3.0);
        assert_eq!((stemmed.get(STEM_LENGTH), stemmed.get(DOTS_TAILS)), (6.0, 10.0));
    }
}

//! Edit-mode transformations of notes (code 1) and rests (code 2), after
//! the WinScore help on codes 1 and 2.
//!
//! Code 1's P5 packs `[100 parentheses] + 10 × stem + accidental`, with the
//! accidental's offset after the decimal point; P9 packs `10 × dots + tails`.

use crate::num::amod;
use crate::params::Draft;

/// P5 of a note: stem and accidental; P5 of a rest: its symbol.
const STEM: usize = 5;
/// P6 of a note: its head; P6 of a rest: its dots.
const HEAD: usize = 6;
/// P7, in quarters.
const DURATION: usize = 7;
/// P8 of a note: how many scale steps its stem is longer than normal.
const STEM_LENGTH: usize = 8;
/// P9 of a note: `10 × dots + tails`.
const DOTS_TAILS: usize = 9;
const LEVEL: usize = 4;
/// P11 of a note: a mark or tremolo strokes.
const MARK: usize = 11;
/// P19 of a note, which belongs to its dots.
const DOT_LEVEL: usize = 19;

/// P11 values above this are tremolo strokes.
const TREMOLO: f32 = 40.0;

/// Cue-size notes and rests carry 100 in P4.
const CUE: f32 = 100.0;

/// The digits of a note's P5 that the edit commands look at.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct StemDigits {
    parentheses: bool,
    stem: u32,
    accidental: u32,
}

impl StemDigits {
    /// The digits of a P5, whatever its sign and fraction.
    fn of(p5: f32) -> Self {
        let whole = p5.abs() as u32;
        Self { parentheses: whole / 100 % 10 == 1, stem: whole / 10 % 10, accidental: whole % 10 }
    }
}

/// Stem digit of P5: up.
pub const STEM_UP: u32 = 1;
/// Stem digit of P5: down.
pub const STEM_DOWN: u32 = 2;

/// FLI: stem up becomes stem down and back; stemless notes stay as they are.
pub fn flip_stem(draft: &mut Draft) {
    match StemDigits::of(draft.get(STEM)).stem {
        STEM_UP => draft.add(STEM, 10.0),
        STEM_DOWN => draft.add(STEM, -10.0),
        _ => {}
    }
}

/// NST: drops the stem digit, keeping accidental and parentheses.
pub fn remove_stem(draft: &mut Draft) {
    let stem = StemDigits::of(draft.get(STEM)).stem;
    draft.add(STEM, -10.0 * stem as f32);
}

/// FL, FLT, SHP, NAT, DBF, DBS, NAC: the accidental digit, without
/// parentheses; stem and offset stay.
pub fn set_accidental(draft: &mut Draft, accidental: Accidental) {
    let digits = StemDigits::of(draft.get(STEM));
    let parentheses = if digits.parentheses { 100.0 } else { 0.0 };
    draft.add(STEM, accidental.digit() as f32 - digits.accidental as f32 - parentheses);
}

/// The accidentals the edit words write, in the order of their digits in P5.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Accidental {
    None,
    Flat,
    Sharp,
    Natural,
    DoubleFlat,
    DoubleSharp,
}

impl Accidental {
    /// The accidental's digit in P5.
    fn digit(self) -> u32 {
        self as u32
    }

    /// The accidental of a digit of P5, or `None` for the quarter-tone ones.
    fn from_digit(digit: u32) -> Option<Self> {
        [Self::None, Self::Flat, Self::Sharp, Self::Natural, Self::DoubleFlat, Self::DoubleSharp]
            .get(digit as usize)
            .copied()
    }

    /// Semitones up from the plain letter.
    fn alteration(self) -> i32 {
        match self {
            Self::None | Self::Natural => 0,
            Self::Flat => -1,
            Self::Sharp => 1,
            Self::DoubleFlat => -2,
            Self::DoubleSharp => 2,
        }
    }

    /// The written accidental for an alteration; 0 is written as a natural. `None`
    /// beyond double flat and double sharp.
    fn for_alteration(semitones: i32) -> Option<Self> {
        match semitones {
            -2 => Some(Self::DoubleFlat),
            -1 => Some(Self::Flat),
            0 => Some(Self::Natural),
            1 => Some(Self::Sharp),
            2 => Some(Self::DoubleSharp),
            _ => None,
        }
    }
}

/// Which neighbouring letter a note takes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Spelling {
    /// ENH: sharps move up a letter, everything else down.
    Logical,
    /// ENHU, ENH+1: the letter above.
    Up,
    /// ENHD, ENH-1: the letter below.
    Down,
}

/// Semitones from the letter of scale step `step`, C being 0, to the letter
/// above it (E–F and B–C are 1).
fn letter_gap_above(step: i32) -> i32 {
    match step.rem_euclid(7) {
        2 | 6 => 1,
        _ => 2,
    }
}

/// ENH, ENHU, ENHD: the same pitch spelled with the neighbouring letter.
/// Quarter-tone accidentals and spellings beyond double flat or sharp are left alone.
pub fn respell(draft: &mut Draft, spelling: Spelling) {
    let p5 = draft.get(STEM);
    let digits = StemDigits::of(p5);
    let Some(accidental) = Accidental::from_digit(digits.accidental) else { return };
    let up = match spelling {
        Spelling::Logical => accidental.alteration() > 0,
        Spelling::Up => true,
        Spelling::Down => false,
    };
    let level = draft.get(LEVEL);
    let step = amod(level, CUE) as i32 - 1;
    let (shift, alteration) = if up {
        (1.0, accidental.alteration() - letter_gap_above(step))
    } else {
        (-1.0, accidental.alteration() + letter_gap_above(step - 1))
    };
    let Some(respelled) = Accidental::for_alteration(alteration) else { return };
    draft.set(LEVEL, level + shift);
    draft.add(STEM, respelled.digit() as f32 - digits.accidental as f32);
}

/// STM, STP: the stem `steps` scale steps longer.
pub fn lengthen_stem(draft: &mut Draft, steps: f32) {
    draft.add(STEM_LENGTH, steps);
}

/// STN: the stem as long as the engine makes it.
pub fn normal_stem(draft: &mut Draft) {
    draft.set(STEM_LENGTH, 0.0);
}

/// A plain note value: P6 head, P7 duration in quarters, number of tails (notes)
/// or P5 rest symbol (rests).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rhythm {
    pub head: f32,
    pub duration: f32,
    pub tails: f32,
    pub rest_symbol: f32,
}

pub const DOUBLE_WHOLE: Rhythm = Rhythm { head: 3.0, duration: 8.0, tails: 0.0, rest_symbol: -3.0 };
pub const WHOLE: Rhythm = Rhythm { head: 2.0, duration: 4.0, tails: 0.0, rest_symbol: -2.0 };
pub const HALF: Rhythm = Rhythm { head: 1.0, duration: 2.0, tails: 0.0, rest_symbol: -1.0 };
pub const QUARTER: Rhythm = Rhythm { head: 0.0, duration: 1.0, tails: 0.0, rest_symbol: 0.0 };
pub const EIGHTH: Rhythm = Rhythm { head: 0.0, duration: 0.5, tails: 1.0, rest_symbol: 1.0 };
pub const SIXTEENTH: Rhythm = Rhythm { head: 0.0, duration: 0.25, tails: 2.0, rest_symbol: 2.0 };
pub const THIRTY_SECOND: Rhythm = Rhythm { head: 0.0, duration: 0.125, tails: 3.0, rest_symbol: 3.0 };
pub const SIXTY_FOURTH: Rhythm = Rhythm { head: 0.0, duration: 0.0625, tails: 4.0, rest_symbol: 4.0 };

/// RHW, RHQ, RHE, …: head, duration and tails; dots are dropped.
pub fn set_note_rhythm(draft: &mut Draft, rhythm: Rhythm) {
    draft.set(HEAD, rhythm.head);
    draft.set(DURATION, rhythm.duration);
    draft.set(DOTS_TAILS, rhythm.tails);
}

/// RHW, RHQ, RHE, … on a rest: symbol and duration; its dots stay in P6.
pub fn set_rest_rhythm(draft: &mut Draft, rhythm: Rhythm) {
    draft.set(STEM, rhythm.rest_symbol);
    draft.set(DURATION, rhythm.duration);
}

/// The dots of a note.
fn dots(draft: &Draft) -> u32 {
    draft.get(DOTS_TAILS).abs() as u32 / 10 % 10
}

/// The duration factor of `dots` augmentation dots, 1 or 2.
fn dot_factor(dots: u32) -> f32 {
    match dots {
        2 => 1.75,
        _ => 1.5,
    }
}

/// The duration with `wanted` dots instead of `had`. The engine undoes the
/// other kind of dotting first, but not its own: DOT on a dotted value
/// multiplies by 1.5 again.
fn dotted(duration: f32, had: u32, wanted: u32) -> f32 {
    let undotted = if had != 0 && had != wanted { duration / dot_factor(had) } else { duration };
    undotted * dot_factor(wanted)
}

/// DOT, DDT on a note: P7 becomes the dotted value, P9's dot digit the number of dots.
pub fn set_dots(draft: &mut Draft, wanted: u32) {
    let had = dots(draft);
    draft.set(DURATION, dotted(draft.get(DURATION), had, wanted));
    draft.add(DOTS_TAILS, 10.0 * (wanted as f32 - had as f32));
}

/// DOT, DDT on a rest, which keeps the number of dots in P6.
pub fn set_rest_dots(draft: &mut Draft, wanted: u32) {
    let had = draft.get(HEAD).abs() as u32;
    draft.set(DURATION, dotted(draft.get(DURATION), had, wanted));
    draft.set(HEAD, wanted as f32);
}

/// NOD: no dots; the duration stays, and so does the dot spacing.
pub fn remove_dots(draft: &mut Draft) {
    draft.add(DOTS_TAILS, -10.0 * dots(draft) as f32);
    draft.set(DOT_LEVEL, 0.0);
}

/// SPA: the accidental `delta` further left, in P5's fraction; a note without
/// one stays.
pub fn space_accidental(draft: &mut Draft, delta: f32) {
    if StemDigits::of(draft.get(STEM)).accidental != 0 {
        draft.add(STEM, delta);
    }
}

/// ASP: a note with an accidental gets the fraction .22 in P5 (.26 for
/// digit 2), moving the accidental 2.2 (2.6) steps left; without one P13 + .5.
pub fn space_chord_accidental(draft: &mut Draft) {
    let p5 = draft.get(STEM);
    match StemDigits::of(p5).accidental {
        0 => draft.add(13, 0.5),
        2 => draft.set(STEM, p5.trunc() + 0.26),
        _ => draft.set(STEM, p5.trunc() + 0.22),
    }
}

/// NOS: the accidental back at its normal place.
pub fn unspace_accidental(draft: &mut Draft) {
    let p5 = draft.get(STEM);
    if StemDigits::of(p5).accidental != 0 {
        draft.set(STEM, p5.trunc());
    }
}

/// TM1, TRMn: a tremolo of `beams` strokes in P11 (40 + n). TM+, `beams`
/// `None`, adds one, up to nine; from none, or from nine, it gives one.
pub fn tremolo(draft: &mut Draft, beams: Option<f32>) {
    let current = draft.get(MARK);
    let value = match beams {
        Some(n) => TREMOLO + n,
        None if (TREMOLO + 1.0..TREMOLO + 9.0).contains(&current) => current + 1.0,
        None => TREMOLO + 1.0,
    };
    draft.set(MARK, value);
}

/// RH3, RH5, RH6, RH10, RH12, …: the duration of an n-tuplet note (4/n quarters),
/// with the head and tails of the plain value it replaces.
pub fn set_tuplet_rhythm(draft: &mut Draft, per_whole: f32) {
    let plain = [DOUBLE_WHOLE, WHOLE, HALF, QUARTER, EIGHTH, SIXTEENTH, THIRTY_SECOND, SIXTY_FOURTH]
        .into_iter()
        .rev()
        .find(|r| 4.0 / r.duration <= per_whole)
        .unwrap_or(DOUBLE_WHOLE);
    set_note_rhythm(draft, Rhythm { duration: 4.0 / per_whole, ..plain });
}

/// Whether a duration is a power of two of a quarter, as TRP and RHU want it.
fn is_plain_duration(duration: f32) -> bool {
    duration > 0.0 && duration.log2().fract() == 0.0
}

/// TRP (2/3) and RHU (4/5): the duration times `numerator / denominator`; a
/// duration that is not plain stays.
pub fn tuplet(draft: &mut Draft, numerator: f32, denominator: f32) {
    let duration = draft.get(DURATION);
    if is_plain_duration(duration) {
        draft.set(DURATION, duration * numerator / denominator);
    }
}

/// ADT: one more tail; the duration stays.
pub fn add_tail(draft: &mut Draft) {
    draft.add(DOTS_TAILS, 1.0);
}

/// NTA: no tails; dots and duration stay.
pub fn remove_tails(draft: &mut Draft) {
    let tails = draft.get(DOTS_TAILS).abs() as u32 % 10;
    draft.add(DOTS_TAILS, -(tails as f32));
}

/// CUE, CUX: 100 added to or taken from P4 (away from zero for negative
/// levels); a note or rest already so stays.
pub fn set_cue(draft: &mut Draft, cue: bool) {
    set_hundred(draft, LEVEL, cue);
}

/// Puts 100 into parameter `n` or takes it out, away from zero, unless it is
/// already so (cue size in P4, KSCU/KSNO in a key signature's P6).
pub fn set_hundred(draft: &mut Draft, n: usize, on: bool) {
    let value = draft.get(n);
    if (value.abs() >= CUE) == on {
        return;
    }
    let direction = if value < 0.0 { -1.0 } else { 1.0 };
    let change = if on { CUE } else { -CUE };
    draft.set(n, value + change * direction);
}

/// WB n, EU n on a rest: a whole rest (a bar rest from 4 on, its P6 spacing
/// cleared) or, `european`, a composite rest, with `number` written over it,
/// centred.
pub fn whole_bar_rest(draft: &mut Draft, european: bool, number: f32) {
    let kind = match (european, number < 4.0) {
        (true, _) => -10.0 - number,
        (false, true) => -2.0,
        (false, false) => -5.0,
    };
    if !european {
        draft.set(6, 0.0);
    }
    draft.set(5, kind);
    draft.set(8, number);
    draft.set(9, -1.0);
}

/// RHG: a grace note of the engine's default shape, at cue size and with one
/// tail.
pub fn make_grace(draft: &mut Draft) {
    set_cue(draft, true);
    draft.set(DURATION, 65.0);
    draft.set(STEM_LENGTH, 101.0);
    draft.set(DOTS_TAILS, 1.0);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(p5: f32, p4: f32) -> Draft {
        Draft::new(&[1.0, 1.0, 100.0, p4, p5, 0.0, 1.0])
    }

    #[test]
    fn flip_keeps_accidental_and_offset() {
        let mut d = note(12.25, 6.0);
        flip_stem(&mut d);
        assert_eq!(d.get(5), 22.25);
        let mut stemless = note(2.0, 6.0);
        flip_stem(&mut stemless);
        assert_eq!(stemless.get(5), 2.0);
    }

    #[test]
    fn accidentals_drop_parentheses_but_keep_the_offset() {
        let mut d = note(111.3, 6.0);
        set_accidental(&mut d, Accidental::Sharp);
        assert_eq!(d.get(5), 12.300_003, "f32 arithmetic, as the engine's 12.3000031");
        let mut e = note(112.25, 6.0);
        set_accidental(&mut e, Accidental::None);
        assert_eq!(e.get(5), 10.25);
    }

    fn respelled(p4: f32, p5: f32, spelling: Spelling) -> (f32, f32) {
        let mut d = note(p5, p4);
        respell(&mut d, spelling);
        (d.get(4), d.get(5))
    }

    #[test]
    fn enharmonics_as_the_engine_spells_them() {
        assert_eq!(respelled(6.0, 12.0, Spelling::Logical), (7.0, 11.0)); // A# -> Bb
        assert_eq!(respelled(6.0, 11.0, Spelling::Logical), (5.0, 12.0)); // Ab -> G#
        assert_eq!(respelled(6.0, 10.0, Spelling::Logical), (5.0, 15.0)); // A -> G##
        assert_eq!(respelled(3.0, 12.0, Spelling::Logical), (4.0, 13.0)); // E# -> F natural
        assert_eq!(respelled(1.0, 10.0, Spelling::Logical), (0.0, 12.0)); // C -> B#
        assert_eq!(respelled(104.0, 12.0, Spelling::Logical), (105.0, 11.0));
        assert_eq!(respelled(6.0, 11.0, Spelling::Up), (6.0, 11.0)); // Ab has no upper spelling
        assert_eq!(respelled(6.0, 10.0, Spelling::Up), (7.0, 14.0)); // A -> Bbb
    }

    #[test]
    fn dots_follow_the_engine() {
        let mut d = note(10.0, 6.0);
        set_dots(&mut d, 1);
        assert_eq!((d.get(7), d.get(9)), (1.5, 10.0));
        set_dots(&mut d, 1);
        assert_eq!((d.get(7), d.get(9)), (2.25, 10.0));
        let mut dd = Draft::new(&[1.0, 1.0, 100.0, 6.0, 10.0, 0.0, 1.75, 0.0, 20.0]);
        set_dots(&mut dd, 1);
        assert_eq!((dd.get(7), dd.get(9)), (1.5, 10.0));
    }

    #[test]
    fn tuplets_only_from_plain_values() {
        let mut d = Draft::new(&[1.0, 1.0, 100.0, 6.0, 10.0, 0.0, 0.75]);
        tuplet(&mut d, 2.0, 3.0);
        assert_eq!(d.get(7), 0.75);
        let mut e = Draft::new(&[1.0, 1.0, 100.0, 6.0, 10.0, 0.0, 0.25]);
        tuplet(&mut e, 2.0, 3.0);
        assert_eq!(e.get(7), 1.0 / 6.0);
    }

    #[test]
    fn cue_size_toggles_the_hundreds() {
        let mut d = note(10.0, 6.0);
        set_cue(&mut d, true);
        assert_eq!(d.get(4), 106.0);
        set_cue(&mut d, true);
        assert_eq!(d.get(4), 106.0);
        set_cue(&mut d, false);
        assert_eq!(d.get(4), 6.0);
        let mut low = note(10.0, -3.0);
        set_cue(&mut low, true);
        assert_eq!(low.get(4), -103.0);
    }

    #[test]
    fn whole_bar_rests_by_their_number() {
        let rest = |european: bool, number: f32| {
            let mut d = Draft::new(&[2.0, 1.0, 100.0, 0.0, 0.0, 1.5]);
            whole_bar_rest(&mut d, european, number);
            [5, 6, 8, 9].map(|n| d.get(n))
        };
        assert_eq!(rest(false, 3.0), [-2.0, 0.0, 3.0, -1.0]);
        assert_eq!(rest(false, 4.0), [-5.0, 0.0, 4.0, -1.0]);
        assert_eq!(rest(true, 5.0), [-15.0, 1.5, 5.0, -1.0]);
    }

    #[test]
    fn tuplet_notes_look_like_the_plain_value_above_them() {
        let made = |per_whole: f32| {
            let mut d = note(10.0, 6.0);
            set_tuplet_rhythm(&mut d, per_whole);
            (d.get(6), d.get(7), d.get(9))
        };
        assert_eq!(made(3.0), (1.0, 4.0 / 3.0, 0.0));
        assert_eq!(made(12.0), (0.0, 1.0 / 3.0, 1.0));
        assert_eq!(made(20.0), (0.0, 0.2, 2.0));
    }

    #[test]
    fn tremolo_strokes_count_up_to_nine() {
        let more = |p11: f32| {
            let mut d = note(10.0, 6.0);
            d.set(11, p11);
            tremolo(&mut d, None);
            d.get(11)
        };
        assert_eq!((more(5.0), more(41.0), more(48.0), more(49.0)), (41.0, 42.0, 49.0, 41.0));
    }

    #[test]
    fn a_chords_accidental_moves_by_its_width() {
        let spaced = |p5: f32| {
            let mut d = note(p5, 6.0);
            space_chord_accidental(&mut d);
            (d.get(5), d.get(13))
        };
        assert_eq!((spaced(12.5), spaced(11.0), spaced(10.5)), ((12.26, 0.0), (11.22, 0.0), (10.5, 0.5)));
    }

    #[test]
    fn tails_and_dots_go_without_the_other() {
        let mut d = Draft::new(&[1.0, 1.0, 100.0, 6.0, 10.0, 0.0, 0.75, 0.0, 12.0]);
        remove_tails(&mut d);
        assert_eq!(d.get(9), 10.0);
        add_tail(&mut d);
        remove_dots(&mut d);
        assert_eq!((d.get(7), d.get(9)), (0.75, 1.0));
        let mut rest = Draft::new(&[2.0, 1.0, 100.0, 0.0, 0.0, 1.0, 1.5]);
        set_rest_dots(&mut rest, 2);
        assert_eq!((rest.get(6), rest.get(7)), (2.0, 1.75));
    }
}

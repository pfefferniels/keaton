//! Edit-mode transformations of lines and hairpins (code 4), slurs and
//! brackets (code 5) and beams (code 6), after the WinScore help on codes 4–6.

use crate::params::Draft;

/// P16 of codes 4, 5 and 7: 1 when their ends are offset.
const OFFSET_FLAG: usize = 16;
/// P17 of codes 4 and 5: how far right of P3 the left end is drawn.
const LEFT_OFFSET: usize = 17;
/// P18 of codes 4, 5 and 7: how far right of P6 the right end is drawn.
const RIGHT_OFFSET: usize = 18;

/// One of the two ends of an item.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    Left,
    Right,
}

impl End {
    /// The parameter that offsets this end.
    fn param(self) -> usize {
        match self {
            End::Left => LEFT_OFFSET,
            End::Right => RIGHT_OFFSET,
        }
    }

    /// The end across.
    fn other(self) -> End {
        match self {
            End::Left => End::Right,
            End::Right => End::Left,
        }
    }
}

/// LOFFP, ROFFM, …: shift one end by `delta`, switching end offsets on in P16;
/// LOFF0, ROFF0: zero it, and P16 too once neither end is offset.
pub fn offset_end(draft: &mut Draft, end: End, delta: Option<f32>) {
    match delta {
        Some(delta) => {
            if draft.get(OFFSET_FLAG) == 0.0 {
                draft.set(OFFSET_FLAG, 1.0);
            }
            draft.add(end.param(), delta);
        }
        None => {
            draft.set(end.param(), 0.0);
            if draft.get(end.other().param()) == 0.0 {
                draft.set(OFFSET_FLAG, 0.0);
            }
        }
    }
}

/// Code 7 offsets its right end by P18, switched on with P16 = 1 (ROFFP, ROFF n);
/// its left end by P15 alone.
pub fn offset_trill_right(draft: &mut Draft, to: Offset) {
    draft.set(OFFSET_FLAG, 1.0);
    match to {
        Offset::By(delta) => draft.add(RIGHT_OFFSET, delta),
        Offset::To(value) => draft.set(RIGHT_OFFSET, value),
    }
}

/// How an end offset changes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Offset {
    /// By this much.
    By(f32),
    /// To this value.
    To(f32),
}

/// SPD+1, SPD-: hairpin spread in P7, whose sign gives the direction; up to
/// 1 counts as the default 2.3.
pub fn spread_hairpin(draft: &mut Draft, delta: f32) {
    let p7 = draft.get(7);
    let spread = if p7.abs() <= 1.0 { DEFAULT_SPREAD } else { p7.abs() };
    let sign = if p7 < 0.0 { -1.0 } else { 1.0 };
    draft.set(7, sign * (spread + delta));
}

/// The spread the engine draws for a P7 of up to 1.
const DEFAULT_SPREAD: f32 = 2.3;

/// VERT: a vertical line of ten steps up from the left end.
pub fn make_vertical(draft: &mut Draft) {
    draft.set(6, draft.get(3));
    draft.set(5, draft.get(4) + 10.0);
}

/// SLTRIP: a triplet number on the slur (P16 = 3), or off again together with
/// the tuplet number, its offset and its font (P8, P9, P14).
pub fn toggle_triplet(draft: &mut Draft) {
    if draft.get(16) == 0.0 {
        draft.set(16, 3.0);
    } else {
        [8, 9, 14, 16].into_iter().for_each(|n| draft.set(n, 0.0));
    }
}

/// NUML, NUMR, NUMU, NUMD: the tuplet number's offset (P17, P18), only on
/// slurs that carry a number in P8.
pub fn move_number(draft: &mut Draft, dx: f32, dy: f32) {
    if draft.get(8) != 0.0 {
        draft.add(17, dx);
        draft.add(18, dy);
    }
}

/// TRMn on a beam: a tremolo of n strokes (P7 = -10, P10 = 10 + n).
pub fn beam_tremolo(draft: &mut Draft, strokes: f32) {
    draft.set(7, -10.0);
    draft.set(10, 10.0 + strokes);
}

/// Slurs whose P8 is 1 or more (endings, tuplet brackets) keep their P7 under CR.
const BRACKETS_FROM: f32 = 1.0;

/// CR on a slur: P7 is 0.9 plus a twentieth of its length (ties a
/// little shorter) plus a tenth of its rise, downwards for a slur below.
/// Brackets (P8 of 1 or more) stay as they are.
pub fn default_curve(draft: &mut Draft) {
    let e = |k: usize| draft.get(k);
    if e(8) >= BRACKETS_FROM {
        return;
    }
    let length = e(6) - e(3);
    let length = if -4.0 < e(8) && e(8) < -1.0 { e(8) * 2.0 + length } else { length };
    let base = f64::from(length) / 20.0 + f64::from(0.9_f32);
    let curve = (f64::from((e(5) - e(4)).abs()) * f64::from(0.1_f32) + base) as f32;
    draft.set(7, if e(7) < 0.0 { -curve } else { curve });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn end_offsets_switch_p16() {
        let mut line = Draft::new(&[4.0, 1.0, 50.0, 5.0, 10.0, 120.0]);
        offset_end(&mut line, End::Left, Some(0.5));
        offset_end(&mut line, End::Right, Some(-0.5));
        assert_eq!((line.get(16), line.get(17), line.get(18)), (1.0, 0.5, -0.5));
        offset_end(&mut line, End::Left, None);
        assert_eq!(line.get(16), 1.0);
        offset_end(&mut line, End::Right, None);
        assert_eq!(line.get(16), 0.0);
    }

    #[test]
    fn triplet_toggles_with_its_number() {
        let mut slur = Draft::new(&[5.0, 1.0, 50.0, 5.0, 10.0, 120.0, 2.0, 3.0, 0.5, 0.0, 0.0, 0.0, 0.0, 4.0, 0.0, 3.0]);
        toggle_triplet(&mut slur);
        assert_eq!((slur.get(7), slur.get(8), slur.get(14), slur.get(16)), (2.0, 0.0, 0.0, 0.0));
        toggle_triplet(&mut slur);
        assert_eq!(slur.get(16), 3.0);
    }

    #[test]
    fn hairpins_spread_from_the_default_and_keep_their_direction() {
        let spread = |p7: f32, delta: f32| {
            let mut hairpin = Draft::new(&[4.0, 1.0, 50.0, 5.0, 999.0, 120.0, p7]);
            spread_hairpin(&mut hairpin, delta);
            hairpin.get(7)
        };
        assert_eq!((spread(0.0, 0.5), spread(-1.0, 0.5), spread(-4.0, -0.5)), (2.8, -2.8, -3.5));
    }

    #[test]
    fn only_numbers_there_are_move() {
        let mut slur = Draft::new(&[5.0, 1.0, 50.0, 5.0, 5.0, 120.0, 2.0, 0.0]);
        move_number(&mut slur, 0.5, 1.0);
        assert_eq!((slur.get(17), slur.get(18)), (0.0, 0.0));
        slur.set(8, 3.0);
        move_number(&mut slur, 0.5, 1.0);
        assert_eq!((slur.get(17), slur.get(18)), (0.5, 1.0));
    }

    #[test]
    fn the_default_curve_keeps_its_side_and_leaves_brackets() {
        let curve = |p7: f32, p8: f32| {
            let mut slur = Draft::new(&[5.0, 1.0, 100.0, 5.0, 5.0, 120.0, p7, p8]);
            default_curve(&mut slur);
            slur.get(7)
        };
        assert_eq!((curve(3.0, 0.0), curve(-3.0, 0.0), curve(5.0, 1.0)), (1.9, -1.9, 5.0));
    }
}

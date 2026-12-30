//! P1 of the item kinds the commands tell apart.

pub(crate) const NOTE: i32 = 1;
pub(crate) const REST: i32 = 2;
pub(crate) const CLEF: i32 = 3;
/// Lines and hairpins.
pub(crate) const LINE: i32 = 4;
/// Slurs, ties, endings and tuplet brackets.
pub(crate) const SLUR: i32 = 5;
pub(crate) const BEAM: i32 = 6;
/// Trills, octave lines and pedals.
pub(crate) const TRILL: i32 = 7;
/// Boxes, circles and guitar grids.
pub(crate) const BOX: i32 = 12;
pub(crate) const BARLINE: i32 = 14;
/// Key signatures.
pub(crate) const KEY: i32 = 17;

/// Whether P6 of items of `code` is the P3 of a right end: lines, slurs,
/// beams and trills.
pub(crate) fn has_right_end(code: i32) -> bool {
    (LINE..=TRILL).contains(&code)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_4_to_7_have_a_right_end() {
        assert_eq!((0..=18).filter(|&code| has_right_end(code)).collect::<Vec<_>>(), [LINE, SLUR, BEAM, TRILL]);
    }
}

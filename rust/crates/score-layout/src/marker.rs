//! The markers of an event list. An entry above 0 is a duration; an entry below 0 marks an
//! item that takes no time, by its code negated.

/// A plain barline.
pub const BARLINE: f32 = -14.0;
/// A barline with P12 > 0; the line-up counts it as [`BARLINE`].
pub const BARLINE_P12: f32 = -140.0;
/// A clef as the events hold it.
pub const CLEF: f32 = -3.0;
/// The clef that opens the line, in the lists the line-up merges.
pub const START_CLEF: f32 = -15.0;
/// A key signature.
pub const KEY: f32 = -17.0;
/// A meter.
pub const METER: f32 = -18.0;

/// Whether an entry is a barline of either kind.
pub fn is_barline(entry: f32) -> bool {
    entry == BARLINE || entry == BARLINE_P12
}

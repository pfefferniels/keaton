//! SCORE's layout commands on an item list: LI lines up the notes of a system, spacing
//! them by duration across all its staves; J justifies, making room for accidentals,
//! dots, flags and shifted heads; LJ does both, and LJA does LJ on all staves with notes.
//!
//! This follows WinScore's routines for the command's main pass, the sort, the events,
//! the merge, the spacing, the mapping, the grace notes, the justification and LJA's
//! system. Results are compared item by item in `tests/layout.rs`.
//!
//! The engine sorts the whole file before it lines up, so the result is a reordered list:
//! [`Layout::source`] tells which input item each output item is.
//!
//! # Examples
//!
//! A half note gets one and a half times the space of a quarter:
//!
//! ```
//! use score_format::Item;
//! use score_layout::{line_up, Options, StaffRange};
//!
//! let note = |x: f32, quarters: f32| Item::from_values(&[1.0, 1.0, x, 5.0, 10.0, 0.0, quarters]);
//! let items = [note(0.0, 1.0), note(10.0, 2.0), note(20.0, 1.0)];
//!
//! let layout = line_up(&items, StaffRange::from_answer(1, 1), &Options::default())?;
//! let x: Vec<f32> = layout.items.iter().map(|item| item.param(3)).collect();
//! assert!(((x[2] - x[1]) / (x[1] - x[0]) - 1.5).abs() < 1e-4);
//! # Ok::<(), score_layout::LayoutError>(())
//! ```

mod events;
mod grace;
mod justify;
mod lineup;
mod marker;
mod merge;
mod num;
mod prepare;
mod rows;
mod sort;
mod spacing;

use std::fmt;

use score_format::{Item, STAFF_LIMIT};

use crate::lineup::Lineup;
use crate::prepare::{prepare, staff_steps};
use crate::rows::{Row, REST};
use crate::sort::sort_rows;

/// The system a layout command works on: staves `first..=last`, as answered to the
/// engine's question "Enter Lowest Staff# of system and how many staves". Staves
/// without notes are passed over; a range above the file's last staff leaves the
/// items only sorted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StaffRange {
    pub first: i32,
    pub last: i32,
}

impl StaffRange {
    /// The answer "lowest count": `lowest` and the `count - 1` staves above it. A
    /// count below 1 counts as 1.
    pub fn from_answer(lowest: i32, count: i32) -> Self {
        StaffRange { first: lowest, last: lowest.saturating_add(count.max(1) - 1) }
    }
}

/// What a layout command takes besides the system.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Options {
    /// The right limit of the line in P3 units: notes and beam ends within 1 of it
    /// move to 1 before it, and a line without a closing barline ends here.
    pub right: f32,
    /// The x range (left, right) of the source box; answering with staff numbers
    /// gives the whole width. J alone justifies this range; LJ justifies the range
    /// it lined up.
    pub source_box: (f32, f32),
}

impl Default for Options {
    fn default() -> Self {
        Options { right: 200.0, source_box: (0.0, 200.0) }
    }
}

/// The items after a layout command, in their new order.
#[derive(Debug, Clone, PartialEq)]
pub struct Layout {
    pub items: Vec<Item>,
    /// `source[i]` is the index in the input of `items[i]`; a permutation, since items
    /// are neither created nor removed.
    pub source: Vec<usize>,
}

/// Why the engine gives up on a layout command.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum LayoutErrorKind {
    /// The staves of the system do not last equally long (the engine's message "Staff n
    /// has x beats"): staff `staff` lasts `beats` quarters, the first staff with notes
    /// `before`.
    UnequalStaves { staff: i32, beats: f32, before: f32 },
    /// No staff of the system has notes or rests.
    NoNotes,
    /// The rhythm of staff `staff` cannot be matched with the others'.
    Unalignable { staff: i32 },
    /// A P4 of 900 or more, which makes the engine's sort repeat items.
    P4TooLarge,
    /// One of the engine's loops would not end.
    NoEnd,
}

impl fmt::Display for LayoutErrorKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            LayoutErrorKind::UnequalStaves { staff, beats, before } => {
                write!(f, "staff {staff} has {beats:.3} beats, the staff before {before:.3}")
            }
            LayoutErrorKind::NoNotes => write!(f, "no staff of the system has notes"),
            LayoutErrorKind::Unalignable { staff } => write!(f, "the rhythm of staff {staff} cannot be aligned"),
            LayoutErrorKind::P4TooLarge => write!(f, "an item has P4 >= 900"),
            LayoutErrorKind::NoEnd => write!(f, "the layout does not terminate"),
        }
    }
}

/// A layout command the engine gave up on, with the items as they were then.
#[derive(Debug, Clone, PartialEq)]
pub struct LayoutError {
    pub kind: LayoutErrorKind,
    pub layout: Layout,
}

impl fmt::Display for LayoutError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.kind.fmt(f)
    }
}

impl std::error::Error for LayoutError {}

/// What a layout command does, from its letters: L lines up, J justifies.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Command {
    /// LI
    LineUp,
    /// J
    Justify,
    /// LJ
    LineUpAndJustify,
}

/// LI: lines up the system `range`; see [`layout`].
pub fn line_up(items: &[Item], range: StaffRange, options: &Options) -> Result<Layout, LayoutError> {
    layout(items, Command::LineUp, range, options)
}

/// J: justifies the system `range` within `options.source_box`; see [`layout`].
pub fn justify(items: &[Item], range: StaffRange, options: &Options) -> Result<Layout, LayoutError> {
    layout(items, Command::Justify, range, options)
}

/// LJ: lines up the system `range`, then justifies it; see [`layout`].
pub fn line_up_and_justify(items: &[Item], range: StaffRange, options: &Options) -> Result<Layout, LayoutError> {
    layout(items, Command::LineUpAndJustify, range, options)
}

/// LJA: LJ on all staves with notes or rests; see [`layout`]. The engine answers
/// its own question with the lowest and the highest such staff, and reads the
/// second number as a count, as for a typed answer. Without notes or rests
/// nothing changes, and the items stay unsorted.
pub fn line_up_and_justify_all(items: &[Item], options: &Options) -> Result<Layout, LayoutError> {
    let staves: Vec<i32> = items.iter().filter(|it| it.code() < 3 && it.params().len() > 6 && it.param(7) > 0.0).map(|it| it.staff()).collect();
    match (staves.iter().min(), staves.iter().max()) {
        (Some(&lowest), Some(&highest)) => line_up_and_justify(items, StaffRange::from_answer(lowest, highest), options),
        _ => Ok(Layout { items: items.to_vec(), source: (0..items.len()).collect() }),
    }
}

/// The sort the layout commands (and TR) start with: every P3 rounded to
/// hundredths, then the items ordered by staff and P3. Items at the same place
/// keep their order, but notes and rests come before other codes, and lower P4
/// before higher.
///
/// # Errors
///
/// [`LayoutErrorKind::P4TooLarge`]; the items then have their P3 rounded and stay in
/// their order.
pub fn sort(items: &[Item]) -> Result<Layout, LayoutError> {
    on_rows(items, sort_rows)
}

/// Runs a layout command on the system `range`, as the engine does after the
/// answer and "yes" to "Source Box O.K.?". The result holds the whole file,
/// sorted; only the staves of the system are laid out.
///
/// # Errors
///
/// The [`LayoutErrorKind`] the engine stops at, with the items as they are then.
/// J alone fails only with [`LayoutErrorKind::P4TooLarge`].
///
/// # Complexity
///
/// Quadratic in the number of items at worst: every item is compared with the
/// events of its staff.
pub fn layout(items: &[Item], command: Command, range: StaffRange, options: &Options) -> Result<Layout, LayoutError> {
    on_rows(items, |rows| layout_rows(rows, command, range, options))
}

/// The items after `work` on their rows, with the index each came from; an error
/// of `work` carries the rows as they were left.
fn on_rows(items: &[Item], work: impl FnOnce(&mut [Row]) -> Result<(), LayoutErrorKind>) -> Result<Layout, LayoutError> {
    let mut rows: Vec<Row> = items.iter().enumerate().map(|(i, item)| Row::of(item, i)).collect();
    let outcome = work(&mut rows);
    let layout = Layout {
        items: rows.iter().map(|row| row.to_item(&items[row.source])).collect(),
        source: rows.iter().map(|row| row.source).collect(),
    };
    match outcome {
        Ok(()) => Ok(layout),
        Err(kind) => Err(LayoutError { kind, layout }),
    }
}

/// Runs `command` on the rows of a file: sorts and adjusts them, then lines up,
/// justifies or both, and marks whole-measure rests. Stops after the sort when
/// `range` starts above the last staff.
fn layout_rows(rows: &mut [Row], command: Command, range: StaffRange, options: &Options) -> Result<(), LayoutErrorKind> {
    let [mut lo, hi] = [range.first, range.last].map(|staff| staff.clamp(-STAFF_LIMIT, STAFF_LIMIT));
    let Some(hi) = prepare(rows, lo, hi, options.right, options.source_box)? else {
        return Ok(());
    };
    let steps = staff_steps(rows);
    let mut extent = options.source_box;
    if command != Command::Justify {
        let mut lineup = Lineup::new(rows, lo, hi, options.right, steps.clone());
        lineup.run()?;
        (extent, lo) = lineup.extent();
    }
    if command != Command::LineUp {
        justify::justify(rows, (lo, hi), extent, options.right, &steps);
    }
    mark_whole_rests_for_centring(rows, lo, hi, extent.0, options.source_box.1);
    Ok(())
}

/// Whole-measure rests in the lined-up area get P9 = -1, so they are centred in their
/// measures when drawn.
fn mark_whole_rests_for_centring(rows: &mut [Row], lo: i32, hi: i32, x_left: f32, box_right: f32) {
    for row in rows.iter_mut() {
        if (lo..=hi).contains(&row.staff()) && row.code() == REST && row.par(5) <= -2.0 && x_left <= row.x() && row.x() <= box_right {
            row.set(9, -1.0);
        }
    }
}

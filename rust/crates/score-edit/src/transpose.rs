//! TR: transposition as WinScore does it.
//!
//! The engine first sorts the file. Then, staff by staff, it collects the
//! notes and rests of the area and the key signatures up to its right edge,
//! changes the clefs if asked, adds a key signature if asked, moves every
//! note by the scale steps between the old and the new key and respells it
//! from key tables, drops accidentals a note now inherits within its bar or
//! across a tie, renames guitar chords, moves the beams, and refits the slurs
//! to the moved notes. Key signatures left without accidentals are removed.
//!
//! With the stem option the notes go through the refit (score-input) before
//! the slurs are refitted. Last, it justifies every staff of the area (J,
//! score-layout). Not done here: the enharmonic change (±99 half steps).

use std::collections::BTreeSet;

use score_format::{total_order, Item};
use score_input::RefitMode;
use score_layout::{self as layout, Layout, LayoutErrorKind, Options, StaffRange};

use crate::codes::{BARLINE, BEAM, BOX, CLEF, KEY, NOTE, REST, SLUR};
use crate::group::Region;
use crate::params::Draft;

/// P1 of an item the engine has marked for deletion.
const DELETED: f32 = 13.0;
/// Cue notes carry 100 in P4.
const CUE: f32 = 100.0;
/// P7 of the grace notes that are transposed even when cue notes are not.
const GRACE_P7: f32 = 65.0;
/// The engine rewrites only items with 0 <= P3 <= this.
const RIGHT_END: f32 = 200.0;
/// The dialog's enharmonic change, not ported.
const ENHARMONIC: i32 = 99;
/// Intervals whose key the engine's table covers.
const MAX_HALF_STEPS: i32 = 30;

/// Scale steps notes move for an interval of n half steps.
const STEPS_BY_HALF_STEPS: [i32; 12] = [0, 1, 1, 2, 2, 3, 3, 4, 5, 5, 6, 6];
/// The key C major moves to, for -6..=6 half steps.
const KEY_FROM_C: [i32; 13] = [-6, 1, -4, 3, -2, 5, 0, -5, 2, -3, 4, -1, 6];
/// Letters (C = 0) a key signature alters, in the order sharps and flats are added.
const SHARP_ORDER: [i32; 7] = [3, 0, 4, 1, 5, 2, 6];
/// Letters (C = 0) a flat key signature alters, in the order flats are added.
const FLAT_ORDER: [i32; 7] = [6, 2, 5, 1, 4, 0, 3];
/// Alteration of an accidental digit (P5 mod 10); 3 is the natural.
const DIGIT_ALTERATION: [i32; 10] = [0, -1, 1, 3, -2, 2, 0, 0, 0, 0];
/// Accidental digit of the natural.
const NATURAL: i32 = 3;
/// Accidental digit for an alteration of -2..=2.
const ALTERATION_DIGIT: [i32; 5] = [4, 1, 0, 2, 5];
/// Scale steps from treble to a clef's middle C, by clef type.
const CLEF_OFFSET: [i32; 5] = [0, -12, -6, -8, -7];
/// P4 change when a clef changes, at old * 4 + new.
const CLEF_SHIFT: [i32; 20] = [0, 12, 6, 8, -12, 0, -6, -4, -6, 6, 0, 2, -8, 4, -2, 0, 0, 0, 0, 0];
/// Guitar chord names in P7 (tens the letter, units 1 flat, 2 sharp): semitone of
/// each letter and the name of each semitone.
const GUITAR_SEMITONE: [i32; 12] = [70, 1, 3, 5, 6, 8, 10, 12, -8, -5, -4, -3];
/// The guitar chord name of each semitone.
const GUITAR_NAME: [i32; 13] = [0, 10, 21, 20, 31, 30, 40, 42, 50, 61, 60, 71, 70];

/// The values of WinScore's Transpose Setup dialog.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Transposition {
    /// The interval in half steps, + up, - down.
    pub half_steps: i32,
    /// Change every clef of the staff to this type (0 treble, 1 bass, 2 alto,
    /// 3 tenor), notes kept at their pitch; the first clef stays, others go.
    pub clef: Option<i32>,
    /// Add the new key signature to staves that have none before their first note.
    pub add_key_signature: bool,
    /// Stems up below the middle line, down from it, beams refitted.
    pub normalize_stems: bool,
    /// Transpose cue-size notes too.
    pub cue_notes: bool,
}

impl Transposition {
    /// The dialog's values as a line `half=2 clef=1 key=1 stems=1 cue=1`:
    /// fields left out are 0, a clef of -1 is no clef change. `None` if a field
    /// has another name or no whole number as its value.
    pub fn parse(line: &str) -> Option<Self> {
        line.split_whitespace().try_fold(Transposition::default(), |how, field| {
            let (name, value) = field.split_once('=')?;
            let value: i32 = value.parse().ok()?;
            Some(match name.to_ascii_lowercase().as_str() {
                "half" => Transposition { half_steps: value, ..how },
                "clef" => Transposition { clef: (value >= 0).then_some(value), ..how },
                "key" => Transposition { add_key_signature: value != 0, ..how },
                "stems" => Transposition { normalize_stems: value != 0, ..how },
                "cue" => Transposition { cue_notes: value != 0, ..how },
                _ => return None,
            })
        })
    }

    /// TR typed with its parameters, `TR p2 … p10`: the interval, staff,
    /// left, right, upper staff, add key (≠ 0), clef (0 none), stems kept
    /// (≠ 0; 0 normalizes them), cue notes (≠ 0). `None` for an interval of 0.
    pub fn typed(numbers: &[f32]) -> Option<(Region, Self)> {
        let p = |n: usize| numbers.get(n - 2).copied().unwrap_or(0.0);
        let half_steps = p(2).round_ties_even() as i32;
        if half_steps == 0 {
            return None;
        }
        let region = Region::parse(&[p(3), p(4), p(5), p(6)])?;
        let how = Transposition {
            half_steps,
            clef: (p(8) != 0.0).then(|| p(8).round_ties_even() as i32),
            add_key_signature: p(7) != 0.0,
            normalize_stems: p(9) == 0.0,
            cue_notes: p(10) != 0.0,
        };
        Some((region, how))
    }
}

/// Why TR leaves the file as it is.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Unsupported {
    /// An interval of ±99, the dialog's enharmonic change.
    Enharmonic,
    /// An interval of this many half steps, beyond the ±30 the engine's key table
    /// covers.
    Interval(i32),
    /// The engine's sort would garble the file.
    Layout(LayoutErrorKind),
}

impl std::fmt::Display for Unsupported {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Unsupported::Enharmonic => write!(f, "the enharmonic change is not implemented"),
            Unsupported::Interval(h) => write!(f, "{h} half steps is beyond ±{MAX_HALF_STEPS}"),
            Unsupported::Layout(kind) => kind.fmt(f),
        }
    }
}

/// Engine state one TR leaves for the next.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Leftover {
    /// The clef type of the last clef change. With a clef change asked for,
    /// the engine writes it into each staff's first clef, also on staves whose
    /// notes all had the wanted clef already (0 before any change).
    pub last_clef: i32,
}

/// The file after a transposition, in its new order: `source[i]` is the
/// index in the input of `items[i]`, `None` for an added key signature.
#[derive(Debug, Clone, PartialEq)]
pub struct Arranged {
    /// All items of the file in the order the engine leaves them.
    pub items: Vec<Item>,
    /// Where each of `items` was in the input; `None` for an added key signature.
    pub source: Vec<Option<usize>>,
    /// What the next TR is given.
    pub leftover: Leftover,
}

/// Transposes the staves `region.bottom..=region.top`: notes with P3 from
/// `region.left` to `region.right` (and the key signatures up to there); the
/// codes of `region` do not count. `leftover` is what the TR before this one
/// left. An error when the interval is not supported or the file cannot be
/// sorted.
///
/// Each staff of the region that has items takes a pass over all items.
pub fn transpose(
    items: &[Item],
    region: &Region,
    how: &Transposition,
    mut leftover: Leftover,
) -> Result<Arranged, Unsupported> {
    match how.half_steps.saturating_abs() {
        ENHARMONIC => return Err(Unsupported::Enharmonic),
        distance if distance > MAX_HALF_STEPS => return Err(Unsupported::Interval(how.half_steps)),
        _ => {}
    }
    let mut rows = sorted(items)?;
    let area = Area { left: region.left, right: region.right };
    let range = region.bottom.round() as i32..=region.top.round() as i32;
    let staves: BTreeSet<i32> = rows.iter().map(Row::staff).filter(|staff| range.contains(staff)).collect();
    staves.iter().for_each(|&staff| transpose_staff(&mut rows, staff, area, how, &mut leftover));
    let rows = justify_staves(rows, &staves);
    let (items, source) = rows
        .into_iter()
        .filter(|row| row.draft.get(1) != DELETED)
        .map(|row| (row.draft.to_item(), row.source))
        .unzip();
    Ok(Arranged { items, source, leftover })
}

/// An item as it is worked on, with its index in the input (`None` for an added
/// key signature).
#[derive(Debug, Clone, PartialEq)]
struct Row {
    draft: Draft,
    source: Option<usize>,
}

impl Row {
    /// P2 without its fraction.
    fn staff(&self) -> i32 {
        self.draft.get(2) as i32
    }

    /// P1.
    fn code(&self) -> i32 {
        self.draft.code()
    }

    /// P3.
    fn x(&self) -> f32 {
        self.draft.get(3)
    }
}

/// The P3 of the left and right edges of the region.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Area {
    left: f32,
    right: f32,
}

/// The file as the engine's sort leaves it, which TR starts with.
fn sorted(items: &[Item]) -> Result<Vec<Row>, Unsupported> {
    let layout = layout::sort(items).map_err(|error| Unsupported::Layout(error.kind))?;
    Ok(rows_of(layout, Some))
}

/// The rows of a layout, each with the source `source_of` gives its input index.
fn rows_of(layout: Layout, source_of: impl Fn(usize) -> Option<usize>) -> Vec<Row> {
    layout.source.into_iter().zip(layout.items).map(|(i, item)| Row { draft: Draft::of(&item), source: source_of(i) }).collect()
}

/// J on each of `staves` over the whole width, as TR ends (once per staff). A
/// staff J gives up on stays as J leaves it.
fn justify_staves(rows: Vec<Row>, staves: &BTreeSet<i32>) -> Vec<Row> {
    staves.iter().fold(rows, |rows, &staff| {
        let items: Vec<Item> = rows.iter().map(|row| row.draft.to_item()).collect();
        let range = StaffRange { first: staff, last: staff };
        let layout = layout::justify(&items, range, &Options::default()).unwrap_or_else(|error| error.layout);
        rows_of(layout, |i| rows[i].source)
    })
}

/// `x` to the nearest whole number, halves to the even one.
fn round_even(x: f32) -> i32 {
    x.round_ties_even() as i32
}

/// Whether the engine rewrites an item at P3 = `x`.
fn writable(x: f32) -> bool {
    (0.0..=RIGHT_END).contains(&x)
}

/// Alteration (-1, 0, 1) the key signature `key` gives letter `letter` (1 = C … 7 = B).
fn key_alteration(key: i32, letter: i32) -> i32 {
    let count = key.unsigned_abs().min(7) as usize;
    let letter = letter - 1;
    match key.signum() {
        1 if SHARP_ORDER[..count].contains(&letter) => 1,
        -1 if FLAT_ORDER[..count].contains(&letter) => -1,
        _ => 0,
    }
}

/// The key C major moves to by `half_steps` (in -30..=30).
fn key_from_c(half_steps: i32) -> i32 {
    let index = match half_steps + 7 {
        i if i > 13 && half_steps - 5 > 13 => half_steps - 17,
        i if i > 13 => half_steps - 5,
        i if i < 1 && i + 12 < 1 => i + 24,
        i if i < 1 => i + 12,
        i => i,
    };
    KEY_FROM_C[(index - 1) as usize]
}

/// Scale steps for an interval when no key signature says otherwise.
fn interval_steps(half_steps: i32) -> i32 {
    let size = half_steps.abs();
    let steps = STEPS_BY_HALF_STEPS[(size % 12) as usize] + 7 * i32::from(size > 11) + 7 * i32::from(size > 23);
    if half_steps < 0 {
        -steps
    } else {
        steps
    }
}

/// The tonic's letter of a key as the engine counts it (C = 0, but C# major = 7).
fn tonic_letter(key: i32) -> i32 {
    let k = if key < 0 { key + 7 } else { key };
    let k = if k % 2 != 0 { k + 7 } else { k };
    k / 2
}

/// The key `half_steps` from `old`, and the scale steps notes move.
fn moved_key(old: i32, half_steps: i32) -> (i32, i32) {
    let h = half_steps;
    if h.abs() == 12 {
        return (old, 7 * h.signum());
    }
    let new = match (old - 5 * h) % 12 {
        k if k < -6 => k + 12,
        k if k > 6 => k - 12,
        k => k,
    };
    let new = if new.abs() == 6 { if old < 0 { -6 } else { 6 } } else { new };
    let d = tonic_letter(old) - tonic_letter(new);
    let steps = if h < 0 {
        let s = match d {
            d if d < 0 => -7 - d,
            d => -d,
        };
        let s = match s {
            s if h < -10 && s > -6 && -d - 7 > -6 => -d - 14,
            s if h < -10 && s > -6 => -d - 7,
            s => s,
        };
        if h < -21 { s - 7 } else { s }
    } else {
        let s = match d {
            d if d > 0 => 7 - d,
            d => -d,
        };
        let s = match s {
            s if h > 10 && s < 6 && 7 - d < 6 => 14 - d,
            s if h > 10 && s < 6 => 7 - d,
            s => s,
        };
        if h > 21 { s + 7 } else { s }
    };
    (new, steps)
}

/// One of the items the engine lists for a staff: `row` is its index among the
/// rows, `x` its P3.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Entry {
    row: usize,
    x: f32,
    /// The clef type in effect.
    clef: i32,
    kind: Kind,
}

/// What TR needs to know of a note, rest or key signature.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Kind {
    Rest,
    Key,
    Note {
        /// P4 rounded, without the hundreds of cue notes.
        level: i32,
        /// From the accidental digit; 0 none, ±1, ±2, 3 natural.
        accidental: i32,
        /// The first note after a barline (or of the staff), and its chord.
        bar_start: bool,
    },
}

impl Kind {
    /// The level of a note; `None` for rests and keys.
    fn note_level(self) -> Option<i32> {
        match self {
            Kind::Note { level, .. } => Some(level),
            _ => None,
        }
    }
}

/// What the engine gathers on one staff.
#[derive(Debug, Clone, PartialEq, Default)]
struct StaffItems {
    /// In row order; not empty once gathered.
    entries: Vec<Entry>,
    /// Slurs with P4 = P5 (ties), as rows.
    ties: Vec<usize>,
    /// Whether the staff has beams.
    beams: bool,
}

/// The notes, rests and keys of `staff` the engine transposes; `None` when it
/// leaves the staff alone (nothing there, or a note or rest without a duration).
fn staff_items(rows: &[Row], staff: i32, area: Area) -> Option<StaffItems> {
    let low = area.left - 0.001;
    let high = area.right + 0.001;
    let mut found = StaffItems::default();
    let mut clef = 0;
    let on_staff = rows.iter().enumerate().filter(|(_, row)| row.staff() == staff);
    for (i, row) in on_staff.take_while(|(_, row)| row.x() <= high) {
        let d = &row.draft;
        match row.code() {
            code if code < CLEF && row.x() >= low => {
                if d.len() < 7 || d.get(7) == 0.0 {
                    return None;
                }
                if d.get(7) < 0.0 {
                    continue;
                }
                let kind = if code == REST {
                    Kind::Rest
                } else {
                    let digit = if d.len() < 5 { 0 } else { round_even(d.get(5)) % 10 };
                    let accidental = usize::try_from(digit).map_or(0, |n| DIGIT_ALTERATION[n]);
                    let level = if d.len() > 3 { round_even(d.get(4)) % 100 } else { 0 };
                    Kind::Note { level, accidental, bar_start: false }
                };
                found.entries.push(Entry { row: i, x: row.x(), clef, kind });
            }
            SLUR if d.len() >= 7 && (d.len() < 8 || d.get(8) <= 0.0) && d.get(4) == d.get(5) => found.ties.push(i),
            CLEF => clef = if d.len() > 4 { round_even(d.get(5)) } else { 0 },
            KEY => found.entries.push(Entry { row: i, x: row.x(), clef, kind: Kind::Key }),
            BEAM if d.len() > 6 => found.beams = true,
            _ => {}
        }
    }
    if found.entries.is_empty() {
        return None;
    }
    mark_bar_starts(rows, staff, high, &mut found.entries);
    Some(found)
}

/// Marks the first note after each barline that reaches `staff` (and the
/// notes of its chord), and the staff's first note. `high` is the right edge
/// of the area; `entries` are those of the staff, at least one.
fn mark_bar_starts(rows: &[Row], staff: i32, high: f32, entries: &mut [Entry]) {
    let first_note = entries.iter().find(|e| e.kind != Kind::Key).map_or(0.0, |e| e.x);
    let mut bars: Vec<f32> = Vec::new();
    rows.iter()
        .take_while(|row| row.staff() <= staff)
        .filter(|row| row.code() == BARLINE && row.x() <= high && row.x() >= first_note)
        .filter(|row| {
            let span = if row.draft.len() > 3 { round_even(row.draft.get(4)) } else { 1 };
            staff - row.staff() < if span == 0 { 1 } else { span }
        })
        .for_each(|row| {
            if !bars.contains(&row.x()) {
                bars.push(row.x());
            }
        });
    if bars.is_empty() {
        return;
    }
    bars.sort_by(|a, b| total_order(*a, *b));
    let set_start = |entry: &mut Entry| {
        if let Kind::Note { bar_start, .. } = &mut entry.kind {
            *bar_start = true;
        }
    };
    set_start(&mut entries[0]);
    let mut bar = 0;
    let mut next_bar = bars[0];
    (0..entries.len()).for_each(|i| {
        if next_bar > entries[i].x || entries[i].kind == Kind::Rest {
            return;
        }
        if matches!(entries[i].kind, Kind::Note { bar_start: false, .. }) {
            let x = entries[i].x;
            entries[i..]
                .iter_mut()
                .take_while(|e| e.x == x && matches!(e.kind, Kind::Note { bar_start: false, .. }))
                .for_each(set_start);
        }
        while bar < bars.len() {
            bar += 1;
            next_bar = bars.get(bar).copied().unwrap_or(f32::INFINITY);
            if next_bar >= entries[i].x {
                break;
            }
        }
    });
}

/// The shape the engine records of a note for the slur refit.
#[derive(Debug, Clone, Copy, PartialEq)]
struct NoteShape {
    x: f32,
    level: i32,
    /// 0 none, 1 up, 2 down.
    stem: i32,
    /// The level of the stem's end (the head's level without a stem).
    stem_end: f32,
}

impl NoteShape {
    /// The shape of note `draft`.
    fn of(draft: &Draft) -> Self {
        let raw = draft.get(4).trunc() as i32;
        let cue = raw.abs() > 99;
        let level = if cue { raw % 100 } else { raw };
        let stem = (draft.get(5) / 10.0) as i32;
        let length = if draft.len() >= 8 { draft.get(8) % 100.0 + 7.0 } else { 7.0 };
        let length = match stem {
            0 => 0.0,
            2 => -length,
            _ => length,
        };
        let length = if cue { length * 0.6 } else { length };
        NoteShape { x: draft.get(3), level, stem, stem_end: level as f32 + length }
    }
}

/// The shapes of the notes among `entries`, in their order.
fn note_shapes(rows: &[Row], entries: &[Entry]) -> Vec<NoteShape> {
    entries
        .iter()
        .map(|e| &rows[e.row].draft)
        .filter(|d| d.code() == NOTE)
        .map(NoteShape::of)
        .collect()
}

/// A slur as the engine records it before the transposition: its row, the P3
/// of its ends and its curve (P7).
#[derive(Debug, Clone, Copy, PartialEq)]
struct Slur {
    row: usize,
    x: f32,
    right_x: f32,
    curve: f32,
}

/// The slurs of `staff` in the area that the refit treats: not those with
/// P8 = 2 or 4 or (with 8 parameters or more) 1.
fn refit_slurs(rows: &[Row], staff: i32, area: Area) -> Vec<Slur> {
    rows.iter()
        .enumerate()
        .filter(|(_, row)| row.staff() == staff && row.code() == SLUR)
        .filter(|(_, row)| (area.left..=area.right).contains(&row.x()))
        .filter(|&(i, row)| {
            let p8 = stored_word(rows, i, 8);
            !(p8 == 4.0 || p8 == 2.0 || (row.draft.len() > 7 && p8 == 1.0))
        })
        .map(|(i, row)| Slur { row: i, x: row.x(), right_x: row.draft.get(6), curve: row.draft.get(7) })
        .collect()
}

/// Parameter `n` of row `i` as the engine reads it from its item store, where
/// each item is its word count followed by its parameters: past the item's
/// own parameters it reads the next item's words.
fn stored_word(rows: &[Row], i: usize, n: usize) -> f32 {
    let len = rows[i].draft.len();
    if n <= len {
        return rows[i].draft.get(n);
    }
    match (rows.get(i + 1), n - len - 1) {
        (None, _) => 0.0,
        (Some(next), 0) => next.draft.len() as f32,
        (Some(next), k) => next.draft.get(k),
    }
}

/// Does all of TR but the last justifying to one staff; nothing where
/// [`staff_items`] finds nothing to do. An added key signature goes to the end
/// of `rows`.
fn transpose_staff(rows: &mut Vec<Row>, staff: i32, area: Area, how: &Transposition, leftover: &mut Leftover) {
    let Some(mut found) = staff_items(rows, staff, area) else { return };
    let before = note_shapes(rows, &found.entries);
    let slurs = refit_slurs(rows, staff, area);
    if let Some(clef) = how.clef {
        change_clef(rows, &mut found.entries, staff, clef, leftover);
    }
    let mut keys = KeyState::new(how.half_steps);
    if how.add_key_signature && how.half_steps % 12 != 0 && !has_leading_key(rows, staff) {
        let (key, steps) = moved_key(0, how.half_steps);
        let clef = found.entries[0].clef;
        add_key_signature(rows, staff, key, clef);
        keys = KeyState { steps, written: key, reference: key, ..keys };
    }
    let beam_steps = keys.steps;
    transpose_entries(rows, &found.entries, keys, how);
    drop_inherited_accidentals(rows, &found.entries, &found.ties, how);
    if how.half_steps % 12 != 0 {
        rename_guitar_chords(rows, staff, how.half_steps % 12);
    }
    if found.beams || !found.ties.is_empty() {
        move_beams(rows, staff, area, beam_steps);
    }
    if how.normalize_stems {
        refit_stems(rows, staff, area);
    }
    let after = note_shapes(rows, &found.entries);
    refit(rows, &slurs, &before, &after);
}

/// The stem option: the staff's notes in the area through the refit
/// (score-input), which the engine runs between moving
/// the beams and refitting the slurs. Where the refit gives up, the items
/// stay as it leaves them.
fn refit_stems(rows: &mut [Row], staff: i32, area: Area) {
    let items: Vec<Item> = rows.iter().map(|row| row.draft.to_item()).collect();
    let refitted = score_input::refit(&items, staff, (area.left, area.right), RefitMode::Normal).unwrap_or_else(|error| error.items);
    rows.iter_mut().zip(refitted).for_each(|(row, item)| row.draft = Draft::of(&item));
}

/// Changes the clef of every entry to `new`: notes keep their
/// pitch, beams near them move along, keys learn the clef in P6. The staff's
/// first clef item becomes the clef of the last change made (see
/// [`Leftover`]), its other clefs are deleted.
fn change_clef(rows: &mut [Row], entries: &mut [Entry], staff: i32, new: i32, leftover: &mut Leftover) {
    let mut start = 0;
    let mut beams_from_row = 0;
    while start < entries.len() {
        let old = entries[start].clef;
        if old == new {
            start += 1;
            continue;
        }
        leftover.last_clef = new;
        let shift = usize::try_from(old * 4 + new).ok().and_then(|i| CLEF_SHIFT.get(i)).copied().unwrap_or(0);
        let end = start + entries[start..].iter().take_while(|e| e.clef == old).count();
        entries[start..end].iter_mut().for_each(|entry| {
            if let Kind::Note { level, .. } = &mut entry.kind {
                *level += shift;
                let draft = &mut rows[entry.row].draft;
                let p4 = round_even(draft.get(4));
                let hundreds = match p4 {
                    p if p.abs() <= 99 => 0,
                    p if p < 0 => -100,
                    _ => 100,
                };
                draft.set(4, (*level + hundreds) as f32);
            }
            entry.clef = new;
        });
        let last_row = entries[end - 1].row;
        let low = rows[beams_from_row].x() - 4.0;
        let high = rows[last_row].x() + 4.0;
        rows.iter_mut()
            .filter(|row| row.staff() == staff && row.code() == BEAM && row.draft.len() > 4)
            .filter(|row| (low..=high).contains(&row.x()))
            .for_each(|row| shift_beam(&mut row.draft, shift as f32));
        rows.iter_mut().filter(|row| row.staff() == staff && row.code() == KEY).for_each(|row| row.draft.set(6, new as f32));
        beams_from_row = last_row + 1;
        start = end;
    }
    let written = leftover.last_clef;
    let mut clefs = rows.iter_mut().filter(|row| row.staff() == staff && row.code() == CLEF);
    if let Some(first) = clefs.next() {
        if first.draft.len() >= 5 || written != 0 {
            first.draft.set(5, written as f32);
        }
    }
    clefs.for_each(|row| row.draft.set(1, DELETED));
}

/// P4 and P5 of a beam moved by `steps`, keeping the hundreds of a cue beam.
fn shift_beam(draft: &mut Draft, steps: f32) {
    let p4 = draft.get(4);
    let moved = if p4.abs() >= CUE {
        let within = p4 % CUE + steps;
        within + if within < 0.0 { -CUE } else { CUE }
    } else {
        p4 + steps
    };
    draft.set(4, moved);
    draft.add(5, steps);
}

/// Whether a key signature comes before the staff's first note or rest.
fn has_leading_key(rows: &[Row], staff: i32) -> bool {
    rows.iter()
        .filter(|row| row.staff() == staff)
        .find(|row| row.code() < CLEF || row.code() == KEY)
        .is_some_and(|row| row.code() == KEY)
}

/// Appends a key signature: halfway between the staff's first clef
/// and the item after it, else just right of the staff's leftmost item.
fn add_key_signature(rows: &mut Vec<Row>, staff: i32, key: i32, clef: i32) {
    let scanned = &rows[..rows.len().saturating_sub(1)];
    let clef_at = scanned.iter().position(|row| row.staff() == staff && row.code() == CLEF);
    let x = match clef_at {
        Some(i) => {
            let clef_x = rows[i].x();
            match rows.get(i + 1) {
                Some(next) if next.draft.len() >= 3 => ((f64::from(next.x()) - f64::from(clef_x)) / 2.0 + f64::from(clef_x)) as f32,
                _ => clef_x,
            }
        }
        None => scanned.iter().filter(|row| row.staff() == staff).map(Row::x).fold(999.0, f32::min) + 1.0,
    };
    let draft = Draft::new(&[KEY as f32, staff as f32, x, 0.0, key as f32, clef as f32]);
    rows.push(Row { draft, source: None });
}

/// The key context the engine carries along a staff.
#[derive(Debug, Clone, Copy, PartialEq)]
struct KeyState {
    half_steps: i32,
    /// Scale steps notes move.
    steps: i32,
    /// The key signature in effect before the transposition.
    old: i32,
    /// The transposed key signature in effect; 0 also when there is none.
    written: i32,
    /// The key whose accidentals notes take, C major transposed while there
    /// is no key signature.
    reference: i32,
}

impl KeyState {
    /// The context before the first key signature.
    fn new(half_steps: i32) -> Self {
        KeyState {
            half_steps,
            steps: interval_steps(half_steps),
            old: 0,
            written: 0,
            reference: key_from_c(half_steps),
        }
    }
}

/// Moves and respells the notes of `entries`, and transposes the key signatures
/// between them, from left to right; `keys` is the context at the start.
fn transpose_entries(rows: &mut [Row], entries: &[Entry], mut keys: KeyState, how: &Transposition) {
    entries.iter().enumerate().for_each(|(position, entry)| match entry.kind {
        Kind::Key => keys = transpose_key(&mut rows[entry.row].draft, entry, position, keys),
        Kind::Rest => {}
        Kind::Note { level, accidental, .. } => {
            let draft = &mut rows[entry.row].draft;
            if is_transposed(draft, how) {
                transpose_note(draft, entry.clef, level, accidental, keys);
            }
        }
    });
}

/// Whether a note moves: cue notes only when asked, grace notes always.
fn is_transposed(note: &Draft, how: &Transposition) -> bool {
    note.get(4).abs() < CUE || how.cue_notes || note.get(7) == GRACE_P7
}

/// Transposes key signature `draft`, the `position`th entry of its staff, and
/// returns the key context after it. One left without accidentals is deleted,
/// or after a key with accidentals becomes their cancellation (±100 + that
/// key).
fn transpose_key(draft: &mut Draft, entry: &Entry, position: usize, keys: KeyState) -> KeyState {
    let old = round_even(draft.get(5));
    let old = if old.abs() > 99 { 0 } else { old };
    let (new, steps) = moved_key(old, keys.half_steps);
    let in_reach = writable(entry.x);
    let value = match new {
        0 if position != 0 && keys.written != 0 => Some(keys.written + if keys.written < 0 { -100 } else { 100 }),
        0 => None,
        k => Some(k),
    };
    match value {
        None if in_reach => draft.set(1, DELETED),
        None => {}
        Some(value) => {
            if draft.len() > 4 && in_reach {
                draft.set(5, value as f32);
            }
            if (draft.len() >= 6 || entry.clef != 0) && in_reach {
                draft.set(6, entry.clef as f32);
            }
        }
    }
    KeyState { steps, old, written: new, reference: new, ..keys }
}

/// Moves note `draft` by the steps of `keys` and gives it the accidental it
/// needs there: `level` is its P4 without hundreds, `accidental` as in
/// [`Kind::Note`], `clef` the clef type in effect. A note the engine cannot
/// rewrite stays.
fn transpose_note(draft: &mut Draft, clef: i32, level: i32, accidental: i32, keys: KeyState) {
    let offset = usize::try_from(clef).ok().and_then(|c| CLEF_OFFSET.get(c)).copied().unwrap_or(0);
    let letter = (offset + level + 6).rem_euclid(7) + 1;
    let new_letter = (keys.steps + 6 + letter).rem_euclid(7) + 1;
    let new_alteration = key_alteration(keys.reference, new_letter);
    let mut level = level;
    let digit = match accidental {
        0 if keys.written == 0 => Some(alteration_digit(new_alteration)),
        0 => None,
        a => {
            let a = if a == NATURAL { 0 } else { a };
            match a - key_alteration(keys.old, letter) + new_alteration {
                0 => Some(NATURAL),
                d if d < -2 => {
                    level += 1;
                    Some(alteration_digit(-2))
                }
                d if d > 2 => {
                    level -= 1;
                    Some(alteration_digit(2))
                }
                d => Some(alteration_digit(d)),
            }
        }
    };
    if !writable(draft.get(3)) {
        return;
    }
    if let Some(digit) = digit {
        let p5 = draft.get(5);
        draft.set(5, (round_even(p5) / 10 * 10 + digit) as f32 + p5 % 1.0);
    }
    let moved = keys.steps + level;
    let moved = match draft.get(4).abs() >= CUE {
        true if moved < 0 => moved - 100,
        true => moved + 100,
        false => moved,
    };
    draft.set(4, moved as f32);
}

/// The accidental digit for an alteration of -2 to 2.
fn alteration_digit(alteration: i32) -> i32 {
    ALTERATION_DIGIT[(alteration + 2) as usize]
}

/// The accidental digit of P5 removed.
fn drop_accidental(draft: &mut Draft) {
    if writable(draft.get(3)) {
        draft.set(5, (round_even(draft.get(5)) / 10 * 10) as f32);
    }
}

/// The P3 ranges around the ends of a tie, 3 to either side, in which the
/// engine looks for its notes.
#[derive(Debug, Clone, Copy, PartialEq)]
struct TieWindow {
    start: (f32, f32),
    end: (f32, f32),
}

/// The second pass of the respelling: a note that had no accidental loses the one
/// the transposition gave it when an earlier note of the same bar, level and
/// clef sets it, or when it ends a tie from a note of its level.
fn drop_inherited_accidentals(rows: &mut [Row], entries: &[Entry], ties: &[usize], how: &Transposition) {
    let windows: Vec<TieWindow> = ties
        .iter()
        .map(|&t| {
            let d = &rows[t].draft;
            TieWindow { start: (d.get(3) - 3.0, d.get(3) + 3.0), end: (d.get(6) - 3.0, d.get(6) + 3.0) }
        })
        .collect();
    let first_x = entries
        .iter()
        .find(|e| matches!(e.kind, Kind::Note { .. }) && is_transposed(&rows[e.row].draft, how))
        .map(|e| e.x);
    let mut tie = 0;
    (0..entries.len()).for_each(|i| {
        let Kind::Note { level, accidental, bar_start } = entries[i].kind else { return };
        let x = entries[i].x;
        if accidental == 0 && tie < windows.len() {
            let ends_tie = if first_x.is_some_and(|first| x <= first) {
                tie_ending_at(&windows, &mut tie, x, |_| true)
            } else if bar_start {
                tie_ending_at(&windows, &mut tie, x, |w| x <= w.end.1 && tied_from(entries, i, level))
            } else {
                false
            };
            if ends_tie {
                drop_accidental(&mut rows[entries[i].row].draft);
                tie += 1;
                return;
            }
        }
        let clef = entries[i].clef;
        let same_bar = entries[i + 1..]
            .iter()
            .take_while(|e| e.clef == clef)
            .filter(|e| e.kind != Kind::Rest)
            .take_while(|e| !matches!(e.kind, Kind::Note { bar_start: true, .. }) || e.x == x)
            .filter(|e| e.kind.note_level() == Some(level));
        let inheriting: Vec<usize> = same_bar
            .take_while(|e| matches!(e.kind, Kind::Note { accidental: 0, .. }))
            .map(|e| e.row)
            .collect();
        inheriting.into_iter().for_each(|row| drop_accidental(&mut rows[row].draft));
    });
}

/// Walks the tie cursor past ties that start before `x` and reports whether
/// one of them ends at `x` (its end window reaches `x` and `confirm` agrees).
fn tie_ending_at(windows: &[TieWindow], tie: &mut usize, x: f32, confirm: impl Fn(&TieWindow) -> bool) -> bool {
    while let Some(window) = windows.get(*tie) {
        if x <= window.start.1 {
            return false;
        }
        if window.end.0 <= x && confirm(window) {
            return true;
        }
        *tie += 1;
    }
    false
}

/// Whether the chord before entry `i` (same clef, notes only) has a note of `level`.
fn tied_from(entries: &[Entry], i: usize, level: i32) -> bool {
    let x = entries[i].x;
    let earlier = entries[..i].iter().rev();
    let mut before = earlier.skip_while(|e| e.x == x && is_note_with_clef(e, entries[i].clef)).peekable();
    let Some(chord_x) = before.peek().filter(|e| is_note_with_clef(e, entries[i].clef)).map(|e| e.x) else {
        return false;
    };
    before.take_while(|e| e.x == chord_x).any(|e| e.kind.note_level() == Some(level))
}

/// Whether `entry` is a note under clef type `clef`.
fn is_note_with_clef(entry: &Entry, clef: i32) -> bool {
    matches!(entry.kind, Kind::Note { .. }) && entry.clef == clef
}

/// Guitar chord grids (code 12, P5 < 0) get the chord name in P7 transposed.
fn rename_guitar_chords(rows: &mut [Row], staff: i32, half_steps: i32) {
    rows.iter_mut()
        .filter(|row| row.staff() == staff && row.code() == BOX && row.draft.len() > 6)
        .filter(|row| row.draft.get(5) < 0.0 && row.draft.get(7) != 0.0)
        .for_each(|row| {
            let name = round_even(row.draft.get(7));
            let Some(&semitone) = usize::try_from(name / 10).ok().and_then(|i| GUITAR_SEMITONE.get(i)) else { return };
            let accidental = match name % 10 {
                2 => -1,
                a => a,
            };
            let moved = (semitone - accidental + half_steps) % 12;
            let moved = if moved < 1 { moved + 12 } else { moved };
            row.draft.set(7, GUITAR_NAME[moved as usize] as f32);
        });
}

/// Beams of the staff overlapping the area move by the interval's steps.
fn move_beams(rows: &mut [Row], staff: i32, area: Area, steps: i32) {
    let low = round_even(area.left - 0.5);
    let high = round_even(area.right + 0.5);
    rows.iter_mut()
        .filter(|row| row.staff() == staff && row.code() == BEAM && row.draft.len() > 5)
        .filter(|row| round_even(row.x()) <= high && round_even(row.draft.get(6)) >= low)
        .for_each(|row| shift_beam(&mut row.draft, steps as f32));
}

/// The index of the note nearest to P3 = `x` (the first of equals); 0 when all
/// are 999 or more away.
fn nearest(notes: &[NoteShape], x: f32) -> usize {
    notes
        .iter()
        .enumerate()
        .fold((0, 999.0_f32), |(best, distance), (i, note)| {
            let d = (note.x - x).abs();
            if d < distance { (i, d) } else { (best, distance) }
        })
        .0
}

/// Slurs refitted to the transposed notes nearest their ends. `before` and
/// `after` are the staff's notes in the same order; if their number has
/// changed, or there are none, the slurs stay.
fn refit(rows: &mut [Row], slurs: &[Slur], before: &[NoteShape], after: &[NoteShape]) {
    if before.is_empty() || before.len() != after.len() {
        return;
    }
    slurs.iter().enumerate().for_each(|(k, slur)| {
        let start = nearest(after, slur.x);
        let end = nearest(after, slur.right_x);
        let twin = |other: Option<&Slur>| other.is_some_and(|o| o.x == slur.x && o.right_x == slur.right_x);
        let doubled = twin(slurs.get(k + 1)) || twin(k.checked_sub(1).and_then(|p| slurs.get(p)));
        let draft = &mut rows[slur.row].draft;
        let flat_tie = draft.len() >= 8 && draft.get(4) == draft.get(5) && matches!(draft.get(8), -2.0 | -3.0);
        let chord_tie = doubled && draft.get(4) == draft.get(5);
        let curve = if chord_tie {
            let shift = (lowest_in_chord(after, start) - lowest_in_chord(before, start)) as f32;
            draft.add(4, shift);
            draft.add(5, shift);
            slur.curve
        } else {
            refit_ends(draft, slur.curve, flat_tie, (before[start], before[end]), (after[start], after[end]))
        };
        if curve != slur.curve {
            draft.set(7, curve);
        }
        let up = if curve < 0.0 { -1.0 } else { 1.0 };
        let up = if chord_tie && flat_tie { -up } else { up };
        [4, 5].into_iter().for_each(|n| {
            let level = draft.get(n).round() as i32;
            if level % 2 != 0 && (3..=11).contains(&level) {
                draft.add(n, up);
            }
        });
    });
}

/// Slots of the engine's note table.
const NOTE_SLOTS: usize = 200;

/// The lowest level of the chord at note `start`, scanning on while notes lie
/// no further right. The scan runs through the table's unused slots, which
/// hold x = 0 and level 0, unless a note further right stops it.
fn lowest_in_chord(notes: &[NoteShape], start: usize) -> i32 {
    let x = notes[start].x;
    let chord = notes[start..].iter().take_while(|n| n.x <= x);
    let reaches_free_slots = start + chord.clone().count() == notes.len() && notes.len() < NOTE_SLOTS;
    let lowest = chord.map(|n| n.level).min().unwrap_or(0);
    if reaches_free_slots && x >= 0.0 { lowest.min(0) } else { lowest }
}

/// The slur's ends placed by the stem directions of its notes; returns its
/// curve, turned up when the slur goes over stems down and down when stems
/// that were down now point up.
fn refit_ends(
    draft: &mut Draft,
    curve: f32,
    flat_tie: bool,
    (start_before, end_before): (NoteShape, NoteShape),
    (start, end): (NoteShape, NoteShape),
) -> f32 {
    let gap = if flat_tie { 0.0 } else { 2.0 };
    let turned_up = |curve: f32| if curve < 0.0 { -curve } else { curve };
    let was_down = start_before.stem == 2 || end_before.stem == 2;
    let (ends, curve) = match (start.stem, end.stem) {
        (2, 2) => (Some((start.level as f32 + gap, end.level as f32 + gap)), turned_up(curve)),
        (2, 1) => (Some((start.level as f32 + 2.0, end.stem_end + 1.0)), turned_up(curve)),
        (1, 2) => (Some((start.stem_end + 1.0, end.level as f32 + 2.0)), turned_up(curve)),
        (1, 1) if curve > 0.0 && was_down => (Some((start.level as f32 - gap, end.level as f32 - gap)), -curve),
        (s, e) if (s == 1 && e == 1 && curve < 0.0 && was_down) || (start_before.stem == end_before.stem && s == e) => {
            let shift = (start.level - start_before.level) as f32;
            let ends = if flat_tie {
                (start.level as f32, start.level as f32)
            } else {
                (draft.get(4) + shift, draft.get(5) + shift)
            };
            (Some(ends), curve)
        }
        _ => (None, curve),
    };
    if let Some((p4, p5)) = ends {
        draft.set(4, p4);
        draft.set(5, p5);
    }
    curve
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_move_by_half_steps() {
        let cases = [
            ((0, 1), (-5, 1)),
            ((0, 6), (6, 3)),
            ((1, 6), (-5, 4)),
            ((-1, 6), (5, 3)),
            ((7, -1), (0, -7)),
            ((7, 7), (-4, 5)),
            ((3, 12), (3, 7)),
            ((0, 14), (2, 8)),
            ((0, -21), (-3, -12)),
            ((-6, 6), (0, 3)),
        ];
        cases.iter().for_each(|&((old, h), want)| assert_eq!(moved_key(old, h), want, "{old} by {h}"));
    }

    #[test]
    fn c_major_and_interval_tables() {
        assert_eq!((key_from_c(1), key_from_c(-6), key_from_c(6), key_from_c(-7), key_from_c(19)), (-5, -6, 6, -1, 1));
        assert_eq!((interval_steps(6), interval_steps(-13), interval_steps(25)), (3, -8, 15));
    }

    #[test]
    fn key_signatures_alter_letters() {
        assert_eq!((key_alteration(1, 4), key_alteration(2, 1), key_alteration(-1, 7), key_alteration(-1, 3)), (1, 1, -1, 0));
    }

    #[test]
    fn dialog_values_as_a_line() {
        let how = Transposition::parse("half=-3 clef=-1 KEY=1").unwrap();
        assert_eq!(how, Transposition { half_steps: -3, add_key_signature: true, ..Transposition::default() });
        assert_eq!(Transposition::parse(""), Some(Transposition::default()));
        assert!(["half", "half=2.5", "up=1"].iter().all(|line| Transposition::parse(line).is_none()));
    }

    #[test]
    fn values_typed_after_tr() {
        let (region, how) = Transposition::typed(&[2.0, 1.0, 10.0, 90.0, 3.0, 1.0, 2.0, 0.0, 1.0]).unwrap();
        assert_eq!((region.bottom, region.left, region.right, region.top), (1.0, 10.0, 90.0, 3.0));
        assert_eq!(how, Transposition { half_steps: 2, clef: Some(2), add_key_signature: true, normalize_stems: true, cue_notes: true });
        assert!(Transposition::typed(&[0.0, 1.0]).is_none() && Transposition::typed(&[]).is_none());
    }

    #[test]
    fn keys_and_steps_of_an_interval() {
        assert_eq!([2, 7, 5, -2, 12, -30].map(key_from_c), [2, 1, -1, -2, 0, -6]);
        assert_eq!([4, 12, -7, 24, -1].map(interval_steps), [2, 7, -4, 14, -1]);
        assert_eq!((moved_key(0, 2), moved_key(1, 5), moved_key(-3, 12), moved_key(0, -2)), ((2, 1), (0, 3), (-3, 7), (-2, -1)));
        let letters = |key: i32| (1..=7).map(|letter| key_alteration(key, letter)).collect::<Vec<_>>();
        assert_eq!(letters(2), [1, 0, 0, 1, 0, 0, 0]);
        assert_eq!(letters(-1), [0, 0, 0, 0, 0, 0, -1]);
    }

    #[test]
    fn cue_beams_keep_their_hundreds() {
        let shifted = |p4: f32, steps: f32| {
            let mut beam = Draft::new(&[6.0, 1.0, 100.0, p4, 8.0, 120.0, 11.0]);
            shift_beam(&mut beam, steps);
            (beam.get(4), beam.get(5))
        };
        assert_eq!((shifted(8.0, 2.0), shifted(108.0, 2.0), shifted(108.0, -10.0)), ((10.0, 10.0), (110.0, 10.0), (-102.0, -2.0)));
    }

    #[test]
    fn chords_are_measured_with_the_free_slots_after_them() {
        let shape = |x: f32, level: i32| NoteShape { x, level, stem: 1, stem_end: 0.0 };
        let notes = [shape(10.0, 5), shape(10.0, 3), shape(20.0, 1)];
        assert_eq!((nearest(&notes, 15.0), nearest(&notes, 16.0)), (0, 2));
        assert_eq!((lowest_in_chord(&notes, 0), lowest_in_chord(&notes, 2)), (3, 0));
    }

    #[test]
    fn unsupported_intervals_change_nothing() {
        let region = Region::parse(&[1.0]).unwrap();
        let refused = |half_steps: i32| transpose(&[], &region, &Transposition { half_steps, ..Transposition::default() }, Leftover::default()).err();
        assert_eq!((refused(99), refused(-31), refused(30)), (Some(Unsupported::Enharmonic), Some(Unsupported::Interval(-31)), None));
    }
}

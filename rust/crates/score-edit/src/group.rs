//! Group edits (WinScore help, "Group Edit"): commands that act on every
//! item of an area of the page. The area is typed as `staff left right
//! [top] [codes…]` (or drawn as a box in WinScore); the command then asks
//! for what it needs, one line at a time.

use std::cmp::Ordering;
use std::collections::HashSet;

use score_format::{total_order, MusFile};
use score_render::page::{page_offset, P3_UNIT};

use crate::codes::has_right_end;
use crate::num::nearest;
use crate::params::Draft;

/// P3 of the right edge when none is typed.
const FULL_WIDTH: f32 = 200.0;
/// A drawn box narrower than this (engine units) takes the whole width.
pub const NARROW_BOX: f64 = 200.0;
/// A box narrower than this in P3 spaces also takes the whole width.
const MIN_WIDTH: f32 = 2.0;
/// Boxes reaching this far right of P3 = 0 (engine units) look for recto
/// staves (201–256).
const RECTO_SEARCH: f64 = 32000.0;
/// The recto page lies this many P3 spaces to the right; a box beyond 220 is on it.
const RECTO_P3: f32 = 227.0;
const RECTO_P3_FROM: f32 = 220.0;
const VERSO_STAFF: i32 = 1;
const LAST_VERSO: i32 = 200;
const FIRST_RECTO: i32 = 201;
const LAST_STAFF: i32 = 256;

/// An area of the page, its edges included, and optionally only some codes in
/// it.
#[derive(Debug, Clone, PartialEq)]
pub struct Region {
    /// The lowest staff (P2).
    pub bottom: f32,
    /// The highest staff (P2).
    pub top: f32,
    /// P3 of the left edge.
    pub left: f32,
    /// P3 of the right edge.
    pub right: f32,
    /// The codes (P1) taken; none for every code.
    pub codes: Vec<i32>,
}

impl Region {
    /// `staff left right top code code …` as typed: a right edge of 0 means
    /// 200, a top staff of 0 the bottom staff, no codes every code. `None` without
    /// numbers.
    pub fn parse(numbers: &[f32]) -> Option<Self> {
        let bottom = *numbers.first()?;
        let get = |i: usize| numbers.get(i).copied().unwrap_or(0.0);
        let right = if get(2) == 0.0 { FULL_WIDTH } else { get(2) };
        let top = if get(3) == 0.0 { bottom } else { get(3) };
        let codes = numbers.iter().skip(4).map(|&c| c as i32).collect();
        Some(Self { bottom, top, left: get(1), right, codes })
    }

    /// The area a box drawn with the mouse selects; `corner` and `other` are
    /// opposite corners (engine units from the paper's bottom-left corner, y up).
    /// The bottom and top staves are those whose middle lines
    /// lie nearest the box's lower and upper edges, among the staff numbers
    /// any item uses; a box narrower than 200 units (a click, or a line drawn
    /// up through staves) takes the whole width.
    pub fn from_page_box(file: &MusFile, corner: (f64, f64), other: (f64, f64)) -> Self {
        let doc = score_render::Document::new(file);
        let used: HashSet<i32> = file.items.iter().map(|item| item.staff()).collect();
        let origin = page_offset(VERSO_STAFF);
        let (x0, x1) = (corner.0.min(other.0) - f64::from(origin.x), corner.0.max(other.0) - f64::from(origin.x));
        let recto = x0 > RECTO_SEARCH || x1 > RECTO_SEARCH;
        let staff_at = |page_y: f64| {
            let y = page_y - f64::from(origin.y);
            let range = if recto { FIRST_RECTO..=LAST_STAFF } else { 1..=LAST_VERSO };
            let nearest_of = |range: std::ops::RangeInclusive<i32>| {
                nearest(range.filter(|n| used.contains(n)).map(|n| (n, (y - f64::from(doc.staves.get(n).mid)).abs())))
            };
            nearest_of(range).or_else(|| nearest_of(1..=LAST_STAFF)).unwrap_or(0) as f32
        };
        let bottom = staff_at(corner.1.min(other.1));
        let top = staff_at(corner.1.max(other.1));
        let (mut left, mut right) = if x1 - x0 < NARROW_BOX {
            (0.0, FULL_WIDTH)
        } else {
            ((x0 / P3_UNIT) as f32, (x1 / P3_UNIT) as f32)
        };
        if left > FULL_WIDTH && right > RECTO_P3_FROM {
            left -= RECTO_P3;
            right -= RECTO_P3;
        }
        if right - left < MIN_WIDTH {
            (left, right) = (0.0, FULL_WIDTH);
        }
        Self { bottom, top, left, right, codes: Vec::new() }
    }

    /// Whether P3 = `x` lies between the left and right edges.
    pub fn contains_x(&self, x: f32) -> bool {
        (self.left..=self.right).contains(&x)
    }

    /// Whether the item lies in the area: its staff, its P3 and its code.
    pub fn contains(&self, draft: &Draft) -> bool {
        (self.bottom..=self.top).contains(&draft.get(2))
            && self.contains_x(draft.get(3))
            && (self.codes.is_empty() || self.codes.contains(&draft.code()))
    }
}

/// Where a group move or copy puts the area: typed as `staff`, `staff steps`
/// or `staff left right` (the area scaled to the new width).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Destination {
    /// The staff the area's lowest one goes to.
    pub bottom: f32,
    /// Where the area goes on its staves.
    pub placement: Placement,
}

/// What a group move or copy does to the horizontal positions of the area.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Placement {
    /// That many P3 spaces to the right.
    Shift(f32),
    /// The area's left and right edges at these P3, everything between in
    /// proportion.
    Span { left: f32, right: f32 },
}

impl Destination {
    /// `staff`, `staff steps` or `staff left right` as typed; `None` without
    /// numbers.
    pub fn parse(numbers: &[f32]) -> Option<Self> {
        let bottom = *numbers.first()?;
        let placement = match numbers[1..] {
            [] => Placement::Shift(0.0),
            [steps] => Placement::Shift(steps),
            [left, right, ..] => Placement::Span { left, right },
        };
        Some(Self { bottom, placement })
    }

    /// `draft` moved from `region` to here: its staff by the difference of
    /// the bottom staves, and each horizontal position inside the area
    /// (P3, a right end in P6) shifted or scaled.
    pub fn moved(&self, region: &Region, draft: &Draft) -> Draft {
        let mut moved = draft.clone();
        moved.add(2, self.bottom - region.bottom);
        let x_params: &[usize] = if has_right_end(draft.code()) && draft.get(6) != 0.0 { &[3, 6] } else { &[3] };
        x_params.iter().filter(|&&n| region.contains_x(draft.get(n))).for_each(|&n| {
            moved.set(n, self.x(region, draft.get(n)));
        });
        moved
    }

    /// The P3 `x` of `region`, moved to here; from a region without any width, to the left edge.
    fn x(&self, region: &Region, x: f32) -> f32 {
        match self.placement {
            Placement::Shift(steps) => x + steps,
            Placement::Span { left, .. } if region.right == region.left => left,
            Placement::Span { left, right } => {
                let scale = (f64::from(right) - f64::from(left)) / (f64::from(region.right) - f64::from(region.left));
                (f64::from(left) + (f64::from(x) - f64::from(region.left)) * scale) as f32
            }
        }
    }
}

/// Codes MUD leaves where they are: clefs, staves, barlines, keys, meters.
pub const FIXED_BY_MUD: [i32; 5] = [3, 8, 14, 17, 18];

/// What TR asks after its area, standing in for the Transpose Setup dialog.
pub const TRANSPOSITION_PROMPT: &str =
    "Transpose: half=n [clef=0 treble, 1 bass, 2 alto, 3 tenor] [key=1 add key signature] [stems=1] [cue=1]";

/// What a group command still needs to hear.
#[derive(Debug, Clone, PartialEq)]
pub enum Pending {
    /// The area, for the command.
    Area(GroupCommand),
    /// Where to move or copy the area.
    Destination { region: Region, copy: bool },
    /// Which code a group alter changes.
    AlterCode(Region),
    /// The parameter changes of a group alter.
    AlterPairs { region: Region, code: i32 },
    /// How many steps MUD moves.
    Steps(Region),
    /// The staves CPX copies to.
    Staves(Region),
    /// The values of WinScore's Transpose Setup dialog, for TR.
    Transposition(Region),
    /// The system a layout command works on.
    System(score_layout::Command),
}

/// The layout commands of score-layout, which work on a system of staves.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LayoutCommand {
    /// LI, J or LJ on the system the next answer names.
    System(score_layout::Command),
    /// LJA: LJ on every staff with notes, without asking.
    All,
}

impl LayoutCommand {
    /// The layout command of an upper-case word, or `None` if it is not one.
    pub fn word(word: &str) -> Option<Self> {
        use score_layout::Command;
        match word {
            "LI" => Some(Self::System(Command::LineUp)),
            "J" => Some(Self::System(Command::Justify)),
            "LJ" => Some(Self::System(Command::LineUpAndJustify)),
            "LJA" => Some(Self::All),
            _ => None,
        }
    }

    /// The word typed for a system command.
    pub fn system_word(command: score_layout::Command) -> &'static str {
        use score_layout::Command;
        match command {
            Command::LineUp => "LI",
            Command::Justify => "J",
            Command::LineUpAndJustify => "LJ",
        }
    }
}

/// The commands on every item of an area.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GroupCommand {
    /// D, DE, DG: removes the items, for UND to bring back.
    Delete,
    /// M: moves them to another place.
    Move,
    /// C, CO: puts copies of them in another place.
    Copy,
    /// A: changes parameters of those of one code.
    Alter,
    /// MUD, MU: moves them up or down by scale steps.
    MoveUpDown,
    /// CPX: puts copies of them on other staves.
    CopyToStaves,
    /// TR: transposes them.
    Transpose,
    /// FLI, FLN, FLU, FLD: the staves' stems, beams and slurs refitted.
    Refit(score_input::RefitMode),
}

impl GroupCommand {
    /// The group command of an upper-case word, or `None` if it is not one.
    pub fn word(word: &str) -> Option<Self> {
        let command = match word {
            "D" | "DE" | "DG" => Self::Delete,
            "M" => Self::Move,
            "C" | "CO" => Self::Copy,
            "A" => Self::Alter,
            "MUD" | "MU" => Self::MoveUpDown,
            "CPX" => Self::CopyToStaves,
            "TR" => Self::Transpose,
            "FLI" => Self::Refit(score_input::RefitMode::Invert),
            "FLN" => Self::Refit(score_input::RefitMode::Normal),
            "FLU" => Self::Refit(score_input::RefitMode::Up),
            "FLD" => Self::Refit(score_input::RefitMode::Down),
            _ => return None,
        };
        Some(command)
    }
}

impl Pending {
    /// The question the editor is waiting to have answered.
    pub fn prompt(&self) -> &'static str {
        match self {
            Pending::Area(_) => "Enter staff, left position, right position, [upper staff], [codes]",
            Pending::Destination { .. } => "Enter destination staff, [steps] or [left position, right position]",
            Pending::AlterCode(_) => "Enter the code number of the items to change",
            Pending::AlterPairs { .. } => "Type P#, change, P#, change, ...",
            Pending::Steps(_) => "Enter the number of steps to move, plus or minus",
            Pending::Staves(_) => "Enter the staff numbers to copy to",
            Pending::Transposition(_) => TRANSPOSITION_PROMPT,
            Pending::System(_) => "Enter Lowest Staff# of system and how many staves in system - or Draw Box.",
        }
    }
}

/// How OS, OH and OT sort the items of the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Order {
    /// OS: staff by staff from staff 1, left to right on each.
    Staff,
    /// OH: left to right whatever the staff.
    Horizontal,
    /// OT: text items first, from the highest staff down, then as OS.
    Text,
}

impl Order {
    /// The order of an upper-case word, or `None` if it is not one.
    pub fn word(word: &str) -> Option<Self> {
        match word {
            "OS" => Some(Self::Staff),
            "OH" => Some(Self::Horizontal),
            "OT" => Some(Self::Text),
            _ => None,
        }
    }

    /// Compares two items for this order; items at the same place sort by P4.
    pub fn compare(self, a: &Draft, b: &Draft) -> Ordering {
        let key = |d: &Draft| match self {
            Order::Staff => [0.0, d.get(2), d.get(3), d.get(4)],
            Order::Horizontal => [0.0, d.get(3), d.get(2), d.get(4)],
            Order::Text if d.code() == crate::params::TEXT_CODE => [0.0, -d.get(2), d.get(3), d.get(4)],
            Order::Text => [1.0, d.get(2), d.get(3), d.get(4)],
        };
        key(a).into_iter().zip(key(b)).map(|(a, b)| total_order(a, b)).fold(Ordering::Equal, Ordering::then)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn regions_as_typed() {
        let r = Region::parse(&[1.0, 0.0, 0.0, 0.0]).unwrap();
        assert_eq!((r.bottom, r.top, r.left, r.right), (1.0, 1.0, 0.0, 200.0));
        let r = Region::parse(&[1.0, 90.0, 120.0, 2.0, 1.0, 2.0]).unwrap();
        assert_eq!((r.top, r.codes.clone()), (2.0, vec![1, 2]));
        assert!(r.contains(&Draft::new(&[1.0, 2.0, 120.0])));
        assert!(!r.contains(&Draft::new(&[9.0, 2.0, 100.0])));
    }

    #[test]
    fn destinations_shift_or_scale() {
        let region = Region::parse(&[1.0, 100.0, 120.0]).unwrap();
        let line = Draft::new(&[4.0, 1.0, 100.0, 5.0, 5.0, 120.0]);
        let scaled = Destination::parse(&[2.0, 50.0, 90.0]).unwrap().moved(&region, &line);
        assert_eq!((scaled.get(2), scaled.get(3), scaled.get(6)), (2.0, 50.0, 90.0));
        let narrow = Region::parse(&[1.0, 90.0, 110.0]).unwrap();
        let shifted = Destination::parse(&[1.0, 5.0]).unwrap().moved(&narrow, &line);
        assert_eq!((shifted.get(3), shifted.get(6)), (105.0, 120.0));
        let point = Region { left: 100.0, right: 100.0, ..region };
        let moved = Destination::parse(&[2.0, 50.0, 90.0]).unwrap().moved(&point, &line);
        assert_eq!((moved.get(3), moved.get(6)), (50.0, 120.0), "an area without width");
    }

    #[test]
    fn orders_put_text_and_staves_where_they_say() {
        let sorted = |order: Order| {
            let mut items = [[1.0, 2.0, 10.0], [16.0, 1.0, 50.0], [1.0, 1.0, 20.0], [16.0, 3.0, 5.0]].map(|item| Draft::new(&item));
            items.sort_by(|a, b| order.compare(a, b));
            items.map(|item| item.get(3))
        };
        assert_eq!(sorted(Order::Staff), [20.0, 50.0, 10.0, 5.0]);
        assert_eq!(sorted(Order::Horizontal), [5.0, 10.0, 20.0, 50.0]);
        assert_eq!(sorted(Order::Text), [5.0, 50.0, 20.0, 10.0]);
    }

    #[test]
    fn a_box_takes_the_staves_nearest_its_edges() {
        let items = [1.0, 2.0, 5.0].map(|staff| score_format::Item::from_values(&[8.0, staff, 0.0])).to_vec();
        let file = MusFile { items, ..MusFile::empty() };
        let staves = score_render::Document::new(&file).staves;
        let origin = page_offset(VERSO_STAFF);
        let at = |x: f64, staff: i32, dy: f64| (f64::from(origin.x) + x, f64::from(origin.y) + f64::from(staves.get(staff).mid) + dy);
        let drawn = Region::from_page_box(&file, at(3000.0, 1, -100.0), at(1500.0, 2, 100.0));
        assert_eq!(drawn, Region { bottom: 1.0, top: 2.0, left: 10.0, right: 20.0, codes: Vec::new() });
        let click = Region::from_page_box(&file, at(1500.0, 4, 300.0), at(1500.0, 4, 300.0));
        assert_eq!((click.bottom, click.top, click.left, click.right), (5.0, 5.0, 0.0, 200.0), "staff 4 is not in use");
    }
}

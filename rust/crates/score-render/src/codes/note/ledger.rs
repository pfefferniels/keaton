//! Ledger lines.
//!
//! Lines run from 5 units left of the head to 5 units beyond its right edge,
//! one scale step of the staff apart in pairs (every second level), from the
//! line nearest the note towards the staff. P30 overrides where they start
//! and which way they go. They are flushed on their own, in the staff's
//! colour unless P27 asks for the note's, and drawn thicker than the staff
//! lines (P16), as SCORE prints them.

use super::Note;
use crate::canvas::{Canvas, Pen};
use crate::colour;
use crate::display::print_pen;
use crate::document::{Document, ItemRef};
use crate::units::{constant, real, Pos};

/// Ledger lines extend this many units beyond the head on each side.
const OVERHANG: f32 = 5.0;

/// P16 = 99 (and a staff's P11 = 99): the staff lines' own pen.
const STAFF_PEN: i32 = 99;
/// Staves smaller than this with P11 = 0 print their lines one step thinner.
const SMALL_STAFF: f32 = 0.65;

/// The lowest and the highest level that never needs a ledger line.
const BELOW_STAFF: i32 = 1;
const ABOVE_STAFF: i32 = 13;

/// Which levels get a line: `first`, `first + step`, … up to the note's level.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Run {
    first: i32,
    step: i32,
    last: i32,
    /// y of the first line drawn and the distance to the next.
    y: f64,
    dy: f64,
}

impl Run {
    /// How many lines the run has; 0 or less draws none.
    fn count(&self) -> i32 {
        (self.last - self.first + self.step) / self.step
    }
}

/// Whether draw_note calls the ledger routine at all.
pub fn wanted(note: &Note, item: ItemRef<'_>) -> bool {
    let p30 = item.ip(30);
    let suppressed = item.ip(7) <= -2;
    p30 != 0 || (!suppressed && (note.level <= BELOW_STAFF || note.level >= ABOVE_STAFF || note.ledger_start != 0))
}

/// Draws the ledger lines and flushes the canvas, in the staff's colour unless
/// P27 is set. P30 < 0 draws none.
pub fn draw(doc: &Document<'_>, item: ItemRef<'_>, note: &Note, canvas: &mut Canvas<'_>) {
    let Some(run) = run(note, item.ip(30)) else { return };
    let overhang = real(note.unit * constant(OVERHANG));
    let left = real(note.origin.x - overhang);
    let right = real(note.head_width + note.origin.x + overhang);
    let width = print_width(doc, item, note);
    if width != 0 {
        // Until the flush below.
        canvas.set_width(print_pen(width as f32));
    }
    (0..run.count()).fold(run.y, |y, _| {
        canvas.point(Pos::new(left, y), Pen::Stroke);
        canvas.point(Pos::new(right, y), Pen::Continue);
        real(run.dy + y)
    });
    flush_in_staff_colour(doc, item, canvas);
}

/// The print-width marker SCORE prints ledger lines with, in 1/600 inch
/// beyond the default pen: trunc(P16), or with P16 = 0 two more than the
/// staff lines (one more for a grace note), P16 = 99 as much as they; 0 for
/// no marker. The staff lines' value is the staff's P11, or -1 for P11 = 0
/// on a staff smaller than 0.65. The engine reads it one entry too low,
/// from the staff numbered one less; this takes the note's own staff.
fn print_width(doc: &Document<'_>, item: ItemRef<'_>, note: &Note) -> i32 {
    let staff = doc.staff_of(item);
    let p11 = staff.source.and_then(|id| doc.item(id)).map_or(0, |staff| staff.ip(11));
    let staff_lines = if p11 == 0 && staff.size < constant(SMALL_STAFF) { -1 } else { p11 };
    match item.ip(16) {
        0 | STAFF_PEN if staff_lines == STAFF_PEN => 0,
        0 if note.unit != note.step => staff_lines + 1,
        0 => staff_lines + 2,
        STAFF_PEN => staff_lines,
        p16 => p16,
    }
}

/// The lines for P30 = `p30` (0: by the note's level), or `None` for P30 < 0.
fn run(note: &Note, p30: i32) -> Option<Run> {
    if p30 < 0 {
        return None;
    }
    let pair = real(-note.scale_step - note.scale_step);
    let level = note.level;
    let y = note.origin.y;
    let (first, step, pair) = if level <= BELOW_STAFF {
        (BELOW_STAFF, -2, -pair)
    } else if note.ledger_start != 0 {
        (note.ledger_start * 2 + 3, 2, pair)
    } else {
        (ABOVE_STAFF, 2, pair)
    };
    if p30 == 0 {
        let on_space = level % 2 == 0;
        let offset = if on_space { real(pair / 2.0) } else { 0.0 };
        return Some(Run { first, step, last: level, y: real(offset + y), dy: pair });
    }
    let scale_step = real(note.step * 7.0);
    let up = real(scale_step + y);
    let down = real(y - scale_step);
    let run = |first, step, y, dy| Some(Run { first, step, last: level, y, dy });
    match p30 {
        1 => run(level, step, y, pair),
        2 => run(level, step, up, pair),
        3 => run(level, step, down, pair),
        _ => {
            let count = p30 % 10;
            let lines = |y, dy| Some(Run { first: 1, step: 1, last: count, y, dy });
            match p30 / 10 {
                1 => lines(y, pair.abs()),
                2 => lines(up, pair.abs()),
                _ if p30 >= 40 => lines(y, -pair.abs()),
                _ => lines(down, -pair.abs()),
            }
        }
    }
}

/// Ledger lines go out before the rest of the note, in the staff's colour
/// and opacity when the note has its own and P27 is 0.
fn flush_in_staff_colour(doc: &Document<'_>, item: ItemRef<'_>, canvas: &mut Canvas<'_>) {
    let staff = doc.staff_of(item).source.and_then(|id| doc.item(id));
    let (staff_p26, staff_opacity) = staff.map_or((0.0, 1.0), |staff| (staff.p(26), staff.opacity()));
    let like_staff = item.p(26) == staff_p26 && canvas.opacity == staff_opacity;
    if like_staff || item.ip(27) != 0 {
        canvas.flush();
        return;
    }
    let own = (canvas.colour, canvas.opacity);
    (canvas.colour, canvas.opacity) = (colour::of(staff_p26, doc.options.medium), staff_opacity);
    canvas.flush();
    (canvas.colour, canvas.opacity) = own;
}

#[cfg(test)]
mod tests {
    use crate::testing::{file, shapes};

    /// The heights of the ledger lines of a stemless note at level `p4` with
    /// P30 = `p30`, in scale steps above P4 = 0, bottom up.
    fn levels(p4: f32, p30: f32) -> Vec<i32> {
        let mut params = [0.0_f32; 30];
        (params[0], params[1], params[2], params[3], params[29]) = (1.0, 1.0, 20.0, p4, p30);
        let level = |y: i32| (y - crate::page::page_offset(1).y + 24525 + 87).div_euclid(175);
        let mut levels: Vec<i32> = shapes(&file(&[&params]), 1)
            .iter()
            .filter(|s| s.kind == crate::ShapeKind::Stroke)
            .flat_map(|s| s.paths.iter().map(|path| level(path[0].y)))
            .collect();
        levels.sort_unstable();
        levels
    }

    #[test]
    fn notes_off_the_staff_get_a_line_every_other_step() {
        assert_eq!(levels(7.0, 0.0), []);
        assert_eq!(levels(12.0, 0.0), []);
        assert_eq!(levels(13.0, 0.0), [13]);
        assert_eq!(levels(16.0, 0.0), [13, 15]);
        assert_eq!(levels(1.0, 0.0), [1]);
        assert_eq!(levels(-2.0, 0.0), [-1, 1]);
    }

    #[test]
    fn p30_counts_and_places_the_lines() {
        assert_eq!(levels(15.0, -1.0), []);
        assert_eq!(levels(7.0, 12.0), [7, 9], "2 from the head upward");
        assert_eq!(levels(7.0, 42.0), [5, 7], "2 from the head downward");
    }
}

//! Code 6: beams.
//!
//! P3/P6 left and right end, P4/P5 the note levels at the ends (the beam's
//! stem-side edge lies seven scale steps beyond them; |P4| >= 100 a cue
//! beam), P7 = XY stem direction and number of full beams (negative: tremolo
//! beams, P10 of them, P11 their position, P12 their width), P8 tuplet number
//! (F0NN: in font F) with P16 its place along the beam and P19 its height,
//! P9 = abc end offsets onto the other stem side, P10 and P13 partial groups
//! (XY: displacement, count) with ends P11/P12 and P14/P15, P14/P15 note
//! offsets when P13 = 0, P17 thickness, P18 size, P20 note width, P21
//! spacing. A beam reads no other item.

use score_format::Item;

use crate::canvas::Canvas;
use crate::codes;
use crate::codes::slur::BracketNumber;
use crate::display::{print_pen, PEN};
use crate::document::{Document, ItemRef};
use crate::page::P3_UNIT;
use crate::text::Font;
use crate::units::{constant, integer, real, Pos};

/// Note-head width in step units: the stem of an up-stem note stands this
/// far right of its P3 (an engine global, 17 after start-up).
const NOTE_WIDTH: f32 = 17.0;

const STEMS_UP: i32 = 1;

/// `BMTH -2`, WinScore's default preference: beams are outlined with the pen
/// of a print-width marker of BMTH, half the default pen, on every medium
/// (draw_beam sets the marker only when printing).
const BMTH: i32 = -2;

/// P8 from 1000 on is font × 1000 + number.
const FONT_IN_P8: i32 = 1000;
/// draw_number's IP7 for Times-Italic.
const ITALIC: i32 = 1;

/// IP7 for P8 = F0NN: 1000 + F, and P8 = 34NNN for font 0.
fn font_from_p8(p8: i32) -> i32 {
    match p8 / FONT_IN_P8 + FONT_IN_P8 {
        1034 => FONT_IN_P8,
        font => font,
    }
}

/// Draws the beams of a code-6 item and its tuplet number.
pub fn render(doc: &Document<'_>, item: ItemRef<'_>, canvas: &mut Canvas<'_>) {
    let beam = Beam::of_item(doc, item);
    beam.draw_groups(item, canvas);
    if let Some(number) = beam.tuplet_number(item) {
        beam.draw_number(doc, item, canvas, &number);
    }
}

/// The ends of a beam's main edge, the one at the end of the stems
/// (internal coordinates), for an editor's handles on them: where the
/// stems at the ends meet it (the full beams are drawn a little further,
/// to the stems' outer edges).
pub fn ends(doc: &Document<'_>, item: ItemRef<'_>) -> (Pos, Pos) {
    let edge = Beam::of_item(doc, item).main.edge;
    (edge.left, edge.right)
}

/// The font a beam leaves loaded: its tuplet number's (see [`crate::text::font_loaded`]).
pub fn font_loaded(doc: &Document<'_>, item: ItemRef<'_>) -> Option<Font> {
    let beam = Beam::of_item(doc, item);
    beam.tuplet_number(item)?.font_loaded(doc, item, beam.step)
}

/// A note's tremolo mark P11 = 41–44, which draw_note draws by setting up
/// a beam item of its own and calling draw_beam.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct NoteTremolo {
    /// P3 and P4 of that beam.
    pub p3: f32,
    pub p4: f32,
    pub stems_down: bool,
    /// IP10: the number of beams, the mark less 30.
    pub beams: i32,
    /// STEP as draw_note leaves it.
    pub step: f64,
}

impl NoteTremolo {
    /// The beam item: every other parameter 0, P12 = 3 and P17 = 0.7. The
    /// engine sets IP7 and IP10 and leaves the floats 0; draw_beam reads
    /// only the integers.
    fn item(&self, staff: i32) -> Item {
        let p7 = if self.stems_down { -20.0 } else { -10.0 };
        let mut params = [0.0_f32; 17];
        params[..4].copy_from_slice(&[codes::BEAM as f32, staff as f32, self.p3, self.p4]);
        params[6] = p7;
        params[9] = self.beams as f32;
        params[11] = 3.0;
        params[16] = 0.7;
        Item::from_values(&params)
    }
}

/// draw_beam for a note's tremolo mark (IP1 = -999): the beam's left edge
/// lies at the level of P4 itself, not a stem's length beyond it.
pub fn draw_note_tremolo(doc: &Document<'_>, note: ItemRef<'_>, canvas: &mut Canvas<'_>, tremolo: &NoteTremolo) {
    let item = tremolo.item(note.staff());
    let item = note.changed(&item);
    let beam = Beam::new(doc, item, Origin { step: tremolo.step, stem_on_left: false });
    beam.draw_groups(item, canvas);
}

/// What draw_beam takes from its caller besides the parameters.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Origin {
    /// STEP: the staff's step unit for beam items.
    step: f64,
    /// False for a note's tremolo, whose left edge is given at the note's level.
    stem_on_left: bool,
}

/// The stem-side edge of one beam.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Edge {
    left: Pos,
    right: Pos,
}

impl Edge {
    /// The edge of the next beam, `spacing` further towards the notes.
    fn next(self, spacing: f64) -> Edge {
        let shift = |p: Pos| Pos::new(p.x, real(p.y - spacing));
        Edge { left: shift(self.left), right: shift(self.right) }
    }

    /// The edge longer by `by` at either end, along a line of slope `slope`.
    fn lengthened(self, by: f64, slope: f64) -> Edge {
        let by = if self.right.x < self.left.x { -by } else { by };
        let left = Pos::new(self.left.x - by, self.left.y - by * slope);
        let right = Pos::new(self.right.x + by, self.right.y + by * slope);
        Edge { left, right }
    }
}

/// The main beam's edge as the line y = slope·x + intercept.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Line {
    edge: Edge,
    dx: f64,
    dy: f64,
    slope: f64,
    intercept: f64,
}

impl Line {
    /// The line along `edge`, taken as 100 units long if it is vertical.
    fn through(edge: Edge) -> Self {
        let dx = match real(edge.right.x - edge.left.x) {
            0.0 => constant(100.0),
            dx => dx,
        };
        let dy = real(edge.right.y - edge.left.y);
        let slope = real(dy / dx);
        Self { edge, dx, dy, slope, intercept: real(edge.left.y - edge.left.x * slope) }
    }

    /// The line's y at `x`, less `drop`.
    fn y(&self, x: f64, drop: f64) -> f64 {
        real(x * self.slope + self.intercept - drop)
    }
}

/// One end of a partial beam.
#[derive(Debug, Clone, Copy, PartialEq)]
enum End {
    /// 16.2 units from the other end.
    Free,
    /// At a position in P3 units.
    At(f64),
}

impl End {
    /// A partial end parameter and its truncation: 0 = free, -1 = the main
    /// beam's end, otherwise the position itself.
    fn from_param(value: f32, main_end: f64) -> Self {
        match integer(value) {
            0 => End::Free,
            -1 => End::At(main_end),
            _ => End::At(f64::from(value)),
        }
    }
}

/// A group of partial or tremolo beams.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Partial {
    /// P10 or P13: tens = displacement in beam spacings, units = number of beams.
    code: i32,
    left: End,
    right: End,
    /// One digit of P9: 1 left, 2 right, 3 both ends shifted to the other stem side.
    flags: i32,
    /// A tremolo across a single stem: drawn at the main edge's own height
    /// instead of along its line.
    across_stem: bool,
}

/// Which beams draw_beam draws: full beams, then up to two partial groups.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Plan {
    main: Option<i32>,
    first: Option<Partial>,
    second: Option<Partial>,
}

/// What draw_beam derives from the parameters before it draws.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Beam {
    /// The beam unit: the staff's step unit (× P18), × 0.6 for cue beams.
    unit: f64,
    /// Moves partial ends from note positions onto up-stems; 0 for down-stems.
    stem_shift: f64,
    /// Moves an end flagged in P9 onto the other side of its note.
    flag_shift: f64,
    /// From one beam to the next, signed towards the notes.
    spacing: f64,
    /// Signed away from the edge, into the beam.
    thickness: f64,
    /// P3 and P6 after note offsets, in P3 units.
    left: f64,
    right: f64,
    /// P9.
    flags: i32,
    main: Line,
    /// The staff's step unit (× P18): STEP while draw_beam runs.
    step: f64,
    up: bool,
    /// |P4| >= 100 (without P18): a cue-size beam.
    cue: bool,
    /// Print output closes each beam with one more point.
    print: bool,
}

impl Beam {
    /// A code-6 item on its own staff.
    fn of_item(doc: &Document<'_>, item: ItemRef<'_>) -> Self {
        Self::new(doc, item, Origin { step: doc.staff_of(item).step, stem_on_left: true })
    }

    /// The beam of `item` as `origin` starts it: a beam item or a note's tremolo.
    fn new(doc: &Document<'_>, item: ItemRef<'_>, origin: Origin) -> Self {
        let staff = doc.staff_of(item);
        let width = match item.p(20) {
            0.0 => 1.0,
            p20 => f64::from(p20),
        };
        let (step, p4) = match item.p(18) {
            0.0 => (origin.step, item.ip(4)),
            p18 => (real(f64::from(p18) * origin.step), 0),
        };
        let cue = p4.abs() >= 100;
        let unit = real(if cue { constant(0.6) } else { 1.0 } * step);
        let p17 = match item.p(17) {
            0.0 if cue => constant(0.8),
            p17 => f64::from(p17),
        };

        let offsets_from_p14 = item.ip(13) == 0;
        let note_offset = |end: f64, p: f32| match p {
            p if offsets_from_p14 && p != 0.0 => real(note_offset(p, unit, width) + end),
            _ => end,
        };
        let left = note_offset(f64::from(item.p(3)), item.p(14));
        let right = note_offset(f64::from(item.p(6)), item.p(15));

        let p7 = item.ip(7).abs();
        let up = p7 / 10 == STEMS_UP;
        let stem = real(unit * constant(49.0));
        let spacing = match item.p(21) {
            0.0 => real(unit * constant(10.5)),
            p21 => real(f64::from(p21) * real(unit * constant(10.5))),
        };
        let note_width = real(unit * constant(NOTE_WIDTH) * width);
        let thickness = match p17 {
            0.0 => real(unit * constant(7.0)),
            p17 => real(p17 * real(unit * constant(7.0))),
        };
        let (stem_shift, flag_shift, stem, spacing, thickness) = if up {
            (note_width, -note_width, stem, spacing, -thickness)
        } else {
            (0.0, note_width, -stem, -spacing, thickness)
        };

        let flags = item.ip(9);
        let mut xl = real(P3_UNIT * left);
        let mut xr = real(P3_UNIT * right);
        if up {
            xl = real(stem_shift + xl);
            xr = real(stem_shift + xr);
        }
        let (shift_left, shift_right) = flagged(flags / 100);
        if shift_left {
            xl = real(flag_shift + xl);
        }
        if shift_right {
            xr = real(flag_shift + xr);
        }
        let level = doc.position(item).y;
        let yl = if origin.stem_on_left { real(level + stem) } else { level };
        let yr = real(staff.y(f64::from(item.p(5))) + stem);
        let edge = Edge { left: Pos::new(xl, yl), right: Pos::new(xr, yr) };
        let main = Line::through(match item.ip(7) {
            p7 if p7 <= 0 => tremolo_edge(edge, item, unit, cue),
            _ => edge,
        });
        Self {
            unit,
            stem_shift,
            flag_shift,
            spacing,
            thickness,
            left,
            right,
            flags,
            main,
            step,
            up,
            cue,
            print: !doc.screen(),
        }
    }

    /// The tuplet number P8: at P16 (0.5) along the
    /// main beam, 6.5 steps above it for stems up, 24.5 below for stems
    /// down, P19 scale steps higher; P8 = F0NN sets font F.
    fn draw_number(&self, doc: &Document<'_>, item: ItemRef<'_>, canvas: &mut Canvas<'_>, number: &BracketNumber) {
        let lift = if self.up { constant(6.5) } else { constant(-24.5) };
        let lift = real(f64::from(item.p(19)) * constant(7.0) + lift);
        let lift = if self.cue { real(lift * constant(0.7)) } else { lift };
        let along = match item.p(16) {
            0.0 => constant(0.5),
            p16 => f64::from(p16),
        };
        let left = self.main.edge.left;
        let y = real(along * self.main.dy + (self.step * lift + left.y));
        number.draw(doc, item, canvas, Pos::new(left.x + real(self.main.dx * along), y), self.step);
    }

    /// The tuplet number P8 > 0, with its font from P8 = F0NN; smaller on cue beams.
    fn tuplet_number(&self, item: ItemRef<'_>) -> Option<BracketNumber> {
        let p8 = item.ip(8);
        if p8 <= 0 {
            return None;
        }
        let (value, font) = match p8 {
            p8 if p8 >= FONT_IN_P8 => (p8 % FONT_IN_P8, font_from_p8(p8)),
            p8 => (p8, ITALIC),
        };
        let size = if self.cue { 0.6 } else { 0.875 };
        // IP17 would add a letter: the beam's thickness P17, not meant for the number.
        Some(BracketNumber { value, size, font, font_p14: 0, letter: 0, rotation: 0.0 })
    }

    /// The full beams, then the partial or tremolo groups.
    fn draw_groups(&self, item: ItemRef<'_>, canvas: &mut Canvas<'_>) {
        canvas.set_width(print_pen(BMTH as f32));
        let plan = self.plan(item);
        let main = plan.main.map_or(self.main.edge, |count| self.group(canvas, self.main.edge, count, overhang()));
        let partials = plan.first.iter().chain(plan.second.iter());
        partials.fold(main, |last, partial| self.partial(canvas, last, partial));
        canvas.set_width(0.0);
    }

    /// What P7 and P10 to P15 ask for.
    fn plan(&self, item: ItemRef<'_>) -> Plan {
        let p7 = item.ip(7);
        let p10 = item.ip(10);
        let second = match item.ip(13) {
            0 => None,
            code => Some(Partial {
                code,
                left: End::from_param(item.p(14), self.left),
                right: End::from_param(item.p(15), self.right),
                flags: self.flags % 10,
                across_stem: false,
            }),
        };
        let digit_b = self.flags % 100 / 10;
        let full = p7.abs() % 10;
        let (main, first) = if p7 < 0 {
            (None, Some(self.tremolo(item, p10)))
        } else if p10 == 0 {
            (Some(full), None)
        } else if full == 0 {
            (None, Some(self.floating(item, p10, digit_b)))
        } else if item.p(11) == 0.0 && item.p(12) == 0.0 {
            (Some(full), Some(Partial { flags: digit_b, ..self.floating_default(p10) }))
        } else {
            let left = End::from_param(item.p(11), self.left);
            let right = End::from_param(item.p(12), self.right);
            (Some(full), Some(Partial { code: p10, left, right, flags: digit_b, across_stem: false }))
        };
        Plan { main, first, second }
    }

    /// Tremolo beams (P7 < 0): P10 beams of width P12 (default 4) around
    /// P11, or across the stem at P3 when P11 = 0.
    fn tremolo(&self, item: ItemRef<'_>, code: i32) -> Partial {
        let half = real(self.unit * tremolo_half_width(item) / constant(25.0));
        let across_stem = item.ip(11) == 0;
        let centre = if across_stem { self.left } else { f64::from(item.p(11)) };
        let left = match item.ip(11) {
            -1 => self.left,
            _ => real(centre - half),
        };
        let flags = if self.flags / 100 != 0 { 1 } else { 0 };
        Partial { code, left: End::At(left), right: End::At(real(half + centre)), flags, across_stem }
    }

    /// Floating beams between the stems (P7 = 10 or 20), P11/P12 from the
    /// stems (default 3.5 and -3.5 at size 1).
    fn floating(&self, item: ItemRef<'_>, code: i32, flags: i32) -> Partial {
        let default = self.floating_default(code);
        let note = real(self.stem_shift / P3_UNIT);
        let left = match item.p(11) {
            0.0 => default.left,
            p11 => End::At(real(self.unit * constant(0.11333) + (f64::from(p11) + self.left - note))),
        };
        let right = match item.p(12) {
            0.0 => default.right,
            p12 => End::At(real(f64::from(p12) + self.right - note)),
        };
        Partial { code, left, right, flags, across_stem: false }
    }

    /// The group `code` between the main beam's ends, a little inside them.
    fn floating_default(&self, code: i32) -> Partial {
        let inset = real(self.unit * constant(0.14));
        Partial {
            code,
            left: End::At(real(inset + self.left)),
            right: End::At(real(self.right - inset)),
            flags: 0,
            across_stem: false,
        }
    }

    /// `count` beams (at least one) from `edge` on, drawn `overhang` longer
    /// at either end; returns the last edge.
    fn group(&self, canvas: &mut Canvas<'_>, edge: Edge, count: i32, overhang: f64) -> Edge {
        let edges = std::iter::successors(Some(edge), |e| Some(e.next(self.spacing)));
        let drawn = |e: &Edge| if overhang == 0.0 { *e } else { e.lengthened(overhang, self.main.slope) };
        edges.take(count.max(1) as usize).inspect(|e| self.draw(canvas, drawn(e))).last().unwrap_or(edge)
    }

    /// A partial group after `last`, the edge of the previous group's last beam.
    fn partial(&self, canvas: &mut Canvas<'_>, last: Edge, partial: &Partial) -> Edge {
        let count = (partial.code % 10).abs();
        let drop = real(f64::from(partial.code / 10) * self.spacing);
        let at = |end: End, current: f64| match end {
            End::At(p) => real(p * P3_UNIT + self.stem_shift),
            End::Free => current,
        };
        let mut xl = at(partial.left, self.main.edge.left.x);
        let mut xr = at(partial.right, self.main.edge.right.x);
        let (shift_left, shift_right) = flagged(partial.flags);
        if shift_left {
            xl = real(self.flag_shift + xl);
        }
        if shift_right {
            xr = real(self.flag_shift + xr);
        }
        let free_length = real(self.unit * constant(16.2));
        if partial.right == End::Free {
            xr = real(free_length + xl);
        }
        if partial.left == End::Free {
            xl = real(xr - free_length);
        }
        let main = &self.main.edge;
        let (yl, yr) = if last.left.y == last.right.y {
            (real(main.left.y - drop), real(main.right.y - drop))
        } else if partial.across_stem {
            (last.left.y, last.right.y)
        } else {
            (self.main.y(xl, drop), self.main.y(xr, drop))
        };
        self.group(canvas, Edge { left: Pos::new(xl, yl), right: Pos::new(xr, yr) }, count, 0.0)
    }

    /// One beam as the quadrilateral SCORE prints, started at the right end.
    fn draw(&self, canvas: &mut Canvas<'_>, edge: Edge) {
        let inner = |p: Pos| Pos::new(p.x, real(self.thickness + p.y));
        let corners = [inner(edge.right), edge.right, edge.left, inner(edge.left), inner(edge.right)];
        let closing = self.print.then_some(edge.right);
        canvas.fill([corners.into_iter().chain(closing)]);
    }
}

/// How much further than the stems' centres the full beams, whose ends
/// stand on stems, are drawn (the engine stops at the centres): stems have
/// the default pen and beams BMTH's, so a beam ending at a stem's centre
/// would stop 1/600 inch short of the stem's outer edge, and the stem would
/// poke past it where it ends.
fn overhang() -> f64 {
    f64::from(PEN - print_pen(BMTH as f32)) / 2.0
}

/// Which ends a P9 digit shifts: 1 left, 2 right, 3 both; any other
/// non-zero digit the left end.
fn flagged(digit: i32) -> (bool, bool) {
    match digit {
        0 => (false, false),
        2 => (false, true),
        3 => (true, true),
        _ => (true, false),
    }
}

/// The shift in P3 units for a note offset (the note's P10) in
/// P14/P15; 10 and 20 stand for a head moved right or left of its stem.
fn note_offset(p: f32, unit: f64, width: f64) -> f64 {
    let head = || real(unit * width * constant(2.833_333_3) / constant(25.0));
    match p {
        10.0 => head(),
        20.0 => -head(),
        p => real(unit * f64::from(p) * constant(0.04)),
    }
}

/// Half the width of tremolo beams in P3 units at size 1: P12/2, default 2.
fn tremolo_half_width(item: ItemRef<'_>) -> f64 {
    match real(f64::from(item.p(12)) * constant(0.5)) {
        0.0 => constant(2.0),
        half => half,
    }
}

/// The main edge for P7 <= 0: a tremolo across one stem (P11 = 0) is a
/// short stroke rising through the stem end; otherwise the edge only gets
/// a length when its ends coincide.
fn tremolo_edge(edge: Edge, item: ItemRef<'_>, unit: f64, cue: bool) -> Edge {
    let scale = if cue { constant(0.6) } else { 1.0 };
    let length = real(scale * constant(1000.0) + edge.left.x);
    if item.ip(11) == 0 {
        let rise = real(unit * constant(2.9166) * tremolo_half_width(item));
        let y = edge.left.y;
        Edge { left: Pos::new(edge.left.x, real(y - rise)), right: Pos::new(length, real(rise + y)) }
    } else if edge.left.x == edge.right.x {
        Edge { right: Pos::new(length, edge.right.y), ..edge }
    } else {
        edge
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{file, shapes};

    #[test]
    fn beams_take_the_print_pen_of_bmth() {
        // Two beams over two stems up (item 1), and a note with a tremolo mark (item 2).
        let file = file(&[&[6.0, 1.0, 20.0, 5.0, 7.0, 30.0, 12.0], &[1.0, 1.0, 50.0, 5.0, 10.0, 0.0, 0.0, 0.0, 0.0, 0.0, 41.0]]);
        let widths = |n| shapes(&file, n).iter().map(|s| s.width).collect::<Vec<_>>();
        let pen = print_pen(BMTH as f32);
        assert_eq!(widths(1), [pen, pen]);
        assert_eq!(widths(2), [0.0, 0.0, pen], "head, stem, tremolo beam");
    }

    #[test]
    fn full_beams_reach_the_outer_edges_of_their_stems() {
        // Stems up at x = 5425 and 6925; a full beam and a partial one (P10 = 11)
        // between them; the two notes.
        let file = file(&[
            &[6.0, 1.0, 20.0, 5.0, 7.0, 30.0, 11.0, 0.0, 0.0, 11.0],
            &[1.0, 1.0, 20.0, 5.0, 10.0],
            &[1.0, 1.0, 30.0, 7.0, 10.0],
        ]);
        let xs = shapes(&file, 1).iter().map(|s| s.paths[0].iter().map(|p| p.x).collect::<Vec<_>>()).collect::<Vec<_>>();
        let reach = xs.iter().map(|x| (*x.iter().min().unwrap(), *x.iter().max().unwrap())).collect::<Vec<_>>();
        // Half of PEN less the beam's pen beyond either stem, along the slope;
        // the partial beam keeps its ends, 3.5 P3 units in from the stems.
        assert_eq!(reach, [(5418, 6931), (5950, 6400)]);
        let doc = Document::new(&file);
        let item = |n| doc.item(crate::display::ItemId(n)).expect("the beam and its notes");
        let stem_end = |n| codes::note::stem_end(&doc, item(n)).expect("a stem").0;
        let (left, right) = ends(&doc, item(1));
        for (handle, stem) in [(left, stem_end(2)), (right, stem_end(3))] {
            let off = (handle.x - stem.x).abs().max((handle.y - stem.y).abs());
            assert!(off < 0.01, "the handles stay where the stems end: {handle:?} {stem:?}");
        }
    }

    #[test]
    fn p9_digits() {
        assert_eq!(flagged(0), (false, false));
        assert_eq!(flagged(1), (true, false));
        assert_eq!(flagged(2), (false, true));
        assert_eq!(flagged(3), (true, true));
    }

    #[test]
    fn partial_end_parameters() {
        assert_eq!(End::from_param(0.0, 20.0), End::Free);
        assert_eq!(End::from_param(0.5, 20.0), End::Free);
        assert_eq!(End::from_param(-1.0, 20.0), End::At(20.0));
        assert_eq!(End::from_param(31.5, 20.0), End::At(31.5));
    }

    #[test]
    fn p8_from_1000_on_names_a_font() {
        assert_eq!([3, 2003, 34_003].map(font_from_p8), [1000, 1002, 1000]);
    }

    #[test]
    fn note_offsets_of_10_and_20_are_head_widths() {
        let (right, left) = (note_offset(10.0, 25.0, 1.0), note_offset(20.0, 25.0, 1.0));
        assert!((right - 17.0 / 6.0).abs() < 1e-6);
        assert_eq!(left, -right);
        assert_eq!(note_offset(5.0, 25.0, 1.0), 5.0);
    }
}

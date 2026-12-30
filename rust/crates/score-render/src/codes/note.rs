//! Code 1: notes, and tablature numbers (P6 = -4 and below but for the hollow
//! AlphaNotes, `tablature`).
//!
//! P4 level (± 100 a grace note), P5 = XY stem direction X (1 up, 2 down) and
//! accidental Y (+100 in parentheses, decimals move it), P6 head, P7 <= -2
//! suppresses the ledger lines, P8 extra stem length (± 100 a grace-note
//! slash), P9 = XY dots X and tails Y, P10 offset, P11 mark with P13/P14 its
//! displacement and P18 its size, P12 = 1, 2 the note on the staff above or
//! below (hundreds: where the ledger lines start), P15 size, P16 thickness of
//! the ledger lines, P17 start of the stem (hundreds: its thickness), P19
//! level of the dots, P20 width, P21-P24 the letter in a head, P27 colour of
//! the ledger lines, P28 pixel thickness of the symbols, P29 size of the
//! accidental, P30 number and place of the ledger lines, P31 size of the
//! dots.
//!
//! A note is drawn in the engine's order: ledger lines (flushed on their own,
//! in the staff's colour), head, tails, accidental, stem, dots, mark. The parts
//! share what draw_note derives from the parameters first (`Note`): the
//! step unit (the staff's, times P15, or 0.6 for a grace note), the head
//! width, and the position after the P10 offset and the P12 staff change.

pub(crate) mod glyph;
mod head;
mod ledger;
mod mark;
mod tablature;

use crate::canvas::{Canvas, Pen};
use crate::display::print_pen;
use crate::document::{Document, ItemRef};
use crate::text::Font;
use crate::units::{amod, constant, real, trunc, Pos};

/// P4, P5, P9 and P12 keep further numbers in their hundreds.
const HUNDREDS: i32 = 100;

/// Grace notes (P4 ± 100) are drawn at this fraction of the size.
const GRACE_SIZE: f32 = 0.6;

/// Head width in step units: 17, or 19 for whole notes and breves.
const HEAD_WIDTH: f32 = 17.0;
const WIDE_HEAD_WIDTH: f32 = 19.0;

/// Steps per scale step.
const STEPS: f32 = 7.0;

const WHOLE: i32 = 2;
const BREVE: i32 = 3;
const HEADLESS: i32 = 7;
/// P6 + 10 puts the head in parentheses.
const PARENTHESISED: std::ops::Range<i32> = 10..20;

const TAIL_SYMBOL: i32 = 20;
const DOT_SYMBOL: i32 = 24;
/// Accidental n (1–5) is symbol n + 5; quarter tones (6–9) and parenthesised
/// accidentals are 134 further on, in the library at 140.
const ACCIDENTAL_SYMBOLS: i32 = 5;
const SPECIAL_ACCIDENTALS: i32 = 134;

/// P10 = 10 and 20 move the head one head width right and left; 110 moves
/// the accidental along with it. Other values are in units of 6 steps.
const OFFSET_RIGHT: f32 = 10.0;
const OFFSET_LEFT: f32 = 20.0;
const OFFSET_RIGHT_WITH_ACCIDENTAL: i32 = 110;
const OFFSET_UNIT: f32 = 6.0;

/// One dot of SCORE's printer at its default 600 dpi, in units (4000/dpi):
/// print moves a thick stem inward by its extra width in dots.
const PRINT_DOT: f32 = 4000.0 / 600.0;

/// The stem direction from P5's tens digit. The engine tests for 2 (down)
/// and, in places, for exactly 1; any other digit draws an up stem.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stem {
    None,
    Up,
    Down,
    /// A tens digit other than 0, 1, 2: drawn up, but not "1" where the engine asks.
    OtherUp,
}

impl Stem {
    /// The stem P5's tens digit `digit` asks for.
    fn from_digit(digit: i32) -> Self {
        match digit {
            0 => Stem::None,
            1 => Stem::Up,
            2 => Stem::Down,
            _ => Stem::OtherUp,
        }
    }

    /// Whether the stem goes down.
    fn is_down(self) -> bool {
        self == Stem::Down
    }
}

/// What draw_note derives from the parameters before drawing anything.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Note {
    /// X_POS after the P10 offset, Y_POS after the P12 staff change.
    origin: Pos,
    /// trunc(P4) without the grace-note hundreds.
    level: i32,
    grace: bool,
    /// 7 × the staff's step: one scale step of the staff.
    scale_step: f64,
    /// The staff's step times P15: the engine's STEP while the note is drawn.
    step: f64,
    /// `step`, times 0.6 for a grace note.
    unit: f64,
    /// P20, the note width factor (0 read as 1).
    width: f64,
    head_width: f64,
    /// The P10 shift of the head, which an accidental does not follow.
    offset: f64,
    /// trunc(P6), with -3 read as 3.
    head: i32,
    stem: Stem,
    /// P5's units digit.
    accidental: i32,
    /// P9's units digit.
    tails: i32,
    /// The ledger lines above the staff start at level 2·n + 3 instead of 13 (P12's hundreds).
    ledger_start: i32,
    /// P12 without its hundreds: 1 shows the note on the staff above, 2 below.
    borrowed_staff: i32,
    /// An AlphaNote head (P6 ±20 … ±25).
    alpha: bool,
}

/// The staff that P12 = `p12` (1 above, 2 below) borrows for a note on staff
/// `own`.
fn borrowed_from(own: i32, p12: i32) -> i32 {
    own - 2 * p12 + 3
}

impl Note {
    /// `None` for tablature (P6 = -4 or below, outside -20 … -39).
    fn new(doc: &Document<'_>, item: ItemRef<'_>) -> Option<Self> {
        let head = match item.ip(6) {
            -3 => BREVE,
            h if h <= -3 && h / 20 != -1 => return None,
            h => h,
        };
        let staff = doc.staff_of(item);
        let p4 = item.ip(4);
        let grace = (p4 / HUNDREDS).abs() == 1 && item.p(15) == 0.0;
        let width = match item.p(20) {
            0.0 => 1.0,
            p20 => f64::from(p20),
        };
        let step = match item.p(15) {
            0.0 => staff.step,
            p15 => real(f64::from(p15) * staff.step),
        };
        let unit = if grace { real(step * constant(GRACE_SIZE)) } else { step };
        let wide = matches!(head % 1000, WHOLE | BREVE);
        let head_width = real(unit * constant(if wide { WIDE_HEAD_WIDTH } else { HEAD_WIDTH }) * width);
        let offset = match item.p(10) {
            0.0 => 0.0,
            _ if item.ip(10) == OFFSET_RIGHT_WITH_ACCIDENTAL => head_width,
            p10 if p10 == OFFSET_RIGHT => head_width,
            p10 if p10 == OFFSET_LEFT => -head_width,
            p10 => real(step * constant(OFFSET_UNIT) * f64::from(p10)),
        };
        let position = doc.position(item);
        let p12 = item.ip(12);
        let (ledger_start, borrowed_staff) =
            if p12.abs() >= HUNDREDS { (p12 / HUNDREDS, (p12 % HUNDREDS).abs()) } else { (0, p12) };
        let y = match borrowed_from(item.staff(), borrowed_staff) {
            other if borrowed_staff > 0 && other > 0 => {
                real(f64::from(doc.staves.get(other).level0) + position.y - f64::from(staff.level0))
            }
            _ => position.y,
        };
        let p5 = item.ip(5) % HUNDREDS;
        Some(Self {
            origin: Pos::new(if offset == 0.0 { position.x } else { real(offset + position.x) }, y),
            level: p4 % HUNDREDS,
            grace,
            scale_step: real(staff.step * constant(STEPS)),
            step,
            unit,
            width,
            head_width,
            offset,
            head,
            stem: Stem::from_digit(p5 / 10),
            accidental: p5 % 10,
            tails: item.ip(9) % 10,
            ledger_start,
            borrowed_staff,
            alpha: head::is_alpha(item.ip(6)),
        })
    }

    /// The head width the parts after the head use: the head routine sets
    /// it to 17.1 units for AlphaNotes.
    fn drawn_head_width(&self) -> f64 {
        if self.alpha {
            real(self.unit * constant(head::ALPHA_WIDTH))
        } else {
            self.head_width
        }
    }

    /// The staff the note is shown on.
    fn shown_staff(&self, item: ItemRef<'_>) -> i32 {
        match self.borrowed_staff {
            0 => item.staff(),
            p12 => borrowed_from(item.staff(), p12),
        }
    }

    /// The stem direction dots and marks assume: a stemless note counts as
    /// stem up below the middle line and stem down from just above it.
    fn implied_stem(&self) -> Stem {
        match self.stem {
            Stem::None if self.level > 6 => Stem::Down,
            Stem::None => Stem::Up,
            stem => stem,
        }
    }
}

/// Draws a code-1 item: the parts of a note in the engine's order, or a
/// tablature number.
pub fn render(doc: &Document<'_>, item: ItemRef<'_>, canvas: &mut Canvas<'_>) {
    let Some(note) = Note::new(doc, item) else {
        tablature::draw(doc, item, canvas);
        return;
    };
    if ledger::wanted(&note, item) {
        ledger::draw(doc, item, &note, canvas);
    }
    if head::drawn(&note) {
        head::draw(doc, item, &note, canvas);
    }
    if note.tails != 0 {
        tails(doc, item, &note, canvas);
    }
    if note.accidental != 0 {
        accidental(doc, item, &note, canvas);
    }
    let stem_length = match note.stem {
        // The engine's marks read trunc(P14)'s bits, left in the stem
        // routine's IP14 slot, as the length: NaN for P14 <= -1, which
        // loses the mark.
        Stem::None => 0.0,
        _ => stem(doc, item, &note, canvas),
    };
    if item.ip(9) >= 10 {
        dots(doc, item, &note, canvas);
    }
    if item.ip(11) != 0 {
        mark::draw(doc, item, &note, stem_length, canvas);
    }
}

/// The font a note leaves loaded for the next item: that of its last text, a
/// fingering mark, an AlphaNote letter or a tablature number.
pub fn font_loaded(doc: &Document<'_>, item: ItemRef<'_>) -> Option<Font> {
    match Note::new(doc, item) {
        None => tablature::font_loaded(doc, item),
        Some(note) => mark::font_loaded(doc, item, &note).or_else(|| head::font_loaded(doc, item, &note)),
    }
}

/// P8 without the 100 that asks for a grace-note slash.
fn stem_extension(item: ItemRef<'_>) -> f64 {
    let p8 = f64::from(item.p(8));
    match item.ip(8) {
        p if p.abs() < HUNDREDS => p8,
        p if p < 0 => real(p8 + 100.0),
        _ => real(p8 - 100.0),
    }
}

/// Extra stem length, in scale steps, that makes room for three or more tails.
fn tail_room(note: &Note) -> f64 {
    if note.tails > 1 {
        real(f64::from(note.tails * 2 - 2) - constant(0.5))
    } else {
        0.0
    }
}

/// amod(P4, 100): the level with the grace-note hundreds removed.
fn level(item: ItemRef<'_>) -> f64 {
    let p4 = f64::from(item.p(4));
    amod(p4, 100.0)
}

/// Tails: symbol 20 at the stem end, mirrored for stems up (and for stemless
/// notes), two scale steps apart.
fn tails(doc: &Document<'_>, item: ItemRef<'_>, note: &Note, canvas: &mut Canvas<'_>) {
    let down = note.stem.is_down();
    let gap = real(-(note.unit * constant(STEPS)));
    let (x, gap, mirror) = if down { (note.origin.x, gap, 1.0) } else { (real(note.origin.x + note.drawn_head_width()), -gap, -1.0) };
    let p8 = f64::from(item.p(8));
    let first = real(amod(p8, 100.0) * gap + note.origin.y + gap);
    let first = if note.tails > 1 { real(first - gap / 2.0) } else { first };
    (0..note.tails).fold(first, |y, _| {
        glyph::clef(doc, item, canvas, TAIL_SYMBOL, Pos::new(x, y), (note.width, mirror), note.unit);
        real(gap + y + gap)
    });
}

/// The accidental, left of the head's original position: P5's decimals move
/// it left in units of 6 steps (.9x: right), P29 scales it.
/// It is outlined with the pen of a print-width marker of trunc(P28), on
/// every medium (the engine sets the marker only when printing).
fn accidental(doc: &Document<'_>, item: ItemRef<'_>, note: &Note, canvas: &mut Canvas<'_>) {
    let p5 = item.ip(5);
    let digit = note.accidental;
    let symbol = if digit > 5 || p5 / HUNDREDS == 1 { digit + SPECIAL_ACCIDENTALS } else { digit } + ACCIDENTAL_SYMBOLS;
    let shift = real(f64::from(item.p(5)) - f64::from(p5));
    let shift = match shift {
        0.0 => 0.0,
        s if s > constant(0.9) => real(real(constant(0.9) - s) * 60.0 * note.unit),
        s => real(s * 60.0 * note.unit),
    };
    let follows_head = item.ip(10) == OFFSET_RIGHT_WITH_ACCIDENTAL;
    let shift = if item.p(10) == OFFSET_RIGHT && !follows_head { real(note.offset + shift) } else { shift };
    let size = match item.p(29) {
        0.0 => 1.0,
        p29 => f64::from(p29),
    };
    let at = Pos::new(real(note.origin.x - shift), note.origin.y);
    let pixels = item.ip(28);
    if pixels != 0 {
        canvas.set_width(print_pen(pixels as f32));
    }
    glyph::clef(doc, item, canvas, symbol, at, (size, size), note.unit);
    if pixels != 0 {
        canvas.set_width(0.0);
    }
}

/// The stem: from 0.3 scale steps beyond the head's centre (P17 moves it) to
/// an octave (+ P8) beyond, at the head's right edge when up.
/// A grace note with P8 ± 100 and a tail gets a slash first. Returns the
/// signed length (0 for heads without a stem), which marks build on.
fn stem(doc: &Document<'_>, item: ItemRef<'_>, note: &Note, canvas: &mut Canvas<'_>) -> f64 {
    let extension = stem_extension(item);
    if item.ip(8).abs() >= HUNDREDS && note.tails != 0 {
        slash(doc, item, note, extension, canvas);
    }
    let length = real((tail_room(note) + constant(STEPS) + extension) * note.unit * constant(STEPS));
    let head_type = head::unparenthesised(item.ip(6));
    if !has_stem(head_type) {
        return 0.0;
    }
    let down = note.stem.is_down();
    let length = if down { -length } else { length };
    let x = stem_x(item, note);
    let end = real(length + note.origin.y);
    let source = stem_source(item, note, head_type);
    let source = if down { -source } else { source };
    let start = real(note.unit * source + note.origin.y);
    let thickness = stem_thickness(item, note);
    if thickness != 0 {
        canvas.set_width(print_pen(thickness as f32));
    }
    canvas.point(Pos::new(x, start), Pen::Stroke);
    canvas.point(Pos::new(x, end), Pen::Continue);
    if thickness != 0 {
        // The engine leaves the marker set for whatever it prints next,
        // unless P28 is set; only the stem is meant.
        canvas.set_width(0.0);
    }
    length
}

/// P17's hundreds, as |trunc(P17/100)|: the stem's width in 1/600 inch
/// beyond the default pen (a print-width marker, which the
/// engine sets only when printing); 0 for AlphaNotes, whose P17 the head
/// routine has set to ±0.1.
fn stem_thickness(item: ItemRef<'_>, note: &Note) -> i32 {
    if note.alpha {
        return 0;
    }
    (item.ip(17) / 100).abs()
}

/// The stem's x: the head's left edge for a stem down, its right edge for
/// a stem up. A thick stem moves inward by its extra width (in printer
/// dots), as in print, so that it stays within the head.
fn stem_x(item: ItemRef<'_>, note: &Note) -> f64 {
    let down = note.stem.is_down();
    let x = if down { note.origin.x } else { real(note.origin.x + note.drawn_head_width()) };
    match stem_thickness(item, note) {
        0 => x,
        thickness => {
            let inward = real(f64::from(thickness) * constant(PRINT_DOT));
            if down {
                real(inward + x)
            } else {
                real(x - inward)
            }
        }
    }
}

/// Where a note's stem ends (internal coordinates) and how far the end
/// moves up for one more scale step of P8 (negative for a stem down), for
/// an editor's handle on it; `None` without a stem.
pub fn stem_end(doc: &Document<'_>, item: ItemRef<'_>) -> Option<(Pos, f64)> {
    let note = Note::new(doc, item)?;
    if note.stem == Stem::None || !has_stem(head::unparenthesised(item.ip(6))) {
        return None;
    }
    let per_step = real(note.unit * constant(STEPS));
    let length = real((tail_room(&note) + constant(STEPS) + stem_extension(item)) * per_step);
    let x = stem_x(item, &note);
    Some(if note.stem.is_down() {
        (Pos::new(x, note.origin.y - length), -per_step)
    } else {
        (Pos::new(x, note.origin.y + length), per_step)
    })
}

/// Whole notes, breves and library heads 100–198 (but 139) have no stem.
fn has_stem(head_type: i32) -> bool {
    match head_type {
        h if h < WHOLE => true,
        WHOLE | BREVE => false,
        h if h >= 900 => false,
        h => !(100..=198).contains(&h) || h == 139,
    }
}

/// Where the stem starts, in steps from the head's centre: 2.1, 0 for the
/// diamonds and X heads, 7 for the X head; P17 (without its hundreds,
/// which thicken the stem in print) in scale steps. The head routine sets
/// P17 to ±0.1 for AlphaNotes.
fn stem_source(item: ItemRef<'_>, note: &Note, head_type: i32) -> f64 {
    let p17 = match (note.alpha, item.p(5) < 20.0) {
        (true, true) => constant(-0.1),
        (true, false) => constant(0.1),
        (false, _) => f64::from(item.p(17)),
    };
    let p17 = amod(p17, 100.0);
    if p17 != 0.0 {
        return real(p17 * constant(STEPS));
    }
    match head_type {
        6 => constant(STEPS),
        4..=8 => 0.0,
        _ => constant(2.1),
    }
}

/// The grace-note slash across the stem near its end.
fn slash(doc: &Document<'_>, item: ItemRef<'_>, note: &Note, extension: f64, canvas: &mut Canvas<'_>) {
    let reach = real(note.unit * constant(OFFSET_UNIT));
    let length = real(tail_room(note) + extension);
    let down = note.stem.is_down();
    let (length, levels, columns) = if down {
        (-length, [constant(-5.5), constant(-2.8)], [constant(-1.883), constant(3.8)])
    } else {
        (length, [constant(2.8), constant(5.4)], [constant(0.783), constant(6.5)])
    };
    let size = match item.p(15) {
        0.0 => constant(GRACE_SIZE),
        p15 => f64::from(p15),
    };
    let from = real(level(item) + real(length * size));
    let staff = doc.staves.get(note.shown_staff(item));
    let point = |column: f64, step: f64| {
        Pos::new(real(reach * column + note.origin.x), staff.y(real(size * step + from)))
    };
    canvas.point(point(columns[0], levels[0]), Pen::Stroke);
    canvas.point(point(columns[1], levels[1]), Pen::Continue);
}

/// Dots drawn at most beside one note; P9 has room for nine.
const MAX_DOTS: i32 = 100;

/// Rhythm dots (in draw_note): symbol 24, 18 units right of the head, half
/// a scale step above a note on a line. P9's decimals move them right in
/// units of 60 (.9x: left), +100 puts them below the line, +1000 one head
/// width further right; P19 moves them in scale steps, P31 scales them.
fn dots(doc: &Document<'_>, item: ItemRef<'_>, note: &Note, canvas: &mut Canvas<'_>) {
    let p9 = f64::from(item.p(9));
    let on_line = note.level % 2 != 0;
    let lift = if on_line { note.scale_step } else { 0.0 };
    let shift = real(p9 - f64::from(trunc(p9)));
    let shift = if shift > constant(0.9) { real(constant(0.9) - shift) } else { shift };
    let code = item.ip(9);
    let (shift, code) = if code >= 1000 { (real(shift + constant(0.284)), code - 1000) } else { (shift, code) };
    let (lift, code) = if code >= HUNDREDS { (-lift, code - HUNDREDS) } else { (lift, code) };
    let stem = note.implied_stem();
    let gap = if item.ip(8) == 0 && note.tails != 0 && stem == Stem::Up { constant(16.2) } else { constant(18.0) };
    let dx = real((shift * 60.0 + gap) * note.unit);
    let headless = note.head == HEADLESS || note.head == -1;
    let dx = if stem != Stem::Up && note.tails == 0 && headless { real(dx / 2.0) } else { dx };
    let x = real(note.width * dx + note.origin.x);
    let lift = match item.p(19) {
        0.0 => lift,
        p19 => real(note.scale_step * f64::from(p19) + lift),
    };
    let y = real(note.origin.y + lift);
    let size = if note.grace { constant(GRACE_SIZE) } else { 1.0 };
    let (x, size) = match item.p(31) {
        0.0 => (x, size),
        p31 => {
            let p31 = f64::from(p31);
            (real(x - (p31 - 1.0) * 238.0 * note.unit / 25.0), real(size * p31))
        }
    };
    let count = (code / 10).clamp(1, MAX_DOTS);
    (0..count).fold(x, |x, _| {
        glyph::clef(doc, item, canvas, DOT_SYMBOL, Pos::new(x, y), (size, size), note.step);
        real(note.unit * 13.0 + x)
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::display::{ItemId, Shape, PEN};
    use crate::testing::{centre, file, shapes};
    use score_format::{Item, MusFile};

    /// A stemless note with a staccato dot on the stem side (P11 = -7).
    fn stemless_staccato(p14: f32) -> MusFile {
        file(&[&[1.0, 1.0, 20.0, 5.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, -7.0, 0.0, 0.0, p14]])
    }

    #[test]
    fn marks_of_stemless_notes_survive_a_negative_p14() {
        let [_, moved] = &shapes(&stemless_staccato(-1.0), 1)[..] else { panic!("head and mark") };
        let [_, unmoved] = &shapes(&stemless_staccato(0.0), 1)[..] else { panic!("head and mark") };
        let (moved, unmoved) = (centre(moved), centre(unmoved));
        assert_eq!(moved.0, unmoved.0);
        assert!((unmoved.1 - moved.1 - 175).abs() <= 1, "P14 = -1 lowers the mark a scale step: {moved:?} {unmoved:?}");
    }

    /// The polylines among item 1's shapes: its stem or ledger lines.
    fn strokes(file: &MusFile) -> Vec<Shape> {
        shapes(file, 1).into_iter().filter(|s| s.kind == crate::display::ShapeKind::Stroke).collect()
    }

    #[test]
    fn p17_hundreds_widen_stems_and_move_them_inward() {
        // A black note at P3 = 20 (x = 5000, head 425 wide), P17 = ±200 and ±300.
        let note = |p5: f32, p17: f32| file(&[&[1.0, 1.0, 20.0, 5.0, p5, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, p17]]);
        let stem = |file: &MusFile| {
            let [stem] = &strokes(file)[..] else { panic!("one stem") };
            (stem.width, stem.paths[0][0].x)
        };
        assert_eq!(stem(&note(10.0, 200.0)), (print_pen(2.0), 5411));
        assert_eq!(stem(&note(10.0, -200.0)), (print_pen(2.0), 5411));
        assert_eq!(stem(&note(20.0, 300.0)), (print_pen(3.0), 5020));
        assert_eq!(stem(&note(10.0, 0.0)), (0.0, 5425));
        let end = |file: &MusFile| {
            let doc = Document::new(file);
            stem_end(&doc, doc.item(ItemId(1)).expect("the note")).expect("a stem").0
        };
        let (thin, thick) = (end(&note(10.0, 0.0)), end(&note(10.0, 200.0)));
        assert_eq!(thick.y, thin.y);
        assert!((thin.x - thick.x - 13.333).abs() < 0.01, "the handle moves with the stem: {thin:?} {thick:?}");
    }

    #[test]
    fn ledger_lines_take_their_print_width() {
        // P4 = 13: one ledger line above the staff; P15 = 0.
        let note = |p4: f32, p16: f32| file(&[&[1.0, 1.0, 20.0, p4, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, p16]]);
        let width = |file: &MusFile| {
            let [line] = &strokes(file)[..] else { panic!("one ledger line") };
            line.width
        };
        assert_eq!(width(&note(13.0, 0.0)), print_pen(2.0), "two steps heavier than the staff");
        assert_eq!(width(&note(113.0, 0.0)), print_pen(1.0), "one for a grace note");
        assert_eq!(width(&note(13.0, 5.0)), print_pen(5.0));
        assert_eq!(width(&note(13.0, 99.0)), 0.0, "as the staff lines");
    }

    #[test]
    fn p28_widens_the_accidental_pen() {
        let note = |p28: f32| {
            let mut params = [0.0_f32; 28];
            params[..6].copy_from_slice(&[1.0, 1.0, 20.0, 5.0, 2.0, 0.0]);
            params[27] = p28;
            file(&[&params])
        };
        // The head, then the sharp's four parts.
        let widths = |file: &MusFile| shapes(file, 1).iter().map(|s| s.width).collect::<Vec<_>>();
        let sharp = print_pen(3.0);
        assert_eq!(widths(&note(3.0)), [0.0, sharp, sharp, sharp, sharp]);
        assert_eq!(widths(&note(0.0)), [0.0; 5]);
        assert!(sharp > PEN);
    }

    #[test]
    fn dots_are_counted_from_p9_up_to_a_limit() {
        let shapes_with_p9 = |p9: f32| shapes(&file(&[&[1.0, 1.0, 50.0, 6.0, 10.0, 0.0, 1.0, 0.0, p9]]), 1).len();
        let plain = shapes_with_p9(0.0);
        let dot = shapes_with_p9(10.0) - plain;
        assert_eq!(shapes_with_p9(20.0), plain + 2 * dot);
        assert_eq!(shapes_with_p9(1e30), plain + MAX_DOTS as usize * dot);
    }

    #[test]
    fn whole_notes_breves_and_most_library_heads_have_no_stem() {
        assert!([0, 1, 7, 8, 139, 199, -20].into_iter().all(has_stem));
        assert!(![2, 3, 100, 198, 900].into_iter().any(has_stem));
    }

    #[test]
    fn a_borrowed_note_is_shown_a_staff_away() {
        assert_eq!((borrowed_from(5, 1), borrowed_from(5, 2)), (6, 4));
    }

    #[test]
    fn stem_extensions_drop_the_hundred_of_the_slash() {
        let extension = |p8: f32| {
            let item = Item::from_values(&[1.0, 1.0, 20.0, 5.0, 10.0, 0.0, 0.0, p8]);
            stem_extension(ItemRef { id: ItemId(0), item: &item })
        };
        assert_eq!([2.5, 102.5, -101.5].map(extension), [2.5, 2.5, -1.5]);
    }
}

//! Code 16: text, drawn by the engine's text routine ([`crate::text`]).
//!
//! P3/P4 position, P5 spread, P6/P7 size, P8 font override, P9 rotation,
//! P10 space size, P11 shift, P12 character count; P14 = -1 takes the colour
//! from P16. The engine loads only P1–P12 of a text item (P1–P18 when
//! P14 = -1), so P13 and P26 play no part in drawing.

use std::borrow::Cow;

use crate::canvas::Canvas;
use crate::codes;
use crate::display::Colour;
use crate::document::{Document, ItemRef};
use crate::codes::{barline, beam, clef, meter, note, number, rest, slur, symbol, trill};
use crate::text::{draw_text, font_loaded, Font, TextCall};

/// Draws the string of a code-16 item, in black or, for P14 = -1, in the
/// colour P16; the canvas's colour is ignored.
pub fn render(doc: &Document<'_>, item: ItemRef<'_>, canvas: &mut Canvas<'_>) {
    canvas.colour = Colour::BLACK;
    let text = characters(item);
    draw_text(doc, item, canvas, &text_call(doc, item, &text, font_before(doc, item)));
}

/// Words before the characters: P1–P13, or P1–P16 when P14 = -1.
const PARAMETERS: usize = 13;
const COLOUR_PARAMETERS: usize = 16;

/// Zeros drawn at most for the characters that P12 counts and the item does
/// not store. A page is far narrower; P12 of a damaged item may be anything.
const MAX_UNSTORED: usize = 1000;

/// The characters as the engine reads them: P12 of
/// them from the word after P13, or after P16 when P14 = -1, whatever the
/// item stores there. Past the item's blank-padded characters the engine
/// finds zeros in the cases checked; no more than [`MAX_UNSTORED`] are read.
fn characters(item: ItemRef<'_>) -> Cow<'_, [u8]> {
    let first = if item.p(14) == -1.0 { COLOUR_PARAMETERS } else { PARAMETERS };
    let params = item.item.params();
    let text = item.item.text();
    if params.len() == first {
        return Cow::Borrowed(text);
    }
    let count = item.p(12).max(0.0) as usize;
    let padding = (4 - text.len() % 4) % 4;
    let stored = params.get(first..).unwrap_or_default().iter().flat_map(|w| w.to_le_bytes());
    let skipped = 4 * first.saturating_sub(params.len());
    let held = 4 * params.len().saturating_sub(first) + text.len() + padding;
    let count = count.min(held + MAX_UNSTORED);
    let bytes = stored
        .chain(text.iter().copied())
        .chain(std::iter::repeat_n(b' ', padding))
        .chain(std::iter::repeat(0))
        .skip(skipped)
        .take(count);
    Cow::Owned(bytes.collect())
}

/// Word `n` of the item as the engine loads it into P(n): past the stored
/// parameters it reads the characters.
fn stored_word(item: ItemRef<'_>, n: usize) -> f32 {
    let params = item.item.params().len();
    if n <= params {
        return item.p(n);
    }
    let at = 4 * (n - params - 1);
    let bytes: Vec<u8> = item.item.text().iter().copied().chain(std::iter::repeat(b' ')).skip(at).take(4).collect();
    f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
}

/// The draw_text call for a text item with its characters, given the font
/// current before it.
pub fn text_call<'a>(doc: &Document<'_>, item: ItemRef<'_>, text: &'a [u8], current_font: Font) -> TextCall<'a> {
    TextCall {
        text,
        origin: doc.position(item),
        p3: item.p(3),
        item_code: codes::TEXT,
        staff: item.staff(),
        spread: item.p(5),
        width: item.p(6),
        height: item.p(7),
        font_override: item.ip(8),
        rotation: item.p(9),
        space: item.p(10),
        shift: item.p(11),
        step: None,
        colour: (item.p(14) == -1.0).then(|| stored_word(item, 16)),
        current_font,
    }
}

/// The engine's current font when it reaches `item`: draw_item sets it to
/// the font whose metrics were loaded last. Items are drawn in file order,
/// several passes in a row, so that is the font loaded by the nearest item
/// before it that loads one, or failing that by the last one after it;
/// Times where none does. Reads every item of the document at worst.
pub fn font_before(doc: &Document<'_>, item: ItemRef<'_>) -> Font {
    let at = item.id.0 as usize;
    let before = doc.items().take(at).rev();
    let after = doc.items().skip(at + 1).rev();
    before.chain(after).find_map(|other| font_loaded_by(doc, other)).unwrap_or(Font::TIMES)
}

/// The font an item leaves loaded, if it loads one.
fn font_loaded_by(doc: &Document<'_>, item: ItemRef<'_>) -> Option<Font> {
    match item.code() {
        codes::TEXT => font_loaded(doc, &text_call(doc, item, &characters(item), Font::TIMES)),
        codes::STAFF if shows_staff_number(doc, item) => Some(Font::STAFF_NUMBER),
        codes::METER => meter::font_loaded(doc, item),
        codes::NUMBER => number::font_loaded(doc, item),
        codes::NOTE => note::font_loaded(doc, item),
        codes::REST => rest::font_loaded(doc, item),
        codes::CLEF => clef::font_loaded(doc, item),
        codes::TRILL => trill::font_loaded(doc, item),
        codes::SYMBOL => symbol::font_loaded(doc, item),
        codes::BARLINE => barline::font_loaded(doc, item),
        codes::BEAM => beam::font_loaded(doc, item),
        codes::SLUR => slur::font_loaded(doc, item),
        _ => None,
    }
}

/// codes::staff draws the number left of the staff on the screen.
fn shows_staff_number(doc: &Document<'_>, item: ItemRef<'_>) -> bool {
    doc.screen()
        && doc.options.staff_numbers
        && item.p(12) != 1.0
        && doc.staves.staff_for(item).is_some_and(|staff| staff.number >= 1)
}

#[cfg(test)]
mod tests {
    use score_format::{Item, Word};

    use super::*;
    use crate::display::ItemId;

    /// What the engine reads of a text item with `stored` parameters and P12 = `count`.
    fn read(stored: usize, count: f32, text: &[u8]) -> Vec<u8> {
        let mut params = vec![Word::from_f32(0.0); stored];
        params[0] = Word::from_f32(16.0);
        params[11] = Word::from_f32(count);
        let item = Item::with_text(params, text.to_vec());
        characters(ItemRef { id: ItemId(0), item: &item }).into_owned()
    }

    #[test]
    fn characters_start_after_p13() {
        assert_eq!(read(13, 5.0, b"Hello"), b"Hello");
        assert_eq!(read(14, 9.0, b"Hello"), b"\0\0\0\0Hello", "P14 is read as characters");
        assert_eq!(read(12, 5.0, b"Hello"), b"o   \0", "the first word is read as P13");
    }

    #[test]
    fn a_damaged_count_reads_a_bounded_number_of_characters() {
        assert_eq!(read(14, 1e30, b"Hello").len(), 4 + 8 + MAX_UNSTORED);
        assert_eq!(read(14, f32::NAN, b"Hello").len(), 0);
    }

    /// The font current before item `n` of `items`, after a staff without a number.
    fn current(items: &[&[f32]], n: u32) -> Font {
        let file = crate::testing::file(items);
        let options = crate::document::Options { staff_numbers: false, ..Default::default() };
        let doc = Document::with_options(&file, options);
        font_before(&doc, doc.item(ItemId(n)).expect("an item"))
    }

    #[test]
    fn the_nearest_font_before_an_item_is_current_else_the_last_after_it() {
        let number = |font: f32| [10.0, 1.0, 20.0, 5.0, 3.0, 1.0, font];
        let (italic, bold, note) = (number(1.0), number(2.0), [1.0, 1.0, 30.0, 5.0]);
        let (after_italic, after_bold) = (current(&[&italic, &note], 2), current(&[&bold, &note], 2));
        assert_ne!(after_italic, after_bold);
        assert_eq!(current(&[&bold, &italic, &note], 3), after_italic);
        assert_eq!(current(&[&note, &italic, &bold], 1), after_bold, "from the pass before");
        assert_eq!(current(&[&note], 1), Font::TIMES);
    }
}

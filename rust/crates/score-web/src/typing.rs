//! Typing a text on the page: how it is drawn while it is typed, and where
//! the text cursor stands between its characters. The score itself changes
//! only when the text is finished ([`Score::set_text`], [`Score::type_text`]).

use score_edit::text::{encode_with_offsets, middle, new_item, set_characters, Centring};
use score_edit::params::Draft;
use score_edit::EditError;
use score_render::codes::text::{font_before, text_call};
use score_render::text::{carets, weight_and_italic, Carets, Font, FontLibrary};
use score_render::{render_item, DisplayList, Document, ItemId};
use wasm_bindgen::prelude::*;

use crate::editing::Outcome;
use crate::{EncodedList, Score, TEXT_CODE};

/// A text as it would be drawn, from `typedText`.
#[wasm_bindgen]
pub struct TypedText {
    list: DisplayList,
    carets: Carets,
}

#[wasm_bindgen]
impl TypedText {
    /// What is drawn for it; its source is the index of the item it is or
    /// would become.
    pub fn list(&self) -> EncodedList {
        EncodedList::from(&self.list)
    }

    /// Where the text cursor stands before each UTF-16 unit of the text and
    /// after the last: x, y pairs on the baseline, in page coordinates like
    /// the strings of a text run. The two units of a character outside the
    /// basic plane share a place.
    #[wasm_bindgen(getter)]
    pub fn carets(&self) -> Vec<i32> {
        self.carets.at.iter().flat_map(|p| [p.x, p.y]).collect()
    }

    /// The character height in page units, as a text run's.
    #[wasm_bindgen(getter)]
    pub fn height(&self) -> f32 {
        self.carets.height
    }

    /// The angle in tenths of a degree clockwise, as a text run's.
    #[wasm_bindgen(getter)]
    pub fn escapement(&self) -> i32 {
        self.carets.escapement
    }
}

/// What the shell calls the ways a new text may lie: 1 centred on the note
/// at its P3, 2 centred on its P3, anything else (0) starting there.
fn centring(number: f32) -> Option<Centring> {
    match number {
        1.0 => Some(Centring::Note),
        2.0 => Some(Centring::Place),
        _ => None,
    }
}

#[wasm_bindgen]
impl Score {
    /// Text item `index` with the characters `text`, or without an index a
    /// new text at `place` (staff, P3, P4 and how it lies there: 0 starting at
    /// P3, 1 centred on the note there, 2 centred on it), drawn without
    /// changing the score. `undefined` when item `index` is no text. Without
    /// an index `place` should have all four; with one it is not used.
    #[wasm_bindgen(js_name = typedText)]
    pub fn typed_text(&self, index: Option<u32>, place: Vec<f32>, text: &str) -> Option<TypedText> {
        let (characters, offsets) = encode_with_offsets(text);
        let mut file = self.0.file().clone();
        let at = index.map_or(file.items.len(), |i| i as usize);
        let mut draft = match index {
            Some(_) => Draft::of(file.items.get(at).filter(|item| item.code() == TEXT_CODE)?),
            None => {
                let mut draft = new_item(1.0, b"");
                place.iter().take(3).zip(2..).for_each(|(&value, n)| draft.set(n, value));
                draft
            }
        };
        set_characters(&mut draft, &characters);
        file.items.splice(at..(at + 1).min(file.items.len()), [draft.to_item()]);
        if let Some(centring) = place.get(3).filter(|_| index.is_none()).and_then(|&n| centring(n)) {
            let doc = Document::new(&file);
            let (n, value) = centring.change(&draft, middle(&doc, doc.item(ItemId(at as u32))?));
            draft.set(n, value);
            file.items[at] = draft.to_item();
        }
        let doc = Document::new(&file);
        let item = doc.item(ItemId(at as u32))?;
        let mut list = DisplayList::default();
        render_item(&doc, item, &mut list);
        let carets = carets(&doc, &text_call(&doc, item, &characters, font_before(&doc, item)), &offsets);
        Some(TypedText { list, carets })
    }

    /// Where every text item's line lies, seven numbers each: its index, x and
    /// y of its start and of its end (as `TypedText.carets`), the character
    /// height and the angle in tenths of a degree clockwise. The time grows
    /// with the number of texts times that of items.
    #[wasm_bindgen(js_name = textLines)]
    pub fn text_lines(&self) -> Vec<f32> {
        let doc = Document::new(self.0.file());
        doc.items()
            .filter(|item| item.code() == TEXT_CODE)
            .flat_map(|item| {
                let text = item.item.text();
                let line = carets(&doc, &text_call(&doc, item, text, font_before(&doc, item)), &[0, text.trim_ascii_end().len()]);
                let (from, to) = (line.at[0], line.at[1]);
                [item.id.0 as f32, from.x as f32, from.y as f32, to.x as f32, to.y as f32, line.height, line.escapement as f32]
            })
            .collect()
    }

    /// The font (nn of `_nn`, plus 100 for an outline font `__nn`) that text
    /// item `index` starts in when it has no font code there; without an
    /// index, or an item with it, the font of a new text.
    #[wasm_bindgen(js_name = textFont)]
    pub fn text_font(&self, index: Option<u32>) -> i32 {
        let doc = Document::new(self.0.file());
        let item = index.and_then(|i| doc.item(ItemId(i)));
        item.map_or(i32::from(self.0.editor().text_font()), |item| font_before(&doc, item).0)
    }

    /// Adds one text item with the characters `text`, `/` and all, on `staff`
    /// at P3 `p3` and P4 `p4`, lying there as `lies` says (see `typedText`), as
    /// one undo step, and selects it.
    #[wasm_bindgen(js_name = typeText)]
    pub fn type_text(&mut self, text: &str, staff: f32, p3: f32, p4: f32, lies: f32) -> Result<Outcome, JsError> {
        let result: Result<_, EditError> = self.0.editor_mut().type_text(text, staff, p3, p4, centring(lies));
        self.finish(result)
    }
}

/// The text fonts as JSON, `[[number, family, bold, italic], …]`, by number:
/// the nn of the font code `_nn` that sets each.
#[wasm_bindgen(js_name = textFonts)]
pub fn text_fonts() -> String {
    let fonts = FontLibrary::bundled();
    let rows: Vec<(i32, &str, bool, bool)> = fonts
        .numbers()
        .filter_map(|n| {
            let metrics = fonts.metrics(Font(n).number())?;
            let (weight, italic) = weight_and_italic(&metrics.postscript_name);
            Some((n, metrics.family.trim_end_matches('\0').trim(), weight > 400, italic))
        })
        .collect();
    serde_json::to_string(&rows).expect("words and numbers serialise")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn score() -> Score {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../assets/samples/mozart.mus");
        Score::new(&std::fs::read(path).unwrap()).unwrap_or_else(|_| panic!("mozart.mus opens"))
    }

    /// What the page has of `item`.
    fn page(score: &mut Score, item: u32) -> DisplayList {
        let list = score.0.render();
        let of = |source: Option<ItemId>| source == Some(ItemId(item));
        DisplayList {
            shapes: list.shapes.iter().filter(|s| of(s.source)).cloned().collect(),
            texts: list.texts.iter().filter(|t| of(t.source)).cloned().collect(),
        }
    }

    #[test]
    fn a_text_is_drawn_as_it_will_be() {
        let mut score = score();
        let count = score.item_count() as u32;
        let (text, place) = ("_00and/or _02café", vec![2.0, 40.0, 14.0]);
        let typed = score.typed_text(None, place.clone(), text).unwrap();
        assert_eq!(score.item_count() as u32, count);
        score.type_text(text, place[0], place[1], place[2], 0.0).unwrap_or_else(|_| panic!("type"));
        assert_eq!((score.item_count() as u32, score.selection()), (count + 1, vec![count]));
        assert_eq!(page(&mut score, count), typed.list);
        assert_eq!(typed.carets().len(), 2 * (text.chars().count() + 1));
        assert_eq!(score.text_font(None), 2);
        let lines = score.text_lines();
        let ends: Vec<f32> = [0, 1, typed.carets().len() - 2, typed.carets().len() - 1].iter().map(|&i| typed.carets()[i] as f32).collect();
        assert_eq!(lines[lines.len() - 7..lines.len() - 2], [&[count as f32], &ends[..]].concat());

        let changed = score.typed_text(Some(count), vec![], "_05Allegro").unwrap();
        score.set_text(count, "_05Allegro").unwrap_or_else(|_| panic!("set"));
        assert_eq!(page(&mut score, count), changed.list);
        assert!(score.typed_text(Some(0), vec![], "x").is_none());
    }

    #[test]
    fn a_centred_text_is_drawn_as_it_will_be() {
        for (lies, p3) in [(1.0, 40.0), (2.0, 100.0)] {
            let mut score = score();
            let count = score.item_count() as u32;
            let typed = score.typed_text(None, vec![2.0, p3, -6.0, lies], "_00glo -").unwrap();
            score.type_text("_00glo -", 2.0, p3, -6.0, lies).unwrap_or_else(|_| panic!("type"));
            assert_eq!(page(&mut score, count), typed.list);
            let file = score.0.file();
            let doc = Document::new(file);
            let item = doc.item(ItemId(count)).unwrap();
            let (glo, all) = (middle(&doc, item), item.p(13) / 2.0);
            assert!(glo < all, "the hyphen does not count");
            // On a note the text keeps the note's P3, so that it moves with it.
            assert_eq!((item.p(3), item.p(11)), if lies == 1.0 { (40.0, 1.6 - glo) } else { (100.0 - glo, 0.0) });
        }
    }

    #[test]
    fn fonts_have_bold_and_italic_faces() {
        let fonts: Vec<(i32, String, bool, bool)> = serde_json::from_str(&text_fonts()).unwrap();
        let face = |n: i32| fonts.iter().find(|f| f.0 == n).map(|f| (f.1.as_str(), f.2, f.3)).unwrap();
        assert_eq!([face(0), face(1), face(2), face(3)], [("Times", false, false), ("Times", true, false), ("Times", false, true), ("Times", true, true)]);
        assert_eq!(face(15), ("Palatino", true, true));
    }
}

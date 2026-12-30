//! WebAssembly API of Keaton.
//!
//! The browser shell opens `.mus` bytes as a [`Score`], asks it for the
//! rendered page as an [`EncodedList`] (layout documented in [`mod@encode`]),
//! paints that, and sends clicks and edits back. All coordinates are page
//! coordinates in engine units: 1/4000 inch, origin at the paper's
//! bottom-left corner, y up.
//!
//! The documentation of exported items becomes that of the TypeScript
//! declarations, so it names things as JavaScript does (`setParam`, an
//! `undefined` for `None`, an exception for an error).
//!
//! # Examples
//!
//! ```
//! use score_web::Score;
//!
//! let mut score = Score::empty();
//! let staff = score.insert_item(vec![8.0, 1.0, 0.0, 0.0], "Insert staff").ok().unwrap();
//! assert_eq!(staff.label, "Insert staff");
//! assert_eq!(score.item(0).unwrap().name().as_deref(), Some("Staff"));
//! assert!(!score.render().shapes().is_empty());
//! assert_eq!(score.undo().as_deref(), Some("Insert staff"));
//! ```

pub mod codes;
pub mod document;
pub mod drawing;
pub mod editing;
pub mod encode;
pub mod fitting;
pub mod guides;
pub mod handles;
pub mod hit;
pub mod input;
pub mod live;
pub mod output;
pub mod param_names;
pub mod placing;
pub mod symbols;
pub mod typing;

use score_format::MusFile;
use score_render::{DisplayList, ItemId};
use wasm_bindgen::prelude::*;

pub use codes::code_name;
pub use document::{decode_text, Document, TEXT_CODE};
pub use input::{InputCheck, InputLine};
pub use encode::{encode, Encoded};
pub use hit::At;

/// What a page draws: shapes and text runs, in page coordinates (1/4000
/// inch from the paper's bottom-left corner, y up). Every read of a
/// property makes a new copy.
#[wasm_bindgen]
pub struct EncodedList(Encoded);

#[wasm_bindgen]
impl EncodedList {
    /// One record per shape, in drawing order: flags (bit 0 set: filled by
    /// the even-odd rule, clear: polylines), colour `0xRRGGBB`, index of the
    /// source item + 1 (0: none), pen width in hundredths of a unit (0: the
    /// default pen of 1/150 inch), opacity in percent, number of paths, and
    /// then the number of points of each path.
    #[wasm_bindgen(getter)]
    pub fn shapes(&self) -> Vec<u32> {
        self.0.shapes.clone()
    }

    /// x, y of every point of every path, in the order of `shapes`.
    #[wasm_bindgen(getter)]
    pub fn coords(&self) -> Vec<i32> {
        self.0.coords.clone()
    }

    /// The text runs as JSON: `[{font, height, width, escapement, colour:
    /// [r, g, b], opacity, weight, italic, underline, outline, strings:
    /// [{text, x, y}, …], source}, …]`. `height` is that of the characters
    /// and `width` their average (0: the font's own), `escapement` the angle
    /// in tenths of a degree clockwise, `opacity` from 0 to 1, x and y where
    /// a string's baseline starts, and `source` the item's index or null.
    #[wasm_bindgen(getter)]
    pub fn texts(&self) -> String {
        self.0.texts.clone()
    }
}

impl From<&DisplayList> for EncodedList {
    /// `list` encoded, in linear time.
    fn from(list: &DisplayList) -> Self {
        EncodedList(encode(list))
    }
}

/// Code, parameters and text of one item, as they were when it was asked for.
#[wasm_bindgen]
pub struct ItemInfo {
    code: i32,
    params: Vec<f32>,
    text: Option<String>,
}

#[wasm_bindgen]
impl ItemInfo {
    /// P1, the kind of item: 1 note, 2 rest, 3 clef … 18 meter.
    #[wasm_bindgen(getter)]
    pub fn code(&self) -> i32 {
        self.code
    }

    /// What the code stands for, e.g. "Note"; `undefined` for a code SCORE
    /// does not have.
    #[wasm_bindgen(getter)]
    pub fn name(&self) -> Option<String> {
        code_name(self.code).map(str::to_owned)
    }

    /// The stored parameters, P1 first; those after the last are 0.
    #[wasm_bindgen(getter)]
    pub fn params(&self) -> Vec<f32> {
        self.params.clone()
    }

    /// The characters of a text item (code 16), font codes such as `_02`
    /// included and SCORE's spellings (`<<e`) read as what they print (é);
    /// `undefined` for other items.
    #[wasm_bindgen(getter)]
    pub fn text(&self) -> Option<String> {
        self.text.clone()
    }
}

/// An open score: one page of items, the selection and the undo history.
///
/// Items are named by their index in file order, from 0, which changes when
/// items before them come or go (`keys` gives lasting names). Parameters are
/// numbered from 1: P1 is the item's code, P2 its staff, P3 its horizontal
/// position in spaces (0 to 200 over 7.5 inches) and P4 its level in scale
/// steps (half the distance of two staff lines). Points of the page are in
/// units of 1/4000 inch from the paper's bottom-left corner, y up.
///
/// A method that returns an `Outcome` makes one undo step. When it throws an
/// `Error`, whose message says why, the items are as they were before. It
/// gives up a drag that is still under way.
#[wasm_bindgen]
pub struct Score(pub(crate) Document);

#[wasm_bindgen]
impl Score {
    /// Opens the bytes of a `.mus` file. Texts and centred rests get the
    /// lengths and places the engine stores when it first draws a page.
    /// Throws when the bytes are damaged or no `.mus` file.
    #[wasm_bindgen(constructor)]
    pub fn new(bytes: &[u8]) -> Result<Score, JsError> {
        Ok(Score(Document::open(bytes)?))
    }

    /// A score without items, in the format of WinScore 5, measured in inches.
    pub fn empty() -> Score {
        Score(Document::new(MusFile::empty()))
    }

    /// Another page for the same score: without items or undo history, in
    /// this file's format (program version, inches or centimetres).
    pub fn blank(&self) -> Score {
        Score(self.0.blank())
    }

    /// The number of items; their indices are the numbers below it.
    #[wasm_bindgen(js_name = itemCount)]
    pub fn item_count(&self) -> usize {
        self.0.items().len()
    }

    /// The paper's width in units of 1/4000 inch.
    #[wasm_bindgen(js_name = paperWidth)]
    pub fn paper_width(&self) -> f64 {
        self.0.paper().width
    }

    /// The paper's height in units of 1/4000 inch.
    #[wasm_bindgen(js_name = paperHeight)]
    pub fn paper_height(&self) -> f64 {
        self.0.paper().height
    }

    /// Draws the page as the screen shows it, with staff numbers. This is
    /// also the page that `itemAt` looks at until the next `render` or
    /// `renderSelection`.
    pub fn render(&mut self) -> EncodedList {
        EncodedList::from(self.0.render())
    }

    /// The page last rendered with only the selected items drawn again: the
    /// preview while they are dragged. Call `render` first when items were
    /// added, removed or reordered since, and after the drag for the exact
    /// page.
    #[wasm_bindgen(js_name = renderSelection)]
    pub fn render_selection(&mut self) -> EncodedList {
        EncodedList::from(self.0.render_selection())
    }

    /// Code, P2 and P3 of every item, three numbers per item in file order.
    #[wasm_bindgen(js_name = itemSummaries)]
    pub fn item_summaries(&self) -> Vec<f32> {
        self.0.items().iter().flat_map(|item| [item.code() as f32, item.param(2), item.param(3)]).collect()
    }

    /// Item `index`, or `undefined` if there is none.
    pub fn item(&self, index: u32) -> Option<ItemInfo> {
        self.0.item(ItemId(index)).map(|item| ItemInfo {
            code: item.code(),
            params: item.values(),
            text: (item.code() == TEXT_CODE).then(|| decode_text(item.text())),
        })
    }

    /// The index of the clef in force at item `index`: of the other clefs on
    /// its staff that are not right of it the rightmost, the later in the
    /// file of two at one place. `undefined` when there is none, or no item
    /// `index`.
    #[wasm_bindgen(js_name = clefAt)]
    pub fn clef_at(&self, index: u32) -> Option<u32> {
        self.0.clef_at(ItemId(index)).map(|clef| clef.0)
    }

    /// The score as the bytes of a `.mus` file. What was not changed keeps
    /// every bit it had in the file opened.
    pub fn save(&self) -> Vec<u8> {
        self.0.save()
    }
}

/// What item code `code` (P1) stands for, e.g. "Note"; `undefined` for a
/// code SCORE does not have.
#[wasm_bindgen(js_name = codeName)]
pub fn code_name_js(code: i32) -> Option<String> {
    code_name(code).map(str::to_owned)
}

/// What parameter `n` (1-based) of items with code `code` means, in the words
/// of the WinScore help; `undefined` for one the help does not name.
#[wasm_bindgen(js_name = paramName)]
pub fn param_name(code: i32, n: usize) -> Option<String> {
    param_names::param_name(code, n).map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn items_are_told_by_index_with_their_text() {
        let mut score = Score::empty();
        score.insert_item(vec![1.0, 2.0, 50.0, 6.0, 10.0], "note").unwrap_or_else(|_| panic!("note"));
        score.type_text("_02Fin <<e", 1.0, 40.0, 14.0, 0.0).unwrap_or_else(|_| panic!("text"));
        assert_eq!(score.item_count(), 2);
        assert_eq!(score.item_summaries(), [1.0, 2.0, 50.0, 16.0, 1.0, 40.0]);
        let (note, text) = (score.item(0).unwrap(), score.item(1).unwrap());
        assert_eq!((note.name().as_deref(), note.params(), note.text()), (Some("Note"), vec![1.0, 2.0, 50.0, 6.0, 10.0], None));
        assert_eq!((text.name().as_deref(), text.text().as_deref()), (Some("Text"), Some("_02Fin é")));
        assert!(score.item(2).is_none());
        assert_eq!(MusFile::parse(&score.save()).unwrap(), *score.0.file());
    }

    /// Every code whose parameters have names has one itself.
    #[test]
    fn names_are_those_of_scores_codes() {
        for code in -1..30 {
            let named = (0..60).any(|n| param_name(code, n).is_some());
            assert!(!named || code_name_js(code).is_some(), "code {code}");
        }
        assert_eq!((code_name_js(8).as_deref(), code_name_js(13)), (Some("Staff"), None));
        assert_eq!((param_name(8, 5).as_deref(), param_name(8, 0), param_name(13, 1)), (Some("staff size"), None, None));
    }
}

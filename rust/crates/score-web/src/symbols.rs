//! The library symbols for the symbol picker, each drawn by the renderer.

use score_edit::symbols::library_symbols;
use score_format::{Item, MusFile};
use score_render::{codes, render};
use wasm_bindgen::prelude::*;

use crate::EncodedList;

/// A code-9 item showing symbol `number` on staff 1, alone on the page.
fn preview_file(number: i32) -> MusFile {
    let symbol = Item::from_values(&[codes::SYMBOL as f32, 1.0, 100.0, 0.0, number as f32]);
    MusFile { items: vec![symbol], ..MusFile::empty() }
}

/// Every symbol of the bundled libraries, by number, as JSON
/// `[[number, "name"], …]`.
#[wasm_bindgen(js_name = librarySymbols)]
pub fn library_symbols_json() -> String {
    let rows: Vec<(i32, String)> = library_symbols().into_iter().map(|symbol| (symbol.number, symbol.name)).collect();
    serde_json::to_string(&rows).expect("numbers and strings serialise")
}

/// Library symbol `number` as a code-9 item at the usual size draws it, with
/// 0 for negative numbers; a number no library has shows the screen's
/// placeholder for a missing symbol.
#[wasm_bindgen(js_name = symbolPreview)]
pub fn symbol_preview(number: i32) -> EncodedList {
    let file = preview_file(number);
    EncodedList::from(&render(&score_render::Document::new(&file)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn previews_draw_something() {
        let first = library_symbols().into_iter().next().expect("the bundled library has symbols");
        let list = render(&score_render::Document::new(&preview_file(first.number)));
        assert!(!list.shapes.is_empty() || !list.texts.is_empty());
    }

    #[test]
    fn the_catalogue_is_json() {
        let rows: Vec<(i32, String)> = serde_json::from_str(&library_symbols_json()).unwrap();
        assert_eq!(rows.len(), library_symbols().len());
    }
}

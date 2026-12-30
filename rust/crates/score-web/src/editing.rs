//! Selection, edits, drags and undo through `score-edit`.
//!
//! Items are named by their index in file order on this side of the API.
//! Every action returns an [`Outcome`]: the name of the undo step it made
//! ("Move", "R 5"), empty when it changed no item, and what the engine would
//! have reported, if anything. Call [`Score::render`] to see the result.

use std::collections::HashMap;
use std::hash::Hash;

use score_edit::clipboard::Placement;
use score_edit::{Change, EditError};
use score_format::{Item, MusFile};
use score_render::ItemId;
use wasm_bindgen::prelude::*;

use crate::hit::At;
use crate::input::{line_items, InputLine};
use crate::placing;
use crate::Score;


/// The values given for each key, both in the order they first come.
fn grouped<K: Copy + Eq + Hash, V>(pairs: impl Iterator<Item = (K, V)>) -> Vec<(K, Vec<V>)> {
    let mut groups: Vec<(K, Vec<V>)> = Vec::new();
    let mut places: HashMap<K, usize> = HashMap::new();
    for (key, value) in pairs {
        let place = *places.entry(key).or_insert(groups.len());
        match groups.get_mut(place) {
            Some((_, values)) => values.push(value),
            None => groups.push((key, vec![value])),
        }
    }
    groups
}

/// `items` as a `.mus` file of their own, the form copied items travel in.
fn clip_file(items: Vec<Item>) -> Vec<u8> {
    MusFile { items, ..MusFile::empty() }.to_bytes()
}

/// What an action did.
#[wasm_bindgen(getter_with_clone)]
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Outcome {
    /// The name of the undo step it made; empty when no item changed (the
    /// selection may have).
    pub label: String,
    /// What the engine would have reported, such as a line-up it gave up on;
    /// `undefined` when it had nothing to say.
    pub message: Option<String>,
}

impl Score {
    /// The last action, which made `change`, as the shell learns of it.
    fn outcome(&self, change: &Change) -> Outcome {
        Outcome { label: self.0.label(change).unwrap_or_default(), message: change.message.clone() }
    }

    /// An action's outcome, or its error as a JavaScript exception.
    pub(crate) fn finish(&self, result: Result<Change, EditError>) -> Result<Outcome, JsError> {
        Ok(self.outcome(&result?))
    }

    /// The outcome of ending a drag that made `change`: an empty one when it
    /// was given up (not `commit`) and the items went back.
    pub(crate) fn ended(&self, change: &Change, commit: bool) -> Outcome {
        if commit {
            self.outcome(change)
        } else {
            Outcome::default()
        }
    }

    /// Copies of the items of the `.mus` file `bytes` at `place`, as one undo
    /// step; an error for bytes that are none.
    fn paste(&mut self, bytes: &[u8], place: Placement) -> Result<Outcome, JsError> {
        let items = MusFile::parse(bytes)?.items;
        let result = self.0.editor_mut().paste(&items, place);
        self.finish(result)
    }
}

#[wasm_bindgen]
impl Score {
    /// Selects the items at the indices `items`, the primary one last. An
    /// index given twice counts once, one without an item not at all.
    pub fn select(&mut self, items: Vec<u32>) {
        let items: Vec<ItemId> = items.into_iter().map(ItemId).collect();
        self.0.select(&items);
    }

    /// The selected item indices, in selection order.
    pub fn selection(&self) -> Vec<u32> {
        self.0.selection().iter().map(|id| id.0).collect()
    }

    /// Sets parameter `n` (1 to 45) of item `index`, selected or not. Throws
    /// when there is no such item or parameter.
    #[wasm_bindgen(js_name = setParam)]
    pub fn set_param(&mut self, index: u32, n: usize, value: f32) -> Result<Outcome, JsError> {
        let id = self.0.id(ItemId(index))?;
        let result = self.0.editor_mut().set_param(id, n, value);
        self.finish(result)
    }

    /// Sets parameters `numbers` (each 1 to 45) of item `index` to `values`,
    /// as one undo step "Set `what`". Throws when there is no such item or
    /// parameter, or not one value for each number.
    #[wasm_bindgen(js_name = setParams)]
    pub fn set_params(&mut self, index: u32, numbers: Vec<u32>, values: Vec<f32>, what: &str) -> Result<Outcome, JsError> {
        if numbers.len() != values.len() {
            return Err(JsError::new("setParams: as many values as parameter numbers"));
        }
        let id = self.0.id(ItemId(index))?;
        let pairs: Vec<(usize, f32)> = numbers.into_iter().map(|n| n as usize).zip(values).collect();
        let result = self.0.editor_mut().set_params(id, &pairs, what);
        self.finish(result)
    }

    /// Sets parameters of several items as one undo step: change `i` sets
    /// parameter `numbers[i]` (1 to 45) of item `indices[i]` to `values[i]`,
    /// a later one for the same parameter prevailing. The step is called
    /// "Set `what`", with the number of items when several ("Set Value of 12
    /// items"). Throws when there is no such item or parameter, or the three
    /// arrays differ in length.
    #[wasm_bindgen(js_name = setParamsOf)]
    pub fn set_params_of(
        &mut self,
        indices: Vec<u32>,
        numbers: Vec<u32>,
        values: Vec<f32>,
        what: &str,
    ) -> Result<Outcome, JsError> {
        if indices.len() != values.len() || numbers.len() != values.len() {
            return Err(JsError::new("setParamsOf: as many items and parameter numbers as values"));
        }
        let changes = indices.into_iter().zip(numbers).zip(values).map(|((index, n), value)| (index, (n as usize, value)));
        let edits = grouped(changes).into_iter().map(|(index, values)| Ok((self.0.id(ItemId(index))?, values)));
        let edits: Vec<_> = edits.collect::<Result<_, JsError>>()?;
        let result = self.0.editor_mut().set_params_of(&edits, what);
        self.finish(result)
    }

    /// Moves the selection by `dp3` P3 spaces to the right and `dp4` scale
    /// steps up, the right ends of lines, slurs, beams and trills along.
    #[wasm_bindgen(js_name = moveSelection)]
    pub fn move_selection(&mut self, dp3: f32, dp4: f32) -> Result<Outcome, JsError> {
        let result = self.0.editor_mut().move_selection(dp3, dp4);
        self.finish(result)
    }

    /// Moves the selection `delta` staves up, down when negative (WinScore's
    /// `[` and `]`).
    #[wasm_bindgen(js_name = moveStaff)]
    pub fn move_staff(&mut self, delta: i32) -> Result<Outcome, JsError> {
        let result = self.0.editor_mut().move_staff(delta);
        self.finish(result)
    }

    /// Deletes the selected items; nothing is selected afterwards.
    #[wasm_bindgen(js_name = deleteSelection)]
    pub fn delete_selection(&mut self) -> Result<Outcome, JsError> {
        let result = self.0.editor_mut().delete_selection();
        self.finish(result)
    }

    /// Runs a SCORE command line as typed in WinScore, e.g. `R 5`, `600 5`,
    /// `DE`, `TREB`: on the selection, without one on the page, or as the
    /// answer to the question `prompt` tells. Throws for a word that is not
    /// known or does not apply there, and for a number it needs and lacks.
    pub fn execute(&mut self, line: &str) -> Result<Outcome, JsError> {
        let result = self.0.editor_mut().execute(line);
        self.finish(result)
    }

    /// Appends the items of one line of five-pass input (and its staff, when
    /// missing) as one undo step; they become the selection. Motives the line
    /// defines are kept for later lines. Throws when a pass cannot be read;
    /// `checkInput` says which and where.
    #[wasm_bindgen(js_name = insertInput)]
    pub fn insert_input(&mut self, line: &InputLine) -> Result<Outcome, JsError> {
        let mut motives = self.0.motives().clone();
        let items = line_items(self.0.file(), line, &mut motives).map_err(|err| JsError::new(&err.message))?;
        let result = self.0.editor_mut().insert_items(items);
        if result.is_ok() {
            self.0.set_motives(motives);
        }
        self.finish(result)
    }

    /// The selected items in file order as the bytes of a `.mus` file of
    /// their own, for the clipboard; empty without a selection. The command
    /// PST pastes them as well.
    #[wasm_bindgen(js_name = copySelection)]
    pub fn copy_selection(&mut self) -> Vec<u8> {
        let items = self.0.editor_mut().copy_selection();
        if items.is_empty() {
            Vec::new()
        } else {
            clip_file(items)
        }
    }

    /// Deletes the selection as one undo step, keeping it for PST; take it
    /// for the clipboard with `copySelection` first.
    #[wasm_bindgen(js_name = cutSelection)]
    pub fn cut_selection(&mut self) -> Result<Outcome, JsError> {
        let result = self.0.editor_mut().cut_selection();
        self.finish(result)
    }

    /// Pastes the items in `bytes` (from `copySelection`, of this score or
    /// another) where they were copied from, as one undo step; the copies
    /// become the selection. Where they would lie exactly on the same items,
    /// they move ten P3 spaces to the right, as often as needed. Throws when
    /// `bytes` is no `.mus` file.
    ///
    /// The time grows with the product of the items pasted and those there.
    #[wasm_bindgen(js_name = pasteInPlace)]
    pub fn paste_in_place(&mut self, bytes: &[u8]) -> Result<Outcome, JsError> {
        self.paste(bytes, Placement::InPlace)
    }

    /// As `pasteInPlace`, with the lowest staff of the items on `staff` and
    /// their leftmost P3 at `p3`.
    #[wasm_bindgen(js_name = pasteAt)]
    pub fn paste_at(&mut self, bytes: &[u8], staff: f32, p3: f32) -> Result<Outcome, JsError> {
        self.paste(bytes, Placement::At { staff, p3 })
    }

    /// Puts copies of the selection ten P3 spaces to the right, or further,
    /// past earlier copies, as one undo step; they become the selection. What
    /// PST pastes stays as it was.
    #[wasm_bindgen(js_name = duplicateSelection)]
    pub fn duplicate_selection(&mut self) -> Result<Outcome, JsError> {
        let result = self.0.editor_mut().duplicate_selection();
        self.finish(result)
    }

    /// Starts dragging the selection, taken hold of at page point (`x`,
    /// `y`); `dragToPoint` moves it and `dragEnd` ends the drag, which must
    /// come before the next one begins. After the commands LFT and RGT only
    /// that end of lines, slurs, beams and trills moves.
    #[wasm_bindgen(js_name = dragBeginAt)]
    pub fn drag_begin_at(&mut self, x: f64, y: f64) {
        self.0.editor_mut().drag_begin_at(x, y);
    }

    /// Moves the dragged selection with the cursor at page point (`x`, `y`),
    /// keeping the grab offset, without an undo step; nothing without a drag.
    /// `constrain` is WinScore's Shift rule: the first call only notes where
    /// the cursor is, the move locks to the axis it goes along most by the
    /// second, and it follows in steps of at least 50 units. Notes, rests,
    /// clefs, key signatures and meters keep to whole scale steps, staves and
    /// barlines to their height.
    #[wasm_bindgen(js_name = dragToPoint)]
    pub fn drag_to_point(&mut self, x: f64, y: f64, constrain: bool) {
        self.0.editor_mut().drag_to_point(x, y, constrain);
    }

    /// Ends a drag: `commit` keeps the new positions as one undo step "Drag",
    /// otherwise the items go back and the outcome is empty.
    #[wasm_bindgen(js_name = dragEnd)]
    pub fn drag_end(&mut self, commit: bool) -> Outcome {
        let change = self.0.editor_mut().drag_end(commit);
        self.ended(&change, commit)
    }

    /// The question of a group command (M, CO, DG, A, CPX …) that waits for
    /// an answer by `execute` or `drawBox`, or `undefined` when none does.
    pub fn prompt(&self) -> Option<String> {
        self.0.editor().prompt().map(str::to_owned)
    }

    /// Replaces the characters of text item `index` (WinScore's Edit Text);
    /// a `text` that does not begin with a font code (`_02`) keeps the
    /// item's. A character SCORE has no spelling for becomes `?`. Throws when
    /// item `index` is no text.
    #[wasm_bindgen(js_name = setText)]
    pub fn set_text(&mut self, index: u32, text: &str) -> Result<Outcome, JsError> {
        let id = self.0.id(ItemId(index))?;
        let result = self.0.editor_mut().set_text(id, text);
        self.finish(result)
    }

    /// Adds text items as quick entry `"text" p2 p3 …` makes them, as one
    /// undo step; the last is selected. `params` are P2 to P11, of which 0
    /// and those left out keep the default; a P3 of 1000 more centres the
    /// text there. `/` divides the text into items.
    #[wasm_bindgen(js_name = insertText)]
    pub fn insert_text(&mut self, text: &str, params: Vec<f32>) -> Result<Outcome, JsError> {
        let result = self.0.editor_mut().insert_text(text, &params);
        self.finish(result)
    }

    /// Adds a code-9 item showing library symbol `number` on `staff` at P3
    /// `p3` and P4 `p4`, as one undo step, and selects it. Symbols of the
    /// music font (0 to 49) get the size they have in music, P6 = 0.25.
    #[wasm_bindgen(js_name = insertSymbol)]
    pub fn insert_symbol(&mut self, number: i32, staff: f32, p3: f32, p4: f32) -> Result<Outcome, JsError> {
        let result = self.0.editor_mut().insert_symbol(number, staff, p3, p4);
        self.finish(result)
    }

    /// Adds one item with the parameters `params`, P1 first, as one undo step
    /// `label`, and selects it. Throws without at least P1 to P4 and a code
    /// from 1 up.
    #[wasm_bindgen(js_name = insertItem)]
    pub fn insert_item(&mut self, params: Vec<f32>, label: &str) -> Result<Outcome, JsError> {
        if params.len() < 4 || !params.first().is_some_and(|&code| code >= 1.0) {
            return Err(JsError::new("a new item needs a code and P2 to P4"));
        }
        let result = self.0.editor_mut().insert_item(&params, label);
        self.finish(result)
    }

    /// Number and P4 of a new staff whose middle line lies nearest page
    /// point (`x`, `y`). The number is that of the nearest place on SCORE's
    /// default grid where it is free and keeps the numbers rising up the
    /// page, else the one above the highest on that side of the page (below
    /// the lowest for a staff under them all).
    #[wasm_bindgen(js_name = newStaffAt)]
    pub fn new_staff_at(&self, x: f64, y: f64) -> Vec<f32> {
        let (number, p4) = placing::new_staff_at(self.0.file(), x, y);
        vec![number as f32, p4]
    }

    /// Staff, P3 (to 0.01) and P4 (in whole steps) of page point (`x`, `y`)
    /// on the nearest staff, for placing new items; `undefined` without a
    /// staff on that side of the page.
    #[wasm_bindgen(js_name = placeAt)]
    pub fn place_at(&self, x: f64, y: f64) -> Option<Vec<f32>> {
        placing::place_at(self.0.file(), x, y).map(|place| vec![place.staff as f32, place.p3, place.p4])
    }

    /// A box drawn on the page (corners in page coordinates), read as
    /// WinScore reads a mouse-drawn area: it answers a group command waiting
    /// for its area or destination, and otherwise selects the items inside.
    /// A box less than 200 units wide takes the whole width of its staves.
    /// Throws when the command cannot use the answer.
    #[wasm_bindgen(js_name = drawBox)]
    pub fn draw_box(&mut self, x0: f64, y0: f64, x1: f64, y1: f64) -> Result<Outcome, JsError> {
        let result = self.0.editor_mut().draw_box(x0, y0, x1, y1);
        self.finish(result)
    }

    /// The index of the item a click at page point (`x`, `y`) means: the one
    /// drawn nearest within `tolerance` units in the last rendering, else the
    /// one whose reference point WinScore would pick within `radius` units,
    /// else `undefined`.
    #[wasm_bindgen(js_name = itemAt)]
    pub fn item_at(&self, x: f64, y: f64, tolerance: f64, radius: f64) -> Option<u32> {
        let outline = self.0.hit(At::new(x, y), tolerance);
        let nearest = || {
            let editor = self.0.editor();
            editor.pick_at(x, y, Some(radius)).and_then(|id| editor.index_of(id)).map(|i| ItemId(i as u32))
        };
        outline.or_else(nearest).map(|id| id.0)
    }

    /// Reverts the last step, selecting what was selected before it; returns
    /// its name, or `undefined` if there is none.
    pub fn undo(&mut self) -> Option<String> {
        self.0.editor_mut().undo()?;
        self.redo_label()
    }

    /// Does the step undone last again, selecting what was selected after it;
    /// returns its name, or `undefined` if there is none. A new step clears
    /// what can be redone.
    pub fn redo(&mut self) -> Option<String> {
        self.0.editor_mut().redo()?;
        self.undo_label()
    }

    /// The present point in the history: the actions after it can be taken
    /// back with `rollback` or made one undo step with `combine`, for a
    /// command made of several actions. Undoing past it makes it meaningless.
    pub fn mark(&self) -> u32 {
        self.0.editor().mark() as u32
    }

    /// Reverts the actions after `mark` and forgets them: they cannot be redone.
    pub fn rollback(&mut self, mark: u32) {
        self.0.editor_mut().rollback(mark as usize);
    }

    /// Makes the actions after `mark` one undo step called `label`; false
    /// when there are none.
    pub fn combine(&mut self, mark: u32, label: &str) -> bool {
        self.0.editor_mut().combine(mark as usize, label)
    }

    /// A number for every item, in file order, that no other item of this
    /// score has: it stays with the item when items before it come or go, the
    /// file is sorted, or edits are undone. Files do not store it.
    pub fn keys(&self) -> Vec<f64> {
        let editor = self.0.editor();
        (0..self.0.items().len()).filter_map(|i| editor.id_at(i)).map(|id| id.0 as f64).collect()
    }

    /// The name of the step `undo` would revert, or `undefined`.
    #[wasm_bindgen(js_name = undoLabel)]
    pub fn undo_label(&self) -> Option<String> {
        self.0.editor().undo_label().map(str::to_owned)
    }

    /// The name of the step `redo` would do again, or `undefined`.
    #[wasm_bindgen(js_name = redoLabel)]
    pub fn redo_label(&self) -> Option<String> {
        self.0.editor().redo_label().map(str::to_owned)
    }
}

/// Whether `execute` knows the command of `line` with something selected or
/// without; its numbers are not checked.
#[wasm_bindgen(js_name = commandSupported)]
pub fn command_supported(line: &str) -> bool {
    score_edit::command::is_supported(line)
}

/// Whether `line` is a group or layout command (FLN, M, LJ …): it runs with
/// nothing selected and asks for an area or staves. Words that also act on
/// selected items (FLI, D) are not.
#[wasm_bindgen(js_name = groupCommand)]
pub fn group_command(line: &str) -> bool {
    score_edit::command::is_group(line)
}

/// WinScore's edit words for selected items as JSON, `[[word, [codes…],
/// meaning], …]`, e.g. `["NST", [1], "No stem (P5)"]`; a word with several
/// meanings comes once for each.
#[wasm_bindgen(js_name = editWords)]
pub fn edit_words() -> String {
    let rows: Vec<(&str, &[i32], &str)> = score_edit::command::item::entries().map(|e| (e.word, e.codes, e.meaning)).collect();
    serde_json::to_string(&rows).expect("words and numbers serialise")
}

/// P1, P2 (0, the staff is the caller's), P3, … that SCORE gives a new item
/// of creation word `word` (NOTE, REST, TREB, SLUR, TIE, BEAM, CRH, OVA,
/// KSIG+2, METER34, FER, BOX, …, any case), up to the last it sets;
/// `undefined` for other words.
#[wasm_bindgen(js_name = creationParams)]
pub fn creation_params(word: &str) -> Option<Vec<f32>> {
    let draft = score_edit::command::create::template(&word.to_ascii_uppercase())?.place(0.0, &[]);
    Some((1..=draft.len()).map(|n| draft.get(n)).collect())
}

/// SCORE's creation words that stand alone (without the numbered ones such as
/// METER34), each with its `creationParams`, as JSON:
/// `[["NOTE", [1, 0, 100, 1, 10, 0, 1]], …]`.
#[wasm_bindgen(js_name = creationWords)]
pub fn creation_words() -> String {
    let rows: Vec<(String, Vec<f32>)> = score_edit::command::create::words()
        .into_iter()
        .filter_map(|word| creation_params(&word).map(|params| (word, params)))
        .collect();
    serde_json::to_string(&rows).expect("words and numbers serialise")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn mozart() -> Score {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../assets/samples/mozart.mus");
        Score::new(&std::fs::read(path).unwrap()).unwrap_or_else(|_| panic!("mozart.mus opens"))
    }

    #[test]
    fn clicks_fall_back_to_the_nearest_reference_point() {
        let score = mozart();
        let far_from_ink = (33500.0, 28000.0);
        assert_eq!(score.item_at(far_from_ink.0, far_from_ink.1, 10.0, 100.0), None);
        assert!(score.item_at(far_from_ink.0, far_from_ink.1, 10.0, 60000.0).is_some());
    }

    #[test]
    fn a_drawn_box_selects_or_answers_a_group_command() {
        let mut score = mozart();
        score.draw_box(2000.0, 0.0, 32000.0, 56000.0).unwrap_or_else(|_| panic!("box"));
        assert!(score.selection().len() > 100);
        score.select(vec![]);
        score.execute("M").unwrap_or_else(|_| panic!("M"));
        let asks_area = score.prompt().unwrap();
        score.draw_box(2000.0, 0.0, 32000.0, 56000.0).unwrap_or_else(|_| panic!("box"));
        assert_ne!(score.prompt().unwrap(), asks_area);
    }

    #[test]
    fn layout_commands_ask_for_the_system_and_report_engine_messages() {
        let mut score = mozart();
        score.execute("LJ").unwrap_or_else(|_| panic!("LJ"));
        assert!(score.prompt().unwrap().contains("Lowest Staff"));
        let lj = score.execute("1 2").unwrap_or_else(|_| panic!("answer"));
        assert_eq!(score.prompt(), None);
        assert!(!lj.label.is_empty() || lj.message.is_some(), "{lj:?}");
        let lja = score.execute("LJA").unwrap_or_else(|_| panic!("LJA"));
        assert!(lja.label.is_empty() || lja.label == "LJA", "{lja:?}");
    }

    #[test]
    fn an_insertion_tool_adds_one_item_selected_as_one_undo_step() {
        let mut score = mozart();
        let count = score.0.file().items.len();
        let mut note = creation_params("note").unwrap();
        assert_eq!(note[..5], [1.0, 0.0, 100.0, 1.0, 10.0]);
        note[1..4].copy_from_slice(&[2.0, 42.5, 0.0]);
        let outcome = score.insert_item(note, "Insert note").unwrap_or_else(|_| panic!("insert"));
        assert_eq!(outcome.label, "Insert note");
        assert_eq!(score.0.file().items.len(), count + 1);
        let selected = score.selection();
        assert_eq!(selected.len(), 1);
        let item = score.0.item(ItemId(selected[0])).unwrap();
        assert_eq!([item.code() as f32, item.param(2), item.param(3), item.param(4)], [1.0, 2.0, 42.5, 0.0]);
        assert!(score.undo().is_some());
        assert_eq!(score.0.file().items.len(), count);
    }

    #[test]
    fn creation_words_give_their_defaults() {
        assert_eq!(creation_params("slur").unwrap()[..6], [5.0, 0.0, 100.0, 14.0, 14.0, 120.0]);
        assert_eq!(creation_params("KSIG-3").unwrap()[4], -3.0);
        assert_eq!(creation_params("treb").unwrap()[2], 2.0);
        assert!(creation_params("nonsense").is_none());
    }

    #[test]
    fn copied_items_paste_into_another_score() {
        let mut score = mozart();
        score.select(vec![2, 4]);
        let bytes = score.copy_selection();
        assert_eq!(MusFile::parse(&bytes).unwrap().items.len(), 2);
        let mut other = Score::empty();
        let pasted = other.paste_at(&bytes, 3.0, 20.0).unwrap_or_else(|_| panic!("paste"));
        assert_eq!(pasted.label, "Paste");
        assert_eq!(other.selection(), [0, 1]);
        let (staff, note) = (other.0.item(ItemId(0)).unwrap(), other.0.item(ItemId(1)).unwrap());
        assert_eq!([staff.param(2), staff.param(3)], [3.0, 20.0]);
        assert_eq!(note.param(4), score.0.item(ItemId(4)).unwrap().param(4));
        score.select(vec![]);
        assert!(score.copy_selection().is_empty());
    }

    #[test]
    fn values_for_several_items_are_one_step() {
        let mut score = mozart();
        let set = score.set_params_of(vec![12, 10, 12], vec![3, 3, 4], vec![50.0, 40.0, 5.0], "Place").unwrap_or_else(|_| panic!("set"));
        assert_eq!(set.label, "Set Place of 2 items");
        let place = |i: u32| score.item(i).map(|item| item.params()[2..4].to_vec()).unwrap();
        assert_eq!((place(12), place(10)[0]), (vec![50.0, 5.0], 40.0));
        assert_eq!(score.undo().as_deref(), Some("Set Place of 2 items"));
        assert_eq!(score.undo_label(), None);
    }

    #[test]
    fn groups_keep_the_order_of_keys_and_values() {
        assert_eq!(grouped([(7, 'a'), (2, 'b'), (7, 'c')].into_iter()), [(7, vec!['a', 'c']), (2, vec!['b'])]);
    }

    #[test]
    fn keys_follow_items_through_a_combined_step_and_its_rollback() {
        let mut score = mozart();
        let keys = score.keys();
        assert_eq!(keys.len(), score.item_count());
        let mark = score.mark();
        score.select(vec![2]);
        score.delete_selection().unwrap_or_else(|_| panic!("delete"));
        score.select(vec![10]);
        score.execute("R 5").unwrap_or_else(|_| panic!("R 5"));
        assert!(score.combine(mark, "Ask: tidy"));
        assert_eq!(score.undo_label().as_deref(), Some("Ask: tidy"));
        assert_eq!(score.keys()[10], keys[11]);
        score.rollback(mark);
        assert_eq!(score.keys(), keys);
        assert_eq!(score.undo_label(), None);
    }

    #[test]
    fn drags_follow_the_cursor_and_undo_in_one_step() {
        let mut score = mozart();
        score.select(vec![12]);
        let p3 = score.0.item(ItemId(12)).unwrap().param(3);
        score.drag_begin_at(5000.0, 5000.0);
        score.drag_to_point(5150.0, 5000.0, false);
        score.drag_to_point(5300.0, 5000.0, false);
        assert_eq!(score.drag_end(true).label, "Drag");
        assert!((score.0.item(ItemId(12)).unwrap().param(3) - (p3 + 2.0)).abs() < 0.01);
        assert_eq!(score.undo().as_deref(), Some("Drag"));
        assert_eq!(score.0.item(ItemId(12)).unwrap().param(3), p3);
        score.drag_begin_at(5000.0, 5000.0);
        score.drag_to_point(5300.0, 5000.0, false);
        assert_eq!(score.drag_end(false), Outcome::default());
        assert_eq!((score.0.item(ItemId(12)).unwrap().param(3), score.undo_label()), (p3, None));
    }
}

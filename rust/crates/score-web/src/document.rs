//! An open score: the editor that owns it (`score-edit`) and its last
//! rendering. The browser names items by their index in file order, which
//! is also what the display list's sources hold; the editor's stable ids
//! stay on this side.

use score_edit::{Change, EditError, Editor};
use score_format::{Item, MusError, MusFile};
use score_input::Motives;
use score_render::page::Paper;
use score_render::{codes, render, DisplayList, ItemId};

use crate::hit::{hit_test, At};

/// P1 of text items, whose characters follow the parameters.
pub const TEXT_CODE: i32 = codes::TEXT;

/// The page of `file` as the screen shows it, with staff numbers.
fn render_page(file: &MusFile) -> DisplayList {
    render(&score_render::Document::new(file))
}

/// Characters of a text item for the text field: Windows-1252, with
/// SCORE's spellings of accented and special characters (`<<e`, `?c`)
/// shown as the characters, which editing spells again.
pub fn decode_text(bytes: &[u8]) -> String {
    score_edit::text::decode(bytes)
}

/// A score open for editing: its items with selection and undo history, the
/// last rendering of its page, and what the input and the handles keep from
/// one call to the next.
///
/// Edits do not redraw the page: it shows the items as they were at the last
/// [`Document::render`] or [`Document::render_selection`].
#[derive(Debug, Clone)]
pub struct Document {
    editor: Editor,
    page: DisplayList,
    /// Motives of the music input, kept across lines as the engine keeps them.
    motives: Motives,
    /// The handle a drag holds, if any.
    pub(crate) grab: Option<crate::handles::Grab>,
}

impl Document {
    /// Opens the bytes of a `.mus` file; an error for damaged ones.
    pub fn open(bytes: &[u8]) -> Result<Self, MusError> {
        MusFile::parse(bytes).map(Self::new)
    }

    /// Opens `file` and renders it. Items get what the engine stores when it
    /// first draws the page (see [`Editor::new`]).
    pub fn new(file: MusFile) -> Self {
        let editor = Editor::new(file);
        let page = render_page(editor.file());
        Self { editor, page, motives: Motives::new(), grab: None }
    }

    /// The score as it is now, live positions of a drag included.
    pub fn file(&self) -> &MusFile {
        self.editor.file()
    }

    /// An empty page of the same score: this file's header width and trailer
    /// (program version, inches or metric), without items or undo history.
    pub fn blank(&self) -> Self {
        let file = self.file();
        Self::new(MusFile { width: file.width, items: Vec::new(), trailer: file.trailer.clone() })
    }

    /// The items in file order; `ItemId(i)` names the one at index i.
    pub fn items(&self) -> &[Item] {
        &self.file().items
    }

    /// The item at file position `index`, or `None` past the last.
    pub fn item(&self, index: ItemId) -> Option<&Item> {
        self.items().get(index.0 as usize)
    }

    /// The clef in force at item `index`: of the other clefs on its staff not
    /// right of it, the one with the greatest P3, the later in the file on a
    /// tie. `None` without one, or without an item `index`.
    pub fn clef_at(&self, index: ItemId) -> Option<ItemId> {
        let item = self.item(index)?;
        let (staff, x) = (item.param(2), item.param(3));
        let clefs = self.items().iter().enumerate().filter(|&(i, clef)| {
            i != index.0 as usize && clef.code() == codes::CLEF && clef.param(2) == staff && clef.param(3) <= x
        });
        let (i, _) = clefs.max_by(|(i, a), (j, b)| a.param(3).total_cmp(&b.param(3)).then(i.cmp(j)))?;
        Some(ItemId(i as u32))
    }

    /// The size of the paper the page is drawn on.
    pub fn paper(&self) -> Paper {
        score_render::Document::new(self.file()).page.paper
    }

    /// The last rendering, which edits since then do not show.
    pub fn page(&self) -> &DisplayList {
        &self.page
    }

    /// Draws every item again and gives the new page.
    pub fn render(&mut self) -> &DisplayList {
        self.page = render_page(self.editor.file());
        &self.page
    }

    /// Draws only the selected items again, for previews while they are
    /// dragged; a full render instead when a staff is among them, since
    /// everything on it moves along.
    ///
    /// # Preconditions
    /// The score has the items of the last rendering, in the same order.
    pub fn render_selection(&mut self) -> &DisplayList {
        let selected: Vec<usize> = self.selection().iter().map(|id| id.0 as usize).collect();
        let moves_staff = selected.iter().any(|&i| self.items().get(i).is_some_and(|item| item.code() == codes::STAFF));
        if moves_staff {
            return self.render();
        }
        crate::live::rerender(&mut self.page, self.editor.file(), &selected);
        &self.page
    }

    /// The item drawn at `at` or within `tolerance` page units of it in the
    /// last rendering (see [`hit_test`]).
    pub fn hit(&self, at: At, tolerance: f64) -> Option<ItemId> {
        hit_test(&self.page, at, tolerance)
    }

    /// The score as the bytes of a `.mus` file.
    pub fn save(&self) -> Vec<u8> {
        self.editor.save()
    }

    /// The motives that lines of music input defined so far.
    pub fn motives(&self) -> &Motives {
        &self.motives
    }

    /// Replaces the motives, once the line that defines them is in the score.
    pub fn set_motives(&mut self, motives: Motives) {
        self.motives = motives;
    }

    /// The editor that owns the items.
    pub fn editor(&self) -> &Editor {
        &self.editor
    }

    /// The same for changing the items; the page follows at the next render.
    pub fn editor_mut(&mut self) -> &mut Editor {
        &mut self.editor
    }

    /// The editor's id of the item at file position `index`; an error that
    /// names it, counted from 1, when there is no such item.
    pub fn id(&self, index: ItemId) -> Result<score_edit::ItemId, EditError> {
        self.editor.id_at(index.0 as usize).ok_or(EditError::NoSuchItem(index.0 as usize + 1))
    }

    /// Selects the items at `indices`, the primary one last; positions
    /// without an item are left out.
    pub fn select(&mut self, indices: &[ItemId]) {
        let ids: Vec<score_edit::ItemId> = indices.iter().filter_map(|&i| self.editor.id_at(i.0 as usize)).collect();
        self.editor.select(&ids);
    }

    /// The selection as file positions, in selection order.
    pub fn selection(&self) -> Vec<ItemId> {
        self.editor
            .selection()
            .iter()
            .filter_map(|&id| self.editor.index_of(id))
            .map(|i| ItemId(i as u32))
            .collect()
    }

    /// What a finished action is called in the undo history, or `None` if it
    /// changed nothing.
    pub fn label(&self, change: &Change) -> Option<String> {
        (!change.is_empty()).then(|| self.editor.undo_label().unwrap_or_default().to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn sample(name: &str) -> Vec<u8> {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
        std::fs::read(root.join("assets/samples").join(name)).unwrap()
    }

    #[test]
    fn unchanged_document_saves_identically() {
        let bytes = sample("carmen.mus");
        assert_eq!(Document::open(&bytes).unwrap().save(), bytes);
    }

    #[test]
    fn clicks_find_rendered_staves() {
        let doc = Document::open(&sample("carmen.mus")).unwrap();
        let staff = doc.page().shapes.iter().find(|s| s.source.is_some()).expect("carmen renders staves");
        let index = doc.hit(At::from(staff.paths[0][0]), 2.0).unwrap();
        assert_eq!(doc.item(index).unwrap().code(), 8);
    }

    #[test]
    fn the_clef_in_force_is_the_nearest_one_to_the_left_on_the_staff() {
        let doc = Document::open(&sample("mozart.mus")).unwrap();
        let (clef, note, staff) = (ItemId(3), ItemId(4), ItemId(2));
        assert_eq!([doc.item(clef).unwrap().code(), doc.item(note).unwrap().code()], [codes::CLEF, codes::NOTE]);
        assert_eq!(doc.clef_at(note), Some(clef));
        assert_eq!(doc.clef_at(staff), None);
        assert_eq!(doc.clef_at(ItemId(u32::MAX)), None);
    }

    #[test]
    fn selection_round_trips_through_file_positions() {
        let mut doc = Document::open(&sample("mozart.mus")).unwrap();
        doc.select(&[ItemId(7), ItemId(2)]);
        assert_eq!(doc.selection(), vec![ItemId(7), ItemId(2)]);
        let change = doc.editor_mut().move_selection(1.0, 0.0).unwrap();
        assert_eq!(doc.label(&change).as_deref(), Some("Move"));
        assert_eq!(doc.item(ItemId(2)).unwrap().param(3), 1.0);
        doc.editor_mut().undo().unwrap();
        assert_eq!(doc.item(ItemId(2)).unwrap().param(3), 0.0);
    }

    #[test]
    fn a_dragged_staff_takes_what_stands_on_it_along() {
        let mut doc = Document::open(&sample("mozart.mus")).unwrap();
        doc.select(&[ItemId(2)]);
        assert_eq!(doc.items()[2].code(), codes::STAFF);
        doc.editor_mut().move_selection(0.0, 4.0).unwrap();
        let preview = doc.render_selection().clone();
        assert_eq!(&preview, doc.render());
    }

    #[test]
    fn empty_document_renders_and_takes_input() {
        let mut doc = Document::new(MusFile::empty());
        assert!(doc.items().is_empty());
        assert!(doc.render().shapes.iter().all(|s| s.source.is_none()));
        let line = crate::InputLine::new(["C4/D/E/F;", "4/4/4/4;", ";", ";", ";"].map(str::to_owned).to_vec(), 1, 2.0, 200.0)
            .unwrap_or_else(|_| panic!("five passes"));
        let items = crate::input::line_items(doc.file(), &line, &mut Motives::new()).unwrap();
        assert_eq!(items[0].code(), codes::STAFF);
        assert_eq!(MusFile::parse(&doc.save()).unwrap(), MusFile::empty());
    }

    #[test]
    fn a_blank_page_keeps_the_file_format() {
        let doc = Document::open(&sample("mozart.mus")).unwrap();
        let blank = doc.blank();
        assert!(blank.items().is_empty());
        assert_eq!((blank.file().width, &blank.file().trailer), (doc.file().width, &doc.file().trailer));
        assert!(blank.editor().undo_label().is_none());
        assert_eq!(MusFile::parse(&blank.save()).unwrap(), *blank.file());
    }

    #[test]
    fn decodes_windows_1252() {
        assert_eq!(decode_text(b"\xa9 B. \x96 x"), "© B. – x");
    }

    #[test]
    fn decodes_spellings() {
        assert_eq!(decode_text(b"_00Caf<<e ?c S%%ohne"), "_00Café © Söhne");
    }
}

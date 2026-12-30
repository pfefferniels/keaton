//! The editing API for the browser shell: an open score, its selection,
//! commands, drags and undo.

use std::collections::HashSet;

use score_format::{Item, MusError, MusFile};
use score_layout::{Command as LayoutCommand, Options, StaffRange};
use score_render::staff::Staff;
use score_render::Document as RenderDocument;

use crate::clipboard::{self, Placement};
use crate::command::moves::{shift, Axis};
use crate::command::Run;
use crate::document::{Document, Edit, ItemId, Transaction};
use crate::drag::{self, Axes, Constraint, Ends, PagePoint};
use crate::error::EditError;
use crate::group::{self, Pending, Region};
use crate::history::{History, Step};
use crate::params::{Draft, MAX_PARAM};
use crate::pick;
use crate::session::Session;
use crate::text::Centring;
use crate::transpose::Transposition;

/// P1 of library symbols.
const SYMBOL_CODE: f32 = 9.0;
/// Symbols below this number are the music font's (clefs, accidentals, heads, articulations).
const MUSIC_FONT_SYMBOLS: i32 = 50;

/// What an action did to the items, and the selection after it. Each list of
/// ids is in the order the items were first made; an item both made and removed
/// by the action is in none. The default is no change and an empty selection.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Change {
    /// Items there now that were not there before.
    pub inserted: Vec<ItemId>,
    /// Items there before that are gone.
    pub removed: Vec<ItemId>,
    /// Items whose content was replaced, or that moved in the file order.
    pub modified: Vec<ItemId>,
    /// The selected items, in the order they were selected.
    pub selection: Vec<ItemId>,
    /// What the engine would report, such as a layout it gave up on midway.
    pub message: Option<String>,
}

impl Change {
    /// What `edits`, given in the order they were made, did to the items, with
    /// `selection` after them.
    fn new(edits: &[Edit], selection: &[ItemId]) -> Self {
        let mut by_id: Vec<&Edit> = edits.iter().collect();
        by_id.sort_by_key(|edit| edit.id());
        let mut change = Change { selection: selection.to_vec(), ..Change::default() };
        for touching in by_id.chunk_by(|a, b| a.id() == b.id()) {
            let existed = !matches!(touching.first(), Some(Edit::Insert { .. }));
            let exists = !matches!(touching.last(), Some(Edit::Remove { .. }));
            let id = touching[0].id();
            match (existed, exists) {
                (false, true) => change.inserted.push(id),
                (true, false) => change.removed.push(id),
                (true, true) => change.modified.push(id),
                (false, false) => {}
            }
        }
        change
    }

    /// What taking back `edits` does to the items, with `selection` after it.
    fn undoing(edits: &[Edit], selection: &[ItemId]) -> Self {
        let made = Self::new(edits, selection);
        Change { inserted: made.removed, removed: made.inserted, ..made }
    }

    /// Whether no item was touched; the selection may still have changed.
    pub fn is_empty(&self) -> bool {
        self.inserted.is_empty() && self.removed.is_empty() && self.modified.is_empty()
    }
}

/// One dragged item as it was when the drag began, with its staff.
#[derive(Debug, Clone, PartialEq)]
struct Dragged {
    /// Where the item is in the file, whose order a drag leaves alone.
    index: usize,
    start: Item,
    staff: Staff,
}

/// A drag in progress.
#[derive(Debug, Clone, PartialEq)]
struct Drag {
    items: Vec<Dragged>,
    /// Where the cursor took hold of the selection.
    grab: PagePoint,
    ends: Ends,
    constraint: Constraint,
}

/// One item's parameters being set live, as a handle on it is dragged.
#[derive(Debug, Clone, PartialEq)]
struct Adjust {
    id: ItemId,
    start: Item,
}

/// An open score with its selection, its undo history and at most one live
/// drag or adjustment.
///
/// Every action first takes back a drag or adjustment still going on, then
/// runs as one undo step and returns what changed; an action that is refused
/// changes nothing, and one that changes no item makes no step. Each action
/// works through the whole score at least once.
#[derive(Debug, Clone)]
pub struct Editor {
    doc: Document,
    session: Session,
    history: History,
    drag: Option<Drag>,
    adjust: Option<Adjust>,
}

impl Editor {
    /// Opens `file` with nothing selected and nothing to undo. Items get what the
    /// engine stores when it first draws the page: text lengths (P13) and the
    /// centres of centred rests (P9).
    pub fn new(file: MusFile) -> Self {
        let mut doc = Document::new(file);
        let mut session = Session::default();
        let mut tx = Transaction::new(&mut doc);
        Run { session: &mut session, tx: &mut tx }.refresh_drawn();
        tx.commit();
        Self { doc, session, history: History::default(), drag: None, adjust: None }
    }

    /// Opens the `.mus` file `bytes` as [`Editor::new`] does; an error if they are
    /// not one ([`MusFile::parse`]).
    pub fn open(bytes: &[u8]) -> Result<Self, MusError> {
        MusFile::parse(bytes).map(Self::new)
    }

    /// The score as the bytes of a `.mus` file.
    pub fn save(&self) -> Vec<u8> {
        self.doc.file().to_bytes()
    }

    /// The items in file order; `score_render::ItemId(i)` is the item at index i.
    pub fn file(&self) -> &MusFile {
        self.doc.file()
    }

    /// The score with the ids of its items.
    pub fn document(&self) -> &Document {
        &self.doc
    }

    /// The id of the item at `index` in file order, or `None` past the last.
    pub fn id_at(&self, index: usize) -> Option<ItemId> {
        self.doc.id_at(index)
    }

    /// Where item `id` is in file order, which is its `score_render::ItemId`, or
    /// `None` if it is not there. Linear in the number of items.
    pub fn index_of(&self, id: ItemId) -> Option<usize> {
        self.doc.index_of(id)
    }

    /// Item `id`, or `None` if it is not there. Linear in the number of items.
    pub fn item(&self, id: ItemId) -> Option<&Item> {
        self.doc.item(id)
    }

    // -- selection ----------------------------------------------------------

    /// The selected items, in the order they were selected.
    pub fn selection(&self) -> &[ItemId] {
        self.session.selection()
    }

    /// Selects `ids` in that order, as clicking an item puts it into edit mode.
    /// Unknown ids are ignored. Proportional to `ids` times the number of items.
    pub fn select(&mut self, ids: &[ItemId]) {
        self.cancel_drag();
        self.session.select(&self.doc, ids);
    }

    /// Selects `id` as well. The selected items count as selected anew: what AB
    /// takes back is what changes from now on.
    pub fn add_to_selection(&mut self, id: ItemId) {
        let mut ids = self.selection().to_vec();
        ids.push(id);
        self.select(&ids);
    }

    /// Leaves edit mode.
    pub fn clear_selection(&mut self) {
        self.cancel_drag();
        self.session.clear();
    }

    /// Selects every item of an area, in file order, instead of what is selected:
    /// staves `region.bottom..=region.top`, P3 between `left` and `right`, the
    /// given codes.
    pub fn select_region(&mut self, region: &Region) {
        self.cancel_drag();
        let mut tx = Transaction::new(&mut self.doc);
        Run { session: &mut self.session, tx: &mut tx }.select_region(region);
    }

    /// A box drawn on the page (opposite corners in engine units), read as
    /// WinScore reads a mouse-drawn area ([`Region::from_page_box`]): it answers a
    /// group command waiting for its area or destination, and otherwise selects
    /// the items inside. Refused as the waiting command refuses its answer.
    pub fn draw_box(&mut self, x0: f64, y0: f64, x1: f64, y1: f64) -> Result<Change, EditError> {
        self.answer("Box", |run| run.draw_box((x0, y0), (x1, y1)))
    }

    /// The question a group command is waiting to have answered by the next
    /// line given to [`Editor::execute`], or `None` when none is waiting.
    pub fn prompt(&self) -> Option<&'static str> {
        self.session.pending.as_ref().map(Pending::prompt)
    }

    /// The item WinScore's click at page point (`x`, `y`) would select: the
    /// one whose reference point (P3, P4 and a per-code offset) is nearest,
    /// within `radius` engine units if given. `None` when there is none.
    pub fn pick_at(&self, x: f64, y: f64, radius: Option<f64>) -> Option<ItemId> {
        let staves = RenderDocument::new(self.doc.file()).staves;
        let items = self.doc.file().items.iter().map(|item| (item, staves.get(item.staff())));
        pick::nearest(items, PagePoint { x, y }, radius).and_then(|i| self.doc.id_at(i))
    }

    /// Selects and returns what a click at (`x`, `y`) means: the item whose
    /// drawn outline the shell found under the cursor, or else the nearest
    /// reference point within `radius` engine units; nothing found clears the
    /// selection.
    pub fn select_at(&mut self, x: f64, y: f64, outline_hit: Option<ItemId>, radius: f64) -> Option<ItemId> {
        let picked = outline_hit.filter(|&id| self.doc.contains(id)).or_else(|| self.pick_at(x, y, Some(radius)));
        self.select(picked.as_slice());
        picked
    }

    // -- actions, one undo step each -----------------------------------------

    /// Runs `action` as one undoable step; on error nothing changes.
    fn act(
        &mut self,
        label: &str,
        action: impl FnOnce(&mut Run<'_, '_>) -> Result<(), EditError>,
    ) -> Result<Change, EditError> {
        self.cancel_drag();
        let mut session = self.session.clone();
        let mut tx = Transaction::new(&mut self.doc);
        let mut run = Run { session: &mut session, tx: &mut tx };
        action(&mut run)?;
        run.refresh_drawn();
        let edits = tx.commit();
        let message = session.message.take();
        let before = std::mem::replace(&mut self.session, session);
        let change = Change { message, ..Change::new(&edits, self.session.selection()) };
        if !edits.is_empty() {
            self.history.record(Step {
                label: label.to_owned(),
                edits,
                selection_before: before.selection().to_vec(),
                selection_after: self.session.selection().to_vec(),
            });
        }
        Ok(change)
    }

    /// Executes a SCORE command line as typed or sent by a WinScore menu, e.g.
    /// `R 5`, `600 5`, `FLI`, `DE`, `NOTE 1 50`, `TREB`. The undo step is named
    /// after the line. A blank line does nothing.
    ///
    /// While a command is waiting ([`Editor::prompt`]), the line is its answer: a
    /// blank one gives the command up, a refused one leaves it waiting. Otherwise a
    /// line is refused as [`EditError`] says: a word that is not known, that needs
    /// a selection or none, that does not apply to the selected items, or whose
    /// numbers are missing or wrong.
    pub fn execute(&mut self, line: &str) -> Result<Change, EditError> {
        self.answer(line.trim(), |run| run.line(line))
    }

    /// An action that may start or answer a command's dialogue; `said` is the line
    /// or answer itself. The undo step is named after the whole dialogue so far
    /// ("LJ 1 2", "M 1 0 0 0 2").
    fn answer(
        &mut self,
        said: &str,
        action: impl FnOnce(&mut Run<'_, '_>) -> Result<(), EditError>,
    ) -> Result<Change, EditError> {
        let label = match self.session.dialogue.as_deref().filter(|_| self.session.pending.is_some()) {
            Some(so_far) => format!("{so_far} {said}"),
            None => said.to_owned(),
        };
        let change = self.act(&label, action)?;
        self.session.dialogue = self.session.pending.is_some().then_some(label);
        Ok(change)
    }

    /// Sets parameter `n` (1-based) of any item, selected or not. Refused as
    /// [`Editor::set_params_of`] refuses it.
    pub fn set_param(&mut self, id: ItemId, n: usize, value: f32) -> Result<Change, EditError> {
        self.set_params(id, &[(n, value)], "parameter")
    }

    /// Sets several parameters of item `id`, in the order given, as one undo
    /// step named after `what` they are ("Set Pitch"). Refused as
    /// [`Editor::set_params_of`] refuses it.
    pub fn set_params(&mut self, id: ItemId, values: &[(usize, f32)], what: &str) -> Result<Change, EditError> {
        self.set_params_of(&[(id, values.to_vec())], what)
    }

    /// Sets parameters of several items, each with values of its own, as one
    /// undo step: a setting changed for a whole selection. Each item comes
    /// once. The step is named after `what` the parameters are, and how many
    /// items there are when more than one ("Set Value of 12 items").
    ///
    /// Refused with [`EditError::NoSuchParam`] for a number outside 1 to
    /// [`MAX_PARAM`] and with [`EditError::NoSuchId`] for an unknown item.
    /// Proportional to `edits` times the number of items.
    pub fn set_params_of(&mut self, edits: &[(ItemId, Vec<(usize, f32)>)], what: &str) -> Result<Change, EditError> {
        let mut stored = Vec::with_capacity(edits.len());
        for (id, values) in edits {
            if let Some(&(n, _)) = values.iter().find(|(n, _)| !(1..=MAX_PARAM).contains(n)) {
                return Err(EditError::NoSuchParam(n as f32));
            }
            let index = self.doc.index_of(*id).ok_or(EditError::NoSuchId(*id))?;
            let mut draft = Draft::of(&self.doc.file().items[index]);
            values.iter().for_each(|&(n, value)| draft.set(n, value));
            stored.push((index, draft.to_item()));
        }
        let label = match edits.len() {
            1 => format!("Set {what}"),
            count => format!("Set {what} of {count} items"),
        };
        self.act(&label, |run| {
            stored.into_iter().for_each(|(index, item)| run.tx.replace_at(index, item));
            Ok(())
        })
    }

    /// Moves the selection by `dp3` P3 spaces and `dp4` scale steps,
    /// right ends included (arrow keys: 1; Page Up/Down: 4; Home/End: 10).
    pub fn move_selection(&mut self, dp3: f32, dp4: f32) -> Result<Change, EditError> {
        self.act("Move", |run| {
            run.rewrite_selected(|draft| {
                shift(draft, Axis::Horizontal, f64::from(dp3));
                shift(draft, Axis::Vertical, f64::from(dp4));
            });
            Ok(())
        })
    }

    /// Moves the selection `delta` staves up (WinScore's `[` and `]`: P2 ± 1).
    pub fn move_staff(&mut self, delta: i32) -> Result<Change, EditError> {
        self.act("Move to staff", |run| {
            run.rewrite_selected(|draft| draft.add(2, delta as f32));
            Ok(())
        })
    }

    /// Deletes the selection and leaves edit mode (UND brings it back). With
    /// nothing selected nothing happens.
    pub fn delete_selection(&mut self) -> Result<Change, EditError> {
        self.act("Delete", |run| run.delete_selected(None))
    }

    /// New characters for text item `id` (WinScore's Edit Text). Without a
    /// font code of their own they keep the item's font; P12 and P13 follow.
    /// Refused for an unknown item and one that is not text.
    pub fn set_text(&mut self, id: ItemId, text: &str) -> Result<Change, EditError> {
        self.act("Edit text", |run| run.set_text(id, &crate::text::encode(text)))
    }

    /// New text items as quick entry `"text" p2 p3 …` makes them, the last one
    /// selected: `params` are P2, P3, … (0 keeps the default), `/` divides the
    /// text into items.
    pub fn insert_text(&mut self, text: &str, params: &[f32]) -> Result<Change, EditError> {
        let rest: Vec<String> = params.iter().map(f32::to_string).collect();
        self.act("Text", |run| {
            run.session.clear();
            run.enter_text(&crate::text::encode(text), &rest.join(" "))
        })
    }

    /// One text item typed on the page, `/` and all, on `staff` at P3 and P4,
    /// selected; it starts there, or is centred as `centring` says.
    pub fn type_text(&mut self, text: &str, staff: f32, p3: f32, p4: f32, centring: Option<Centring>) -> Result<Change, EditError> {
        self.act("Text", |run| {
            run.session.clear();
            run.type_text(&crate::text::encode(text), &[staff, p3, p4]);
            centring.map_or(Ok(()), |centring| run.centre_typed(centring))
        })
    }

    /// The font a new text gets without a font code of its own: the one the
    /// text entered last ended in.
    pub fn text_font(&self) -> u8 {
        self.session.text_font
    }

    /// A code-9 item showing library symbol `number` (see
    /// [`crate::symbols::library_symbols`]) on `staff` at P3 and P4, selected, at
    /// the size it has in music.
    pub fn insert_symbol(&mut self, number: i32, staff: f32, p3: f32, p4: f32) -> Result<Change, EditError> {
        // The music font's symbols are stored at four times the size they have in music:
        // a quarter size, as SCORE's own words give them (FER, STAC …).
        let size = if (0..MUSIC_FONT_SYMBOLS).contains(&number) { 0.25 } else { 0.0 };
        let item = Draft::new(&[SYMBOL_CODE, staff, p3, p4, number as f32, size]).to_item();
        self.act("Symbol", |run| {
            run.session.clear();
            run.append_items(vec![item])
        })
    }

    /// One new item with parameters P1, P2, … (`params`), as an insertion
    /// tool places it with the mouse, selected; the undo step is called `label`.
    /// The parameters are not checked.
    pub fn insert_item(&mut self, params: &[f32], label: &str) -> Result<Change, EditError> {
        let item = Draft::new(params).to_item();
        self.act(label, |run| {
            run.session.clear();
            run.append_items(vec![item])
        })
    }

    /// TR: transposes the staves and positions of `region` with the values
    /// of WinScore's Transpose Setup dialog. Refused with
    /// [`EditError::NotImplemented`] for what [`crate::transpose::transpose`] does
    /// not do.
    pub fn transpose(&mut self, region: &Region, how: &Transposition) -> Result<Change, EditError> {
        self.act("Transpose", |run| run.transpose(region, how))
    }

    /// LI, J or LJ on the system `range` (score-layout). The x range of
    /// `options.source_box` limits J; LI and LJ line up whole staves. When
    /// the engine would give up midway, the change keeps what it leaves and
    /// [`Change::message`] says why.
    pub fn lay_out(&mut self, command: LayoutCommand, range: StaffRange, options: &Options) -> Result<Change, EditError> {
        self.act(group::LayoutCommand::system_word(command), |run| {
            run.lay_out(command, range, options);
            Ok(())
        })
    }

    /// LJA: LJ on all staves with notes or rests.
    pub fn lay_out_all(&mut self) -> Result<Change, EditError> {
        self.act("LJA", |run| {
            run.lay_out_all();
            Ok(())
        })
    }

    /// Appends `items` (from the music input passes, say) in that order and
    /// selects them.
    pub fn insert_items(&mut self, items: Vec<Item>) -> Result<Change, EditError> {
        self.act("Insert", |run| run.append_items(items))
    }

    // -- copy and paste -------------------------------------------------------

    /// The selected items in file order, kept for PST: what the shell puts
    /// on its clipboard.
    pub fn copy_selection(&mut self) -> Vec<Item> {
        let items = self.selected_items();
        self.session.clipboard = items.clone();
        items
    }

    /// Copies the selection as [`Editor::copy_selection`] does and deletes it (UND
    /// brings it back as well).
    pub fn cut_selection(&mut self) -> Result<Change, EditError> {
        let items = self.selected_items();
        self.act("Cut", |run| {
            run.session.clipboard = items;
            run.delete_selected(None)
        })
    }

    /// Copies of `items` (from [`Editor::copy_selection`], of this score or
    /// another) at `place`, appended in the same order and selected; where they
    /// would lie exactly on the same items, they move [`clipboard::STEP`] P3 spaces
    /// to the right. Without `items` nothing happens and the selection stays.
    pub fn paste(&mut self, items: &[Item], place: Placement) -> Result<Change, EditError> {
        self.insert_copies("Paste", items, place)
    }

    /// Copies of the selection, [`clipboard::STEP`] P3 spaces to the right (or
    /// further, past earlier copies), selected; the clipboard stays as it is.
    pub fn duplicate_selection(&mut self) -> Result<Change, EditError> {
        self.insert_copies("Duplicate", &self.selected_items(), Placement::InPlace)
    }

    /// Appends copies of `items` at `place` and selects them, as the undo step
    /// `label`; without `items` nothing happens.
    fn insert_copies(&mut self, label: &str, items: &[Item], place: Placement) -> Result<Change, EditError> {
        if items.is_empty() {
            return Ok(Change { selection: self.selection().to_vec(), ..Change::default() });
        }
        let copies = clipboard::placed(items, place, &self.doc.file().items);
        self.act(label, |run| run.append_items(copies))
    }

    /// The selected items in file order.
    fn selected_items(&self) -> Vec<Item> {
        let selected: HashSet<&ItemId> = self.selection().iter().collect();
        self.doc.entries().filter(|(id, _)| selected.contains(id)).map(|(_, item)| item.clone()).collect()
    }

    // -- dragging -------------------------------------------------------------

    /// Starts dragging the selection, taken hold of at page point (`x`, `y`)
    /// (engine units, origin at the paper's bottom-left corner, y up). LFT or
    /// RGT before it make the drag move only that end of a two-point item. A drag
    /// or adjustment that is going on is taken back first.
    pub fn drag_begin_at(&mut self, x: f64, y: f64) {
        self.cancel_drag();
        let staves = RenderDocument::new(self.doc.file()).staves;
        let items = self
            .selection()
            .iter()
            .filter_map(|&id| self.doc.index_of(id))
            .map(|index| {
                let start = self.doc.file().items[index].clone();
                let staff = staves.get(start.staff());
                Dragged { index, start, staff }
            })
            .collect();
        let grab = PagePoint { x, y };
        self.drag = Some(Drag { items, grab, ends: self.session.drag_ends(), constraint: Constraint::default() });
    }

    /// Moves the selection with the cursor at page point (`x`, `y`), keeping
    /// the grab offset; P3 and P4 come out as the engine computes them (P4 in
    /// whole steps for notes, rests, clefs, keys and meters, right ends along).
    /// `constrain` (Shift) locks the move to the first dominant axis after
    /// WinScore's rule. No undo step until [`Editor::drag_end`].
    ///
    /// The default change when no drag is going on or the constrained move does
    /// not count yet.
    pub fn drag_to_point(&mut self, x: f64, y: f64, constrain: bool) -> Change {
        let Some(drag) = &mut self.drag else { return Change::default() };
        let point = PagePoint { x, y };
        let axes = if constrain { drag.constraint.admit(point) } else { Some(Axes::Both) };
        let Some(axes) = axes else { return Change::default() };
        let (dx, dy) = (point.x - drag.grab.x, point.y - drag.grab.y);
        let edits: Vec<Edit> = drag
            .items
            .iter()
            .filter_map(|item| {
                let moved = drag::dragged(&Draft::of(&item.start), &item.staff, drag.ends, dx, dy, axes);
                replacement(&self.doc, item.index, moved.to_item())
            })
            .collect();
        self.doc.apply_all(&edits);
        Change::new(&edits, self.selection())
    }

    /// Ends a drag: `commit` keeps the new positions as one undo step, otherwise
    /// the items return to where they were. The default change when no drag is
    /// going on.
    pub fn drag_end(&mut self, commit: bool) -> Change {
        let Some(drag) = self.drag.take() else { return Change::default() };
        let moved: Vec<(usize, Item)> = drag.items.iter().map(|d| (d.index, self.doc.file().items[d.index].clone())).collect();
        let back: Vec<Edit> = drag.items.into_iter().filter_map(|d| replacement(&self.doc, d.index, d.start)).collect();
        self.doc.apply_all(&back);
        if !commit {
            return Change::new(&back, self.selection());
        }
        self.act("Drag", |run| {
            moved.into_iter().for_each(|(index, item)| run.tx.replace_at(index, item));
            Ok(())
        })
        .unwrap_or_default()
    }

    /// Takes back a drag or adjustment that is going on.
    pub fn cancel_drag(&mut self) {
        if self.drag.is_some() {
            self.drag_end(false);
        }
        if self.adjust.is_some() {
            self.adjust_end(false, "");
        }
    }

    // -- adjusting one item ---------------------------------------------------

    /// Starts setting parameters of item `id` live, as a handle on it is
    /// dragged; [`Editor::adjust_to`] sets them without an undo step. Refused with
    /// [`EditError::NoSuchId`] for an unknown item.
    pub fn adjust_begin(&mut self, id: ItemId) -> Result<(), EditError> {
        self.cancel_drag();
        let start = self.doc.item(id).ok_or(EditError::NoSuchId(id))?.clone();
        self.adjust = Some(Adjust { id, start });
        Ok(())
    }

    /// The item being adjusted as it was when [`Editor::adjust_begin`] took hold
    /// of it; `None` when none is.
    pub fn adjust_start(&self) -> Option<(ItemId, &Item)> {
        self.adjust.as_ref().map(|a| (a.id, &a.start))
    }

    /// Gives the item being adjusted its starting parameters with `values` set;
    /// numbers outside 1 to [`MAX_PARAM`] are passed over. The default change when
    /// no item is being adjusted.
    pub fn adjust_to(&mut self, values: &[(usize, f32)]) -> Change {
        let Some(adjust) = &self.adjust else { return Change::default() };
        let mut draft = Draft::of(&adjust.start);
        values.iter().filter(|(n, _)| (1..=MAX_PARAM).contains(n)).for_each(|&(n, value)| draft.set(n, value));
        let index = self.doc.index_of(adjust.id);
        let edits: Vec<Edit> = index.and_then(|index| replacement(&self.doc, index, draft.to_item())).into_iter().collect();
        self.doc.apply_all(&edits);
        Change::new(&edits, self.selection())
    }

    /// Ends an adjustment: `commit` keeps the parameters as one undo step
    /// called `label`, otherwise the item gets its starting ones back. The default
    /// change when no item is being adjusted.
    pub fn adjust_end(&mut self, commit: bool, label: &str) -> Change {
        let Some(adjust) = self.adjust.take() else { return Change::default() };
        let Some(index) = self.doc.index_of(adjust.id) else { return Change::default() };
        let adjusted = self.doc.file().items[index].clone();
        let back: Vec<Edit> = replacement(&self.doc, index, adjust.start).into_iter().collect();
        self.doc.apply_all(&back);
        if !commit {
            return Change::new(&back, self.selection());
        }
        self.act(label, |run| {
            run.tx.replace_at(index, adjusted);
            Ok(())
        })
        .unwrap_or_default()
    }

    // -- undo -----------------------------------------------------------------

    /// Takes back the last step and selects what was selected before it; `None`
    /// when there is none.
    pub fn undo(&mut self) -> Option<Change> {
        self.cancel_drag();
        let step = self.history.undo()?;
        self.doc.revert_all(&step.edits);
        self.session.select(&self.doc, &step.selection_before);
        Some(Change::undoing(&step.edits, self.session.selection()))
    }

    /// Makes the step undone last again and selects what was selected after it;
    /// `None` when there is none.
    pub fn redo(&mut self) -> Option<Change> {
        self.cancel_drag();
        let step = self.history.redo()?;
        self.doc.apply_all(&step.edits);
        self.session.select(&self.doc, &step.selection_after);
        Some(Change::new(&step.edits, self.session.selection()))
    }

    /// A point in the history: the actions after it can be taken back with
    /// [`Editor::rollback`] or made one step with [`Editor::combine`], so a
    /// command made of several actions is one undo step and can be done
    /// again with other values.
    pub fn mark(&self) -> usize {
        self.history.depth()
    }

    /// Takes back the steps after `mark`, selects what was selected before them,
    /// and forgets them: they cannot be redone.
    pub fn rollback(&mut self, mark: usize) -> Change {
        self.cancel_drag();
        let Some(step) = self.history.discard(mark) else { return Change::new(&[], self.selection()) };
        self.doc.revert_all(&step.edits);
        self.session.select(&self.doc, &step.selection_before);
        Change::undoing(&step.edits, self.selection())
    }

    /// Makes the steps after `mark` one undo step called `label`; false when
    /// there are none.
    pub fn combine(&mut self, mark: usize, label: &str) -> bool {
        self.history.combine(mark, label)
    }

    /// Whether [`Editor::undo`] has a step to take back.
    pub fn can_undo(&self) -> bool {
        self.history.undo_label().is_some()
    }

    /// Whether [`Editor::redo`] has a step to make again.
    pub fn can_redo(&self) -> bool {
        self.history.redo_label().is_some()
    }

    /// The command or action the next undo takes back, e.g. "R 5" or "Drag".
    pub fn undo_label(&self) -> Option<&str> {
        self.history.undo_label()
    }

    /// The command or action the next redo makes again.
    pub fn redo_label(&self) -> Option<&str> {
        self.history.redo_label()
    }
}

/// The edit that gives the item at `index`, which exists, the content `after`;
/// `None` if that changes nothing.
fn replacement(doc: &Document, index: usize, after: Item) -> Option<Edit> {
    let before = &doc.file().items[index];
    (*before != after).then(|| Edit::Replace { index, id: doc.ids()[index], before: before.clone(), after })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changes_compare_the_items_before_and_after() {
        let item = |n: f32| Item::from_values(&[1.0, 1.0, n]);
        let insert = |id: u64| Edit::Insert { index: 0, id: ItemId(id), item: item(0.0) };
        let remove = |id: u64| Edit::Remove { index: 0, id: ItemId(id), item: item(0.0) };
        let replace = Edit::Replace { index: 0, id: ItemId(5), before: item(0.0), after: item(1.0) };
        let edits = [insert(9), remove(9), replace, remove(4), insert(4), insert(8), remove(3)];
        let change = Change::new(&edits, &[ItemId(8)]);
        assert_eq!((&change.inserted[..], &change.removed[..], &change.modified[..]), (&[ItemId(8)][..], &[ItemId(3)][..], &[ItemId(4), ItemId(5)][..]));
        let undone = Change::undoing(&edits, &[]);
        assert_eq!((undone.inserted, undone.removed), (change.removed, change.inserted));
    }

    #[test]
    fn moves_without_a_drag_or_adjustment_do_nothing() {
        let mut editor = Editor::new(MusFile::empty());
        assert_eq!(editor.drag_to_point(1.0, 1.0, false), Change::default());
        assert_eq!((editor.drag_end(true), editor.adjust_to(&[(3, 1.0)]), editor.adjust_end(true, "Set")), Default::default());
        assert_eq!(editor.adjust_begin(ItemId(0)), Err(EditError::NoSuchId(ItemId(0))));
    }
}

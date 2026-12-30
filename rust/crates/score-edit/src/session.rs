//! What the editor remembers between commands besides the items: the
//! selection (WinScore's edit mode), the selected items as they were when
//! selected (for AB and C), the item last edited or entered, the move
//! increments and the deleted items UND can bring back.

use std::collections::HashSet;

use score_format::Item;

use crate::command::moves::Increments;
use crate::document::{Document, ItemId};
use crate::drag::Ends;
use crate::group::Pending;
use crate::transpose::Leftover;

/// The ids in their first-seen order, without repeats.
fn unique(ids: impl Iterator<Item = ItemId>) -> Vec<ItemId> {
    let mut seen = HashSet::new();
    ids.filter(|&id| seen.insert(id)).collect()
}

/// An item removed by DE, with where it was: `index` counts in the file as it
/// was just before this item went, after the earlier ones of its batch.
#[derive(Debug, Clone, PartialEq)]
pub struct Deleted {
    pub index: usize,
    pub id: ItemId,
    pub item: Item,
}

/// The editor's memory between commands. An action works on a copy, which
/// replaces the session when the action succeeds.
#[derive(Debug, Clone, PartialEq)]
pub struct Session {
    /// The items in edit mode, in the order they were selected, without repeats.
    selection: Vec<ItemId>,
    /// The selected items as they were when selected, in the same order.
    originals: Vec<(ItemId, Item)>,
    /// The item last edited or entered; it may be gone.
    current: Option<ItemId>,
    /// The distances the move words repeat.
    pub increments: Increments,
    /// One batch for each deletion, latest last.
    deleted: Vec<Vec<Deleted>>,
    /// What a drag moves (LFT, RGT); back to the whole item when edit mode ends.
    drag_ends: Ends,
    /// Parameters remembered by PS, latest last.
    saved: Vec<(usize, f32)>,
    /// The font (0 to 99) in effect at the end of the text entered last.
    pub text_font: u8,
    /// The P3 CT centred on last (CT alone reuses it).
    pub centre_at: Option<f32>,
    /// The P3 JR justified to last.
    pub right_at: Option<f32>,
    /// The left and right P3 J justified between last.
    pub justify_between: Option<(f32, f32)>,
    /// A group command waiting for its next line.
    pub pending: Option<Pending>,
    /// Items copied or cut for pasting (copy, cut, IF … THEN CUT), pasted by PST.
    pub clipboard: Vec<Item>,
    /// The parameter the slider buttons (PCHNGn) change; QPn chooses it.
    pub slider_param: usize,
    /// What one TR leaves for the next.
    pub transposition: Leftover,
    /// A message the engine would show for the last action.
    pub message: Option<String>,
    /// What was said so far in a pending command's dialogue.
    pub dialogue: Option<String>,
}

/// The slider changes P2 until QPn chooses another parameter.
const DEFAULT_SLIDER_PARAM: usize = 2;

impl Default for Session {
    /// The memory of an editor that has just opened a file.
    fn default() -> Self {
        Self {
            selection: Vec::new(),
            originals: Vec::new(),
            current: None,
            increments: Increments::default(),
            deleted: Vec::new(),
            drag_ends: Ends::default(),
            saved: Vec::new(),
            text_font: 0,
            centre_at: None,
            right_at: None,
            justify_between: None,
            pending: None,
            clipboard: Vec::new(),
            slider_param: DEFAULT_SLIDER_PARAM,
            transposition: Leftover::default(),
            message: None,
            dialogue: None,
        }
    }
}

impl Session {
    /// The selected items, in the order they were selected.
    pub fn selection(&self) -> &[ItemId] {
        &self.selection
    }

    /// Whether anything is selected.
    pub fn in_edit_mode(&self) -> bool {
        !self.selection.is_empty()
    }

    /// Selects `ids` in that order (duplicates and unknown ids dropped) and
    /// remembers their present state; the last one becomes the current item, and
    /// drags move whole items again.
    ///
    /// Proportional to `ids` times the number of items.
    pub fn select(&mut self, doc: &Document, ids: &[ItemId]) {
        self.originals = unique(ids.iter().copied()).into_iter().filter_map(|id| Some((id, doc.item(id)?.clone()))).collect();
        self.selection = self.originals.iter().map(|&(id, _)| id).collect();
        self.current = self.selection.last().copied().or(self.current);
        self.drag_ends = Ends::All;
    }

    /// Ends edit mode; the current item stays.
    pub fn clear(&mut self) {
        self.selection.clear();
        self.originals.clear();
        self.drag_ends = Ends::All;
    }

    /// What a drag of the selection moves.
    pub fn drag_ends(&self) -> Ends {
        self.drag_ends
    }

    /// LFT, RGT: drag only that end; the same word again drags the whole item.
    pub fn toggle_drag_end(&mut self, end: Ends) {
        self.drag_ends = if self.drag_ends == end { Ends::All } else { end };
    }

    /// Item `id` as it was when it was selected, or `None` if it is not selected.
    /// Linear in the size of the selection.
    pub fn original(&self, id: ItemId) -> Option<&Item> {
        self.originals.iter().find(|(i, _)| *i == id).map(|(_, item)| item)
    }

    /// The item last edited or entered, if it still exists.
    pub fn current(&self, doc: &Document) -> Option<ItemId> {
        self.current.filter(|&id| doc.contains(id))
    }

    /// Makes `id` the item last edited or entered, without selecting it.
    pub fn set_current(&mut self, id: ItemId) {
        self.current = Some(id);
    }

    /// PSn: remembers `value` for Pn, in place of an earlier one for Pn.
    pub fn save_param(&mut self, n: usize, value: f32) {
        self.saved.retain(|&(m, _)| m != n);
        self.saved.push((n, value));
    }

    /// The number and value of the parameter PS remembered last, or of the one
    /// remembered for `n`; `None` when nothing was.
    pub fn saved_param(&self, n: Option<usize>) -> Option<(usize, f32)> {
        self.saved.iter().rev().find(|&&(m, _)| n.is_none_or(|n| n == m)).copied()
    }

    /// Keeps `batch`, in the order its items were removed, for UND; an empty one
    /// is not kept.
    pub fn remember_deleted(&mut self, batch: Vec<Deleted>) {
        if !batch.is_empty() {
            self.deleted.push(batch);
        }
    }

    /// The last deleted batch whose items are all gone from `doc`, forgotten here
    /// with the later ones an undo has brought back; `None` when there is none.
    pub fn take_deleted(&mut self, doc: &Document) -> Option<Vec<Deleted>> {
        while let Some(batch) = self.deleted.pop() {
            if batch.iter().all(|d| !doc.contains(d.id)) {
                return Some(batch);
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use score_format::MusFile;

    fn doc() -> Document {
        let items = (0..3).map(|n| Item::from_values(&[1.0, 1.0, n as f32])).collect();
        Document::new(MusFile { items, ..MusFile::empty() })
    }

    #[test]
    fn a_selection_has_no_repeats_and_no_unknown_ids() {
        let doc = doc();
        let mut session = Session::default();
        session.select(&doc, &[2, 0, 9, 2].map(ItemId));
        assert_eq!(session.selection(), [2, 0].map(ItemId));
        assert_eq!(session.current(&doc), Some(ItemId(0)));
        assert_eq!(session.original(ItemId(2)), doc.item(ItemId(2)));
        session.clear();
        assert!(!session.in_edit_mode() && session.original(ItemId(2)).is_none());
        assert_eq!(session.current(&doc), Some(ItemId(0)), "the current item outlives edit mode");
    }

    #[test]
    fn the_same_drag_word_again_drags_the_whole_item() {
        let mut session = Session::default();
        session.toggle_drag_end(Ends::Left);
        session.toggle_drag_end(Ends::Right);
        assert_eq!(session.drag_ends(), Ends::Right);
        session.toggle_drag_end(Ends::Right);
        assert_eq!(session.drag_ends(), Ends::All);
    }

    #[test]
    fn parameters_are_remembered_by_number_and_by_recency() {
        let mut session = Session::default();
        assert_eq!(session.saved_param(None), None);
        [(4, 1.0), (5, 2.0), (4, 3.0)].into_iter().for_each(|(n, value)| session.save_param(n, value));
        assert_eq!(session.saved_param(None), Some((4, 3.0)));
        assert_eq!(session.saved_param(Some(5)), Some((5, 2.0)));
        assert_eq!(session.saved_param(Some(6)), None);
    }

    #[test]
    fn batches_an_undo_brought_back_are_not_undeleted_again() {
        let doc = doc();
        let deleted = |id: u64| Deleted { index: 0, id: ItemId(id), item: Item::from_values(&[1.0]) };
        let mut session = Session::default();
        session.remember_deleted(vec![deleted(7)]);
        session.remember_deleted(vec![deleted(8), deleted(1)]);
        session.remember_deleted(Vec::new());
        assert_eq!(session.take_deleted(&doc), Some(vec![deleted(7)]));
        assert_eq!(session.take_deleted(&doc), None);
    }
}

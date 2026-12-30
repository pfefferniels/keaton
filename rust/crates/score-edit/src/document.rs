//! The edited score: the `.mus` file with a stable id for every item, and
//! the three invertible edits that change it.

use score_format::{Item, MusFile};

/// Identifies an item for the lifetime of a [`Document`], whatever happens
/// to the items before it. Ids are never reused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ItemId(pub u64);

/// One change to the item list. Every edit carries what is needed to undo it;
/// `index` is the item's place in the document the edits before it leave.
#[derive(Debug, Clone, PartialEq)]
pub enum Edit {
    /// A new item before the one at `index`, or at the end.
    Insert { index: usize, id: ItemId, item: Item },
    /// The item at `index` taken away.
    Remove { index: usize, id: ItemId, item: Item },
    /// The item at `index` with other content under the same id.
    Replace { index: usize, id: ItemId, before: Item, after: Item },
}

impl Edit {
    /// The item inserted, removed or replaced.
    pub fn id(&self) -> ItemId {
        match self {
            Edit::Insert { id, .. } | Edit::Remove { id, .. } | Edit::Replace { id, .. } => *id,
        }
    }
}

/// An open score: the items in file order, each with its id.
///
/// The lookups by id ([`Document::index_of`], [`Document::item`] and
/// [`Document::contains`]) are linear in the number of items; a pass over all
/// items uses [`Document::entries`] or indices.
#[derive(Debug, Clone, PartialEq)]
pub struct Document {
    file: MusFile,
    ids: Vec<ItemId>,
    next_id: u64,
}

impl Document {
    /// `file` with ids for its items, counted from 0 in file order.
    pub fn new(file: MusFile) -> Self {
        let ids = (0..file.items.len() as u64).map(ItemId).collect();
        let next_id = file.items.len() as u64;
        Self { file, ids, next_id }
    }

    /// The items in file order with the file's trailer, ready for rendering or
    /// saving.
    pub fn file(&self) -> &MusFile {
        &self.file
    }

    /// The number of items.
    pub fn len(&self) -> usize {
        self.ids.len()
    }

    /// Whether there are no items.
    pub fn is_empty(&self) -> bool {
        self.ids.is_empty()
    }

    /// The ids in file order.
    pub fn ids(&self) -> &[ItemId] {
        &self.ids
    }

    /// The id of the item at `index`, or `None` past the last.
    pub fn id_at(&self, index: usize) -> Option<ItemId> {
        self.ids.get(index).copied()
    }

    /// Where item `id` is in the file, or `None` if it is not there. Linear in
    /// the number of items.
    pub fn index_of(&self, id: ItemId) -> Option<usize> {
        self.ids.iter().position(|&i| i == id)
    }

    /// Item `id`, or `None` if it is not there. Linear in the number of items.
    pub fn item(&self, id: ItemId) -> Option<&Item> {
        self.index_of(id).map(|i| &self.file.items[i])
    }

    /// Whether item `id` is there. Linear in the number of items.
    pub fn contains(&self, id: ItemId) -> bool {
        self.index_of(id).is_some()
    }

    /// Items with their ids, in file order.
    pub fn entries(&self) -> impl Iterator<Item = (ItemId, &Item)> + '_ {
        self.ids.iter().copied().zip(&self.file.items)
    }

    /// An id no item has had; it is used up even if no item gets it.
    pub(crate) fn fresh_id(&mut self) -> ItemId {
        let id = ItemId(self.next_id);
        self.next_id += 1;
        id
    }

    /// Puts `item` before the one at `index`, or at the end; `index` is at most
    /// the number of items.
    fn put(&mut self, index: usize, id: ItemId, item: &Item) {
        self.ids.insert(index, id);
        self.file.items.insert(index, item.clone());
    }

    /// Takes away the item at `index`, which is `id`.
    fn take(&mut self, index: usize, id: ItemId) {
        debug_assert_eq!(self.ids[index], id);
        self.ids.remove(index);
        self.file.items.remove(index);
    }

    /// Gives the item at `index`, which is `id`, the content of `item`.
    fn set(&mut self, index: usize, id: ItemId, item: &Item) {
        debug_assert_eq!(self.ids[index], id);
        self.file.items[index] = item.clone();
    }

    /// Makes `edit`, whose indices count in the document as it is now.
    fn apply(&mut self, edit: &Edit) {
        match edit {
            Edit::Insert { index, id, item } => self.put(*index, *id, item),
            Edit::Remove { index, id, .. } => self.take(*index, *id),
            Edit::Replace { index, id, after, .. } => self.set(*index, *id, after),
        }
    }

    /// Takes back `edit`, the last one made.
    fn revert(&mut self, edit: &Edit) {
        match edit {
            Edit::Insert { index, id, .. } => self.take(*index, *id),
            Edit::Remove { index, id, item } => self.put(*index, *id, item),
            Edit::Replace { index, id, before, .. } => self.set(*index, *id, before),
        }
    }

    /// Makes `edits`, each in the document the ones before it leave.
    pub(crate) fn apply_all(&mut self, edits: &[Edit]) {
        edits.iter().for_each(|edit| self.apply(edit));
    }

    /// Takes back `edits`, which are the last ones made, given in the order they
    /// were made.
    pub(crate) fn revert_all(&mut self, edits: &[Edit]) {
        edits.iter().rev().for_each(|edit| self.revert(edit));
    }
}

/// Edits applied to a document as they are made, so later steps see earlier
/// ones; dropped without [`Transaction::commit`], they are reverted.
pub(crate) struct Transaction<'a> {
    doc: &'a mut Document,
    edits: Vec<Edit>,
}

impl<'a> Transaction<'a> {
    /// A transaction on `doc` with no edits yet.
    pub fn new(doc: &'a mut Document) -> Self {
        Self { doc, edits: Vec::new() }
    }

    /// The document with the edits made so far.
    pub fn doc(&self) -> &Document {
        self.doc
    }

    /// Makes `edit` and records it.
    fn push(&mut self, edit: Edit) {
        self.doc.apply(&edit);
        self.edits.push(edit);
    }

    /// Puts a new item before the one at `index`, or at the end, and returns its
    /// id. `index` is at most the number of items.
    pub fn insert(&mut self, index: usize, item: Item) -> ItemId {
        let id = self.doc.fresh_id();
        self.push(Edit::Insert { index, id, item });
        id
    }

    /// Re-inserts an item under its old id (undelete), before the one at `index`,
    /// or at the end when there are fewer items. No item may have `id` now.
    pub fn restore(&mut self, index: usize, id: ItemId, item: Item) {
        self.push(Edit::Insert { index: index.min(self.doc.len()), id, item });
    }

    /// Puts a new item at the end and returns its id.
    pub fn append(&mut self, item: Item) -> ItemId {
        self.insert(self.doc.len(), item)
    }

    /// Removes item `id`; returns where it was and what it held, or `None` if it
    /// is not there. Linear in the number of items.
    pub fn remove(&mut self, id: ItemId) -> Option<(usize, Item)> {
        let index = self.doc.index_of(id)?;
        let item = self.doc.file.items[index].clone();
        self.push(Edit::Remove { index, id, item: item.clone() });
        Some((index, item))
    }

    /// Gives item `id` the content `after`; false if it is not there. No edit is
    /// recorded if nothing changes. Linear in the number of items.
    pub fn replace(&mut self, id: ItemId, after: Item) -> bool {
        let Some(index) = self.doc.index_of(id) else { return false };
        self.replace_at(index, after);
        true
    }

    /// Gives the item at `index`, which exists, the content `after`; no edit is
    /// recorded if nothing changes.
    pub fn replace_at(&mut self, index: usize, after: Item) {
        let before = &self.doc.file.items[index];
        if *before != after {
            self.push(Edit::Replace { index, id: self.doc.ids[index], before: before.clone(), after });
        }
    }

    /// Keeps the edits; returns them in the order they were made.
    pub fn commit(mut self) -> Vec<Edit> {
        std::mem::take(&mut self.edits)
    }
}

impl Drop for Transaction<'_> {
    /// Takes back the edits that were not committed.
    fn drop(&mut self) {
        self.doc.revert_all(&self.edits);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(params: &[f32]) -> Item {
        Item::from_values(params)
    }

    fn doc() -> Document {
        let items = vec![item(&[8.0, 1.0, 0.0]), item(&[1.0, 1.0, 100.0, 6.0, 10.0, 0.0, 1.0])];
        Document::new(MusFile { items, ..MusFile::empty() })
    }

    #[test]
    fn ids_follow_items_across_inserts_and_removals() {
        let mut d = doc();
        let note = d.id_at(1).unwrap();
        let mut t = Transaction::new(&mut d);
        let new = t.insert(0, item(&[3.0, 1.0, 2.0]));
        let edits = t.commit();
        assert_eq!(edits.len(), 1);
        assert_eq!(d.index_of(note), Some(2));
        assert_eq!(d.index_of(new), Some(0));
        assert_ne!(new, note);
    }

    #[test]
    fn uncommitted_transactions_roll_back() {
        let mut d = doc();
        let before = d.clone();
        {
            let mut t = Transaction::new(&mut d);
            let staff = t.doc().id_at(0).unwrap();
            t.remove(staff);
            t.append(item(&[2.0, 1.0, 50.0]));
        }
        assert_eq!(d.file(), before.file());
        assert_eq!(d.ids(), before.ids());
    }

    #[test]
    fn reverting_edits_restores_the_document() {
        let mut d = doc();
        let before = d.clone();
        let mut t = Transaction::new(&mut d);
        let note = t.doc().id_at(1).unwrap();
        t.replace(note, item(&[1.0, 1.0, 101.0]));
        t.remove(note);
        let edits = t.commit();
        d.revert_all(&edits);
        assert_eq!(d.file(), before.file());
        assert_eq!(d.ids(), before.ids());
    }

    #[test]
    fn identical_replacement_records_nothing() {
        let mut d = doc();
        let mut t = Transaction::new(&mut d);
        let staff = t.doc().id_at(0).unwrap();
        let same = t.doc().item(staff).unwrap().clone();
        assert!(t.replace(staff, same));
        assert!(t.commit().is_empty());
    }

    #[test]
    fn unknown_ids_are_not_there() {
        let mut d = doc();
        let gone = ItemId(99);
        assert_eq!((d.index_of(gone), d.item(gone), d.contains(gone)), (None, None, false));
        let mut t = Transaction::new(&mut d);
        assert!(t.remove(gone).is_none() && !t.replace(gone, item(&[1.0])));
        assert!(t.commit().is_empty());
    }

    #[test]
    fn restored_items_keep_their_id_and_go_at_most_to_the_end() {
        let mut d = doc();
        let staff = d.id_at(0).unwrap();
        let mut t = Transaction::new(&mut d);
        let (_, content) = t.remove(staff).unwrap();
        t.restore(99, staff, content);
        t.commit();
        assert_eq!(d.index_of(staff), Some(1));
        assert_eq!(d.fresh_id(), ItemId(2), "an id is used once");
    }
}

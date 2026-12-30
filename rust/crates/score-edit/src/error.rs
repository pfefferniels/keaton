use crate::document::ItemId;

/// Why the editor refuses an action. A refused action changes nothing.
#[derive(Debug, Clone, PartialEq)]
pub enum EditError {
    /// A word the command tables do not know in the current context: with items
    /// selected or without.
    UnknownCommand(String),
    /// A command that works on the item in edit mode, with nothing selected.
    NoSelection(String),
    /// A known command that does not apply to any selected item, or a new item of
    /// a code that cannot be typed in; `code` is P1 of the first selected item or
    /// of the new one.
    NotForCode { command: String, code: i32 },
    /// Item numbers count from 1 in file order.
    NoSuchItem(usize),
    /// An id that no item of the score has.
    NoSuchId(ItemId),
    /// A parameter number outside 1 to [`crate::params::MAX_PARAM`].
    NoSuchParam(f32),
    /// UND with no deleted items left to bring back.
    NothingToUndelete,
    /// A command for when no item is in edit mode (UND, PST, PGR), given while one is.
    InEditMode(String),
    /// A command that needs a number, given none or a wrong one.
    BadArgument(String),
    /// A form of a command the editor does not do yet.
    NotImplemented(String),
}

impl std::fmt::Display for EditError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            EditError::UnknownCommand(w) => write!(f, "unknown word in this context: {w}"),
            EditError::NoSelection(w) => write!(f, "{w} works on the item in edit mode; select an item first"),
            EditError::NotForCode { command, code } => write!(f, "{command} does not apply to code {code} items"),
            EditError::NoSuchItem(n) => write!(f, "there is no item {n}"),
            EditError::NoSuchId(id) => write!(f, "item id {} is not in the score", id.0),
            EditError::NoSuchParam(p) => write!(f, "there is no parameter P{p}"),
            EditError::NothingToUndelete => write!(f, "nothing to undelete"),
            EditError::InEditMode(w) => write!(f, "cannot do {w} while still in edit mode"),
            EditError::BadArgument(w) => write!(f, "{w} needs a number"),
            EditError::NotImplemented(w) => write!(f, "{w}: not implemented yet"),
        }
    }
}

impl std::error::Error for EditError {}

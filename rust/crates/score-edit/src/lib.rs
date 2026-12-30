//! Editing model of Keaton.
//!
//! An [`Editor`] holds an open `.mus` file. Every item gets an [`ItemId`]
//! that stays valid while items before it come and go; the renderer's
//! `score_render::ItemId` is the item's index, see [`Editor::index_of`].
//! The selection plays the part of WinScore's edit mode: SCORE command lines
//! given to [`Editor::execute`] act on it as the engine acts on the item in
//! edit mode, and every action is one undo step.
//!
//! The commands follow Leland Smith's WinScore help; cases for them are in
//! `tests/edit_cases.txt`.
//!
//! # Examples
//!
//! ```
//! use score_edit::Editor;
//! use score_format::MusFile;
//!
//! let mut editor = Editor::new(MusFile::empty());
//! let note = editor.execute("NOTE 1 50 6")?.inserted[0];
//! assert_eq!(editor.selection(), [note]);
//!
//! editor.execute("FLI")?;
//! let stem_down = 20.0;
//! assert_eq!(editor.item(note).unwrap().param(5), stem_down);
//!
//! editor.undo();
//! let stem_up = 10.0;
//! assert_eq!(editor.item(note).unwrap().param(5), stem_up);
//! # Ok::<(), score_edit::EditError>(())
//! ```

pub mod clipboard;
mod codes;
pub mod command;
pub mod conditional;
pub mod document;
pub mod drag;
pub mod editor;
pub mod error;
pub mod group;
pub mod history;
mod num;
pub mod params;
pub mod pick;
mod session;
pub mod symbols;
pub mod text;
pub mod transpose;

pub use document::{Document, Edit, ItemId};
pub use editor::{Change, Editor};
pub use error::EditError;
pub use params::Draft;
/// The layout commands' types, for [`Editor::lay_out`].
pub use score_layout;

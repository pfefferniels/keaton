//! File formats of Leland Smith's SCORE (DOS) and WinScore.
//!
//! The `.mus` layout follows Smith's own description in the WinScore help
//! ("Saved File Structure").
//!
//! Readers take whole files as bytes and accept nothing they cannot give an
//! honest account of: damaged input is an error, never a panic. Reading and
//! writing are linear in the file's size.
//!
//! ```
//! use score_format::{Item, MusFile};
//!
//! let staff = Item::from_values(&[8.0, 1.0, 0.0]);
//! let file = MusFile { items: vec![staff], ..MusFile::empty() };
//!
//! let read = MusFile::parse(&file.to_bytes())?;
//! assert_eq!((read.items[0].code(), read.items[0].staff()), (8, 1));
//! # Ok::<(), score_format::MusError>(())
//! ```

pub mod drw;
pub mod fmt;
pub mod mus;
pub mod word;

pub use drw::{DrwError, DrwLibrary, DrwRecord, Symbol};
pub use fmt::{FmtError, FontMetrics};
pub use mus::{CountWidth, Item, MusError, MusFile, Trailer, STAFF_LIMIT};
pub use word::{total_order, Word};

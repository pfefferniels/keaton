//! The `.DRW` files that user symbols (code 11) name.
//!
//! The engine reads them from the current directory or `scorlib`. There is
//! no file system here: files of one's own are handed over with [`add`] and
//! kept by name for the life of the process, as files in one directory are;
//! behind them are the two that WinScore ships.

use std::collections::BTreeMap;
use std::sync::{Arc, OnceLock, PoisonError, RwLock};

use score_format::{DrwError, DrwLibrary, Item};

/// The parameter where the file name begins, and how many characters it has at most.
const NAME_FROM: usize = 14;
const NAME_LENGTH: usize = 128;

/// A `.DRW` file: its bytes and the symbols in it.
#[derive(Debug, Clone, PartialEq)]
pub struct UserFile {
    pub bytes: Vec<u8>,
    pub library: DrwLibrary,
}

/// The files handed over, by [`normalized`] name.
static ADDED: RwLock<BTreeMap<String, Arc<UserFile>>> = RwLock::new(BTreeMap::new());

macro_rules! scorlib {
    ($($file:literal),*) => {
        &[$(($file, include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../assets/scorlib/", $file)))),*]
    };
}

const SHIPPED: &[(&str, &[u8])] = scorlib!("KBRHY.DRW", "FAULT.DRW");

/// `name` as files are looked up: without path and blanks around it, upper
/// case, with `.DRW` added when it has no extension; `None` when nothing is left.
pub fn normalized(name: &str) -> Option<String> {
    let name = name.rsplit(['\\', '/']).next()?.trim().to_ascii_uppercase();
    match name.as_str() {
        "" => None,
        n if n.contains('.') => Some(name),
        _ => Some(format!("{name}.DRW")),
    }
}

/// The [`normalized`] name of the file that a code-11 item stores from P14
/// on, or `None` if it stores none.
pub fn file_name(item: &Item) -> Option<String> {
    let bytes: Vec<u8> = item.params().get(NAME_FROM - 1..)?.iter().flat_map(|w| w.to_le_bytes()).take(NAME_LENGTH).collect();
    let text = String::from_utf8_lossy(&bytes);
    normalized(text.split('\0').next()?)
}

/// Keeps the file `bytes` under `name` ([`normalized`]) in place of any of
/// that name, for every item that names it from then on.
pub fn add(name: &str, bytes: &[u8]) -> Result<(), DrwError> {
    let library = DrwLibrary::parse(bytes)?;
    if let Some(name) = normalized(name) {
        let file = Arc::new(UserFile { bytes: bytes.to_vec(), library });
        ADDED.write().unwrap_or_else(PoisonError::into_inner).insert(name, file);
    }
    Ok(())
}

/// The file handed over under the [`normalized`] name `name`, or `None`.
pub fn added(name: &str) -> Option<Arc<UserFile>> {
    ADDED.read().unwrap_or_else(PoisonError::into_inner).get(name).cloned()
}

/// Whether `name` ([`normalized`]) is one of the files WinScore ships.
pub fn is_shipped(name: &str) -> bool {
    SHIPPED.iter().any(|(shipped, _)| *shipped == name)
}

/// The file with the [`normalized`] name `name`: one handed over, else one
/// that WinScore ships, or `None`.
pub fn find(name: &str) -> Option<Arc<UserFile>> {
    static FILES: OnceLock<Vec<(&'static str, Arc<UserFile>)>> = OnceLock::new();
    let shipped = FILES.get_or_init(|| {
        let file = |bytes: &[u8]| Some(Arc::new(UserFile { bytes: bytes.to_vec(), library: DrwLibrary::parse(bytes).ok()? }));
        SHIPPED.iter().filter_map(|&(name, bytes)| Some((name, file(bytes)?))).collect()
    });
    added(name).or_else(|| shipped.iter().find(|(n, _)| *n == name).map(|(_, file)| Arc::clone(file)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use score_format::DrwRecord;

    #[test]
    fn a_file_handed_over_is_found_by_any_spelling_of_its_name() {
        assert!(find("OWNFILE.DRW").is_none());
        let bytes = DrwLibrary::of_one("x", vec![DrwRecord { x: 1.0, y: 2.0, pen: 1 }]).to_compact_bytes().unwrap();
        add("C:\\notes\\ownfile", &bytes).unwrap();
        assert_eq!(find(&normalized("ownfile.drw").unwrap()).unwrap().bytes, bytes);
        assert!(add("other", b"no library").is_err());
        assert!(find("OTHER.DRW").is_none() && is_shipped("KBRHY.DRW") && find("KBRHY.DRW").is_some() && added("KBRHY.DRW").is_none());
    }
}

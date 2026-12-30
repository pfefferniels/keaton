//! The bundled symbol libraries.

use std::path::{Path, PathBuf};

use score_format::drw::ENGINE_UNITS_PER_DRW_UNIT;
use score_format::{DrwError, DrwLibrary, DrwRecord};

fn scorlib() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../assets/scorlib")
}

fn library(name: &str) -> DrwLibrary {
    DrwLibrary::parse(&std::fs::read(scorlib().join(name)).unwrap()).unwrap()
}

#[test]
fn lb0020_holds_the_articulation_marks() {
    let names: Vec<String> = library("LB0020.DRW").symbols.into_iter().map(|s| s.name).collect();
    assert_eq!(names, ["tail", "wedge", "accnt", "ten", "dot", "wdgdt", "accdt", "tendt", "dnbow", "upbow"]);
}

/// The wedge (code 9, P5 = 21): a stroke (17750,-4225)-(18350,-3025)
/// and a filled polygon starting (18350,-3025), (18950,-4225), (18700,-4225).
#[test]
fn wedge_geometry_up_to_translation() {
    let wedge = &library("LB0020.DRW").symbols[1];
    let scaled = |r: &DrwRecord| (r.x * ENGINE_UNITS_PER_DRW_UNIT, r.y * ENGINE_UNITS_PER_DRW_UNIT);
    let (sx, sy) = scaled(&wedge.records[0]);
    let relative = |r: &DrwRecord| {
        let (x, y) = scaled(r);
        ((x - sx) as i32, (y - sy) as i32, r.pen)
    };
    let points: Vec<_> = wedge.records[..5].iter().map(relative).collect();
    assert_eq!(points, [(0, 0, 1), (600, 1200, 0), (600, 1200, 2), (1200, 0, 0), (950, 0, 0)]);
}

#[test]
fn every_bundled_library_parses() {
    let parsed = std::fs::read_dir(scorlib())
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("drw")))
        .map(|p| DrwLibrary::parse(&std::fs::read(&p).unwrap()))
        .collect::<Vec<_>>();
    assert_eq!(parsed.len(), 118);
    assert!(parsed.iter().all(Result::is_ok));
}

#[test]
fn compact_libraries() {
    let kbrhy = library("KBRHY.DRW");
    let names: Vec<&str> = kbrhy.symbols.iter().map(|s| s.name.as_str()).take(2).collect();
    assert_eq!(names, ["kbrhy", "kbrh1"]);
    assert_eq!(kbrhy.symbols[0].records.len(), 103);
    assert_eq!(kbrhy.symbols[1].records.len(), 177);
}

#[test]
fn damaged_libraries_are_errors() {
    let float = std::fs::read(scorlib().join("LB0020.DRW")).unwrap();
    let compact = std::fs::read(scorlib().join("KBRHY.DRW")).unwrap();
    assert_eq!(DrwLibrary::parse(&[]), Err(DrwError::TooShort));
    assert_eq!(DrwLibrary::parse(&float[..100]), Err(DrwError::TooShort));
    assert!(matches!(DrwLibrary::parse(&float[..float.len() - 1]), Err(DrwError::SizeMismatch { .. })));
    assert_eq!(DrwLibrary::parse(&compact[..200]), Err(DrwError::BadRecords));
    let mut misplaced = float;
    misplaced[2..4].copy_from_slice(&i16::MAX.to_le_bytes());
    assert_eq!(DrwLibrary::parse(&misplaced), Err(DrwError::BadOffsets));
}

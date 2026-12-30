//! The bundled symbol libraries.

use std::path::{Path, PathBuf};

use score_format::drw::{ENGINE_UNITS_PER_DRW_UNIT, MAX_COMPACT_POINTS};
use score_format::{DrwError, DrwLibrary, DrwRecord, Symbol};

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

/// The files WinScore came with, written again, are the same to the last byte.
#[test]
fn compact_libraries_are_written_as_winscore_wrote_them() {
    for name in ["KBRHY.DRW", "FAULT.DRW"] {
        let bytes = std::fs::read(scorlib().join(name)).unwrap();
        assert!(DrwLibrary::parse(&bytes).unwrap().to_compact_bytes().unwrap() == bytes, "{name}");
    }
}

#[test]
fn a_library_of_any_size_reads_back() {
    // 21, 22 and 43 points end just below, just above and on a multiple of the 128 bytes of a sub-record.
    for count in [0, 1, 2, 21, 22, 43, 64, 128, MAX_COMPACT_POINTS] {
        let records: Vec<DrwRecord> =
            (0..count).map(|i| DrwRecord { x: i as f32 - 40.0, y: -(i as f32), pen: i16::from(i == 0) }).collect();
        let library = DrwLibrary::of_one("mine", records);
        let bytes = library.to_compact_bytes().unwrap();
        let read = DrwLibrary::parse(&bytes).unwrap();
        assert!(read.symbols[..9] == library.symbols[..9], "{count} points");
        assert!(read.to_compact_bytes().unwrap() == bytes, "{count} points written again");
    }
    let mut gap = DrwLibrary::of_one("a", vec![DrwRecord { x: 1.0, y: 2.0, pen: 1 }; 3]);
    gap.symbols.swap(0, 2);
    gap.symbols[7] = gap.symbols[2].clone();
    assert_eq!(DrwLibrary::parse(&gap.to_compact_bytes().unwrap()).unwrap().symbols[..9], gap.symbols[..9]);
    gap.symbols[9] = Symbol { name: "last".into(), records: vec![DrwRecord { x: 5.0, y: 5.0, pen: 2 }] };
    assert_eq!(DrwLibrary::parse(&gap.to_compact_bytes().unwrap()).unwrap(), gap);
}

#[test]
fn a_library_that_does_not_fit_the_format_is_not_written() {
    let point = DrwRecord { x: 0.0, y: 0.0, pen: 0 };
    assert!(DrwLibrary::of_one("big", vec![point; MAX_COMPACT_POINTS + 1]).to_compact_bytes().is_none());
    let mut short = DrwLibrary::of_one("few", vec![point]);
    short.symbols.pop();
    assert!(short.to_compact_bytes().is_none());
}

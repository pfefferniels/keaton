//! Every sample file must parse and serialise back to identical bytes.

use std::path::{Path, PathBuf};

use score_format::{CountWidth, Item, MusError, MusFile, Word, STAFF_LIMIT};

fn project_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn samples() -> Vec<PathBuf> {
    [
        "carmen.mus",
        "mozart.mus",
        "sonlcs.mus",
        "000.mus",
        "NEWLINE.MUS",
        "NEWLIB.MUS",
    ]
    .iter()
    .map(|p| project_root().join("assets/samples").join(p))
    .collect()
}

#[test]
fn samples_roundtrip_byte_for_byte() {
    for path in samples() {
        let bytes = std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        let file = MusFile::parse(&bytes).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        assert_eq!(file.to_bytes(), bytes, "{}", path.display());
    }
}

#[test]
fn carmen_item_count_and_trailer() {
    let bytes = std::fs::read(project_root().join("assets/samples/carmen.mus")).unwrap();
    let file = MusFile::parse(&bytes).unwrap();
    assert_eq!(file.items.len(), 1059);
    assert_eq!(file.trailer.version(), Some(3.0));
    assert_eq!(file.trailer.measurement(), Some(0.0));
    assert_eq!(file.trailer.serial(), Some(4_009_999));
}

#[test]
fn text_items_expose_their_characters() {
    let bytes = std::fs::read(project_root().join("assets/samples/carmen.mus")).unwrap();
    let file = MusFile::parse(&bytes).unwrap();
    let first = &file.items[0];
    assert_eq!(first.code(), 16);
    assert_eq!(first.text(), b"_00Contrebasses");
}

#[test]
fn smiths_documented_example_parses() {
    // The 25-word example file from the WinScore help page "Saved File Structure":
    // staff, treble clef, a note, and the trailer (serial shown as xxx there).
    let words: [f32; 25] = [
        6., 8., 1., 0., 0., 0., 60., 3., 3., 1., 2., 7., 1., 1., 14., 3., 11., 0., 1., 0., 0., 1., 0., 5., -9999.,
    ];
    let bytes: Vec<u8> = (25u16).to_le_bytes().into_iter().chain(words.iter().flat_map(|w| w.to_le_bytes())).collect();
    let file = MusFile::parse(&bytes).unwrap();
    let codes: Vec<i32> = file.items.iter().map(|i| i.code()).collect();
    assert_eq!(codes, [8, 3, 1]);
    assert_eq!(file.items[2].param(5), 11.0);
    assert_eq!(file.to_bytes(), bytes);
}

#[test]
fn empty_file_roundtrips() {
    let empty = MusFile::empty();
    let bytes = empty.to_bytes();
    assert_eq!(MusFile::parse(&bytes).unwrap(), empty);
    assert_eq!(bytes.len(), 26);
    assert!(empty.items.is_empty());
    assert_eq!(empty.trailer.version(), Some(6.0));
    assert_eq!(empty.trailer.measurement(), Some(0.0));
}

#[test]
fn a_count_beyond_16_bits_is_written_in_32() {
    let file = MusFile { items: vec![Item::from_values(&[1.0, 1.0, 0.0]); 20_000], ..MusFile::empty() };
    assert_eq!(file.width, CountWidth::Short);
    let read = MusFile::parse(&file.to_bytes()).unwrap();
    assert_eq!(read.width, CountWidth::Long);
    assert_eq!(read.items, file.items);
}

#[test]
fn characters_are_padded_to_whole_words() {
    let params = [16.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 5.0, 0.0].map(Word::from_f32).to_vec();
    let text = Item::with_text(params, b"Hello".to_vec());
    let file = MusFile { items: vec![text.clone()], ..MusFile::empty() };
    let bytes = file.to_bytes();
    assert_eq!(&bytes[2 + 4 * 14..][..8], b"Hello   ");
    let read = MusFile::parse(&bytes).unwrap();
    assert_eq!(read.items, [text]);
    assert_eq!(read.items[0].text(), b"Hello");
}

#[test]
fn staff_numbers_stay_within_their_limit() {
    let staves = [2.9, -3.0, 1e30, -1e30, f32::NAN].map(|p2| Item::from_values(&[1.0, p2]).staff());
    assert_eq!(staves, [2, -3, STAFF_LIMIT, -STAFF_LIMIT, 0]);
    assert_eq!(Item::from_values(&[1.0]).staff(), 0);
}

#[test]
fn damaged_files_are_errors() {
    let file = |words: &[f32]| -> Vec<u8> {
        let count = words.len() as u16;
        count.to_le_bytes().into_iter().chain(words.iter().flat_map(|w| w.to_le_bytes())).collect()
    };
    let (overrun, too_short, word) = (4.0, 0.5, Word::from_f32);
    let cases = [
        (vec![], MusError::SizeMismatch { file_len: 0 }),
        (vec![9, 0, 1], MusError::SizeMismatch { file_len: 3 }),
        (file(&[0.0, 5.0]), MusError::MissingEndMarker),
        (file(&[-9999.0]), MusError::MissingEndMarker),
        (file(&[3.0, -9999.0]), MusError::BadTrailerLength(word(3.0))),
        (file(&[too_short, 1.0, 1.0, -9999.0]), MusError::BadItemLength { word: 0, count: word(too_short) }),
        (file(&[overrun, 1.0, 1.0, -9999.0]), MusError::ItemOverrun { word: 0 }),
    ];
    for (bytes, error) in cases {
        assert_eq!(MusFile::parse(&bytes), Err(error));
    }
}

#[test]
fn items_keep_their_bits_and_characters_through_values() {
    let odd = Item::new(vec![Word::from_f32(16.0), Word::from_bits(0x7fc0_1234)]);
    assert_eq!(odd.with_values(&odd.values()).params()[1].bits(), 0x7fc0_1234);
    let mut values = vec![16.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 5.0, 0.0];
    let text = Item::with_text(values.iter().copied().map(Word::from_f32).collect(), b"Hello".to_vec());
    assert_eq!(text.values(), values);
    values[2] = 50.0;
    let moved = text.with_values(&values);
    assert_eq!((moved.param(3), moved.text()), (50.0, &b"Hello"[..]));
}

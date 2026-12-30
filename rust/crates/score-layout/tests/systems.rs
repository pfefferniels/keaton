//! Layout of whole systems (tests/systems/<case>/): input.mus, and expected.mus, the
//! score after the command, compared item by item.

use std::fs;
use std::path::Path;

use score_format::{Item, MusFile};
use score_layout::{line_up, line_up_and_justify_all, Options, StaffRange};

fn mus(case: &str, file: &str) -> MusFile {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/systems").join(case).join(file);
    MusFile::parse(&fs::read(&path).expect("case file")).expect("mus")
}

fn assert_lines_up(case: &str, range: StaffRange) {
    let input = mus(case, "input.mus");
    let expected = mus(case, "expected.mus");
    let ours = line_up(&input.items, range, &Options::default()).expect("line-up");
    assert_eq!(ours.items.len(), expected.items.len());
    for (i, (a, b)) in ours.items.iter().zip(&expected.items).enumerate() {
        let (pa, pb): (Vec<f32>, Vec<f32>) = (a.values(), b.values());
        let n = pa.len().max(pb.len());
        let get = |v: &[f32], k: usize| v.get(k).copied().unwrap_or(0.0);
        assert!((0..n).all(|k| (get(&pa, k) - get(&pb, k)).abs() <= 1e-4), "{case} item {}: ours {pa:?} expected {pb:?}", i + 1);
    }
}

#[test]
fn li_on_a_two_staff_system() {
    assert_lines_up("li-system", StaffRange::from_answer(1, 2));
}

#[test]
fn lj_without_crowding_is_li() {
    assert_lines_up("lj-system", StaffRange::from_answer(1, 2));
}

#[test]
fn lja_on_one_staff() {
    assert_lines_up("lja-single", StaffRange::from_answer(1, 1));
}

fn quarter(staff: f32, x: f32) -> Item {
    Item::from_values(&[1.0, staff, x, 5.0, 10.0, 0.0, 1.0])
}

#[test]
fn a_staff_of_grace_notes_only_is_passed_over() {
    let grace = Item::from_values(&[1.0, 1.0, 30.0, 105.0, 10.0, 0.0, 65.0]);
    let items = [grace.clone(), quarter(2.0, 20.0), quarter(2.0, 90.0)];
    let ours = line_up(&items, StaffRange::from_answer(1, 2), &Options::default()).expect("staff 2 lines up");
    assert_eq!(ours.items[0], grace);
}

#[test]
fn damaged_staff_numbers_and_spans_do_not_run_away() {
    let odd = [-1e30, 1e9, f32::NAN, f32::INFINITY];
    for value in odd {
        let barline = Item::from_values(&[14.0, 1.0, 100.0, value]);
        let items = [quarter(value, 20.0), quarter(1.0, 20.0), quarter(1.0, 90.0), barline];
        let range = StaffRange::from_answer(value as i32, i32::MAX);
        let _items_or_error = (line_up(&items, range, &Options::default()), line_up_and_justify_all(&items, &Options::default()));
    }
}

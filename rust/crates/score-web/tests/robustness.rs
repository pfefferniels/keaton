//! Damaged files, odd parameters and mistyped commands: whatever a user opens or types
//! ends in a picture, a change or an error, never in a panic or an endless loop. The cases
//! are random but the same on every run; a failure names the seed that repeats it.

use std::path::{Path, PathBuf};

use score_edit::score_layout::{layout, line_up_and_justify_all, Command, Options, StaffRange};
use score_edit::{Draft, Editor};
use score_format::{DrwLibrary, Item, MusFile, Word};
use score_input::Passes;
use score_web::handles::{handles, Travel};
use score_web::{encode, guides, output, At, Document};

/// SplitMix64, a small generator of well-spread numbers.
struct Random(u64);

impl Random {
    /// Any number of 64 bits.
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let z = (self.0 ^ (self.0 >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        let z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    /// A number from 0 to `n` - 1; `n` is at least 1.
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }

    /// True once in `n` times.
    fn one_in(&mut self, n: usize) -> bool {
        self.below(n) == 0
    }

    /// One of `from`, which is not empty.
    fn pick<'a, T>(&mut self, from: &'a [T]) -> &'a T {
        &from[self.below(from.len())]
    }
}

/// Values with a meaning of their own to some routine, or at its limits.
const SPECIAL: [f32; 25] = [
    0.0, 1.0, -1.0, 2.0, -2.0, 0.5, 9.0, 10.0, 11.0, 20.0, 99.0, 100.0, 101.0, 110.0, 200.0, 999.0, 1000.0, 1001.5, -100.0, -999.0,
    0.001, 1e-7, 12345.678, 32767.0, 65536.0,
];
/// Values no program stores but a damaged file may hold.
const ABSURD: [f32; 9] = [1e9, -1e9, 2_147_483_648.0, 1e20, -3e38, f32::INFINITY, f32::NEG_INFINITY, f32::NAN, 1e-40];

/// A parameter value, often 0; one of [`ABSURD`] only with `absurd`.
fn value(random: &mut Random, absurd: bool) -> f32 {
    match random.below(8) {
        0 if absurd => *random.pick(&ABSURD),
        0 | 1 => *random.pick(&SPECIAL),
        2 | 3 => (random.below(400) as f32 - 100.0) / 4.0,
        4 => random.below(30) as f32,
        _ => 0.0,
    }
}

/// An item of any code, mostly on one of four staves within the page.
fn item(random: &mut Random, absurd: bool) -> Item {
    let mut values: Vec<f32> = (0..3 + random.below(28)).map(|_| value(random, absurd)).collect();
    values[0] = 1.0 + random.below(19) as f32;
    if !random.one_in(5) {
        (values[1], values[2]) = (1.0 + random.below(4) as f32, random.below(200) as f32);
    }
    if values[0] != 16.0 {
        return Item::from_values(&values);
    }
    let text: Vec<u8> = (0..random.below(30)).map(|_| *random.pick(b"_0123489<>?/!~abcXYZ .,()[]{}&%$#@^*\\\"'\xe9\xff\x00")).collect();
    values.resize(values.len().max(13), 0.0);
    values[11] = text.len() as f32;
    Item::with_text(values.into_iter().map(Word::from_f32).collect(), text)
}

/// A staff with up to `most` items; every third file holds absurd values.
fn file(random: &mut Random, most: usize) -> MusFile {
    let absurd = random.one_in(3);
    let items = (0..1 + random.below(most)).map(|_| item(random, absurd));
    MusFile { items: std::iter::once(Item::from_values(&[8.0, 1.0, 0.0])).chain(items).collect(), ..MusFile::empty() }
}

/// `bytes` with a few of them replaced and every fifth time the end missing.
fn damaged(random: &mut Random, bytes: &[u8]) -> Vec<u8> {
    let mut bytes = bytes.to_vec();
    for _ in 0..1 + random.below(20) {
        let at = random.below(bytes.len());
        bytes[at] = random.next() as u8;
    }
    if random.one_in(5) {
        bytes.truncate(random.below(bytes.len()));
    }
    bytes
}

/// The repository's root.
fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

/// Runs `case` with the seeds from 0 to `count` - 1, naming the seed of a failure.
fn each_seed(count: u64, case: impl Fn(&mut Random) + std::panic::RefUnwindSafe) {
    for seed in 0..count {
        let result = std::panic::catch_unwind(|| case(&mut Random(seed.wrapping_mul(0x0123_4567_89ab_cdef))));
        assert!(result.is_ok(), "seed {seed} fails");
    }
}

/// Everything the page asks about a file it shows.
fn show(file: &MusFile, random: &mut Random) {
    assert_eq!(MusFile::parse(&file.to_bytes()).as_ref(), Ok(file), "a file reads back as written");
    let mut doc = Document::new(file.clone());
    encode(doc.render());
    output::page_svg(file);
    guides::anchors(file);
    guides::staves(file);
    let mut somewhere = |from: At| At::new(from.x + random.below(4000) as f64 - 2000.0, from.y + random.below(4000) as f64 - 2000.0);
    for index in 0..file.items.len() {
        let start = Draft::of(&file.items[index]);
        for handle in handles(file, index).handles {
            handle.apply(&start, &Travel { from: handle.at, to: somewhere(handle.at), constrain: index % 2 == 0, tolerance: 50.0 });
        }
    }
    doc.hit(somewhere(At::new(15000.0, 20000.0)), 30.0);
}

#[test]
fn any_items_can_be_shown() {
    each_seed(300, |random| {
        let file = file(random, 12);
        show(&file, random);
    });
}

#[test]
fn damaged_files_are_read_or_refused() {
    let sample = std::fs::read(root().join("assets/samples/carmen.mus")).unwrap();
    let library = std::fs::read(root().join("assets/scorlib/LB0020.DRW")).unwrap();
    each_seed(60, |random| {
        let _symbols_or_error = DrwLibrary::parse(&damaged(random, &library));
        let bytes = damaged(random, &sample);
        if let Ok(file) = MusFile::parse(&bytes) {
            assert_eq!(file.to_bytes(), bytes);
            Document::new(file).render();
        }
    });
}

/// Command lines of the catalogue, some with other arguments.
fn command(random: &mut Random, catalogue: &[&str]) -> String {
    let line = *random.pick(catalogue);
    if !random.one_in(2) {
        return line.to_owned();
    }
    let word = line.split(' ').next().unwrap_or_default();
    let arguments = (0..random.below(5)).map(|_| match random.below(8) {
        0 => (*random.pick(&["1e30", "-99999999999", "nan", "é"])).to_owned(),
        _ => value(random, false).to_string(),
    });
    std::iter::once(word.to_owned()).chain(arguments).collect::<Vec<_>>().join(" ")
}

#[test]
fn any_command_changes_the_file_or_is_refused_and_can_be_undone() {
    let catalogue: Vec<&str> =
        include_str!("../../score-edit/tests/catalogue.tsv").lines().skip(1).filter_map(|line| line.split('\t').next()).collect();
    each_seed(400, |random| {
        let mut editor = Editor::new(file(random, 25));
        let before = editor.save();
        for _ in 0..1 + random.below(8) {
            let selected: Vec<_> = (0..random.below(5)).filter_map(|_| editor.id_at(random.below(26))).collect();
            editor.select(&selected);
            let _change_or_error = editor.execute(&command(random, &catalogue));
        }
        while editor.undo().is_some() {}
        assert_eq!(editor.save(), before, "undoing everything gives the file back");
    });
}

#[test]
fn any_items_can_be_laid_out() {
    each_seed(400, |random| {
        let absurd = random.one_in(3);
        let items: Vec<Item> = (0..1 + random.below(40))
            .map(|_| match random.one_in(2) {
                true => item(random, absurd),
                false => {
                    let (code, staff) = (1.0 + random.below(2) as f32, 1.0 + random.below(3) as f32);
                    let (x, level, duration) = (random.below(200) as f32, random.below(14) as f32, *random.pick(&[0.25, 0.5, 1.0, 64.0]));
                    Item::from_values(&[code, staff, x, level, 10.0, 0.0, duration, value(random, absurd), value(random, absurd)])
                }
            })
            .collect();
        let range = StaffRange::from_answer(random.below(5) as i32, value(random, absurd) as i32);
        let command = *random.pick(&[Command::LineUp, Command::Justify, Command::LineUpAndJustify]);
        let _items_or_error = layout(&items, command, range, &Options::default());
        let _items_or_error = line_up_and_justify_all(&items, &Options::default());
    });
}

/// `line` with up to four characters inserted, removed or replaced.
fn mistyped(random: &mut Random, line: &str) -> String {
    let mut typed: Vec<char> = line.chars().collect();
    for _ in 0..random.below(5) {
        let at = random.below(typed.len() + 1);
        let key = *random.pick(&['/', ';', ':', ' ', '1', '9', '0', 'C', 'X', 'M', '@', '[', ']', '+', '-', '.', 'S', 'é', 'K', 'T', '*']);
        match random.below(3) {
            0 => typed.insert(at, key),
            1 if at < typed.len() => drop(typed.remove(at)),
            _ if at < typed.len() => typed[at] = key,
            _ => {}
        }
    }
    typed.into_iter().collect()
}

#[test]
fn any_typed_music_gives_items_or_an_error() {
    let cases: Vec<Vec<&str>> = include_str!("../../score-input/tests/input_cases.txt")
        .split("\n== ")
        .map(|case| case.lines().skip(3).filter(|line| !line.is_empty()).take(5).collect::<Vec<_>>())
        .filter(|passes| passes.len() == 5)
        .collect();
    each_seed(2000, |random| {
        let case = random.pick(&cases);
        let typed: Vec<String> = case.iter().map(|line| mistyped(random, line)).collect();
        let passes = Passes { notes: &typed[0], rhythms: &typed[1], marks: &typed[2], beams: &typed[3], slurs: &typed[4] };
        let _items_or_error = score_input::run(&passes, &score_input::Options::default());
    });
}

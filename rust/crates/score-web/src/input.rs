//! The five-pass music input (WinScore's `IN` dialog) through `score-input`.

use score_format::{Item, MusFile};
use score_input::notes::Clef;
use score_input::{run_with_motives, InputError, Motives, Neighbours, Options, Passes, Span, StaffArgs};
use score_render::codes;
use wasm_bindgen::prelude::*;

use crate::Score;

/// A failed pass, with the error's range in UTF-16 code units of that pass's
/// text, as browser text fields count.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PassError {
    /// 1 = notes … 5 = slurs.
    pub pass: usize,
    /// Where the range starts, up to the length of the text.
    pub start: usize,
    /// Where it ends, at or after `start`.
    pub end: usize,
    /// The pass, the column and what is wrong there.
    pub message: String,
}

/// The UTF-16 code units of `text` before `span` and up to its end, all of
/// a character that either lies in belonging to it; past the end of the
/// text, up to there.
fn utf16_range(text: &str, span: Span) -> (usize, usize) {
    let units = |end: usize| text[..end].encode_utf16().count();
    (units(text.floor_char_boundary(span.start)), units(text.ceil_char_boundary(span.end)))
}

/// `err` with its range as offsets into the text of its pass, one of `texts`.
fn pass_error(texts: &[&str; 5], err: &InputError) -> PassError {
    let text = texts[err.pass.number() - 1];
    let (start, end) = utf16_range(text, err.span);
    PassError { pass: err.pass.number(), start, end, message: err.to_string() }
}

/// Whether `item` has code `code` and belongs to staff `staff`.
fn on_staff(item: &Item, code: i32, staff: u8) -> bool {
    item.code() == code && item.param(2) == f32::from(staff)
}

/// What the engine takes from the score for a line of input: the staff's
/// size (P5, 0 = 1), its right end (P6) clipping the range, the clef of the
/// staff's last clef item in the file (treble without one), and what its
/// neighbours have.
fn options(file: &MusFile, line: &InputLine) -> Options {
    let staff = file.items.iter().find(|item| on_staff(item, codes::STAFF, line.staff));
    let size = staff.map(|s| s.param(5)).filter(|&p5| p5 != 0.0).unwrap_or(1.0);
    let right_end = staff.map(|s| s.param(6)).filter(|&p6| p6 > 0.0);
    let clef = file
        .items
        .iter()
        .rev()
        .find(|item| on_staff(item, codes::CLEF, line.staff))
        .map_or(Clef::Treble, |clef| Clef::from_code(clef.param(5) as i32));
    Options {
        staff: line.staff,
        size,
        begin: line.begin,
        end: right_end.map_or(line.end, |right| line.end.min(right)),
        clef,
        staff_end: right_end.unwrap_or(Options::default().staff_end),
        neighbours: Neighbours::from_items(&file.items, line.staff),
    }
}

/// The items one line of input adds to `file`: the staff item `IN n` creates
/// when staff n has none yet, then the line itself. Motives defined in the
/// line are added to `motives`. The error is that of the first pass that
/// cannot be read; `motives` may have changed then.
pub fn line_items(file: &MusFile, line: &InputLine, motives: &mut Motives) -> Result<Vec<Item>, PassError> {
    let texts = line.texts();
    let [notes, rhythms, marks, beams, slurs] = texts;
    let passes = Passes { notes, rhythms, marks, beams, slurs };
    let items = run_with_motives(&passes, &options(file, line), motives).map_err(|err| pass_error(&texts, &err))?;
    let has_staff = file.items.iter().any(|item| on_staff(item, codes::STAFF, line.staff));
    let staff = (!has_staff).then(|| StaffArgs::on(line.staff).staff_item());
    Ok(staff.into_iter().chain(items).collect())
}

/// One line of WinScore's five-pass input: the texts of the passes (notes,
/// rhythms, marks, beams, slurs, each ending with `;`) and where it goes.
#[wasm_bindgen]
pub struct InputLine {
    passes: [String; 5],
    staff: u8,
    begin: f32,
    end: f32,
}

#[wasm_bindgen]
impl InputLine {
    /// A line for staff `staff` (1 to 255) between `begin` and `end` in P3
    /// spaces. A pass without anything is `";"`. Throws unless `passes` has
    /// five strings.
    #[wasm_bindgen(constructor)]
    pub fn new(passes: Vec<String>, staff: u8, begin: f32, end: f32) -> Result<InputLine, JsError> {
        let passes: [String; 5] = passes.try_into().map_err(|_| JsError::new("five input passes expected"))?;
        Ok(InputLine { passes, staff, begin, end })
    }
}

impl InputLine {
    /// The texts of the passes in their order.
    pub fn texts(&self) -> [&str; 5] {
        self.passes.each_ref().map(String::as_str)
    }
}

/// What `checkInput` finds: the number of items the line would add, or the
/// failing pass with the error's range in its text.
#[wasm_bindgen]
pub struct InputCheck {
    /// The items the line would add, its staff included when missing; 0
    /// after an error.
    pub items: usize,
    /// The failing pass, 1 = notes … 5 = slurs; 0 = no error.
    pub pass: usize,
    /// Where the error starts in that pass's text, in UTF-16 units.
    pub start: usize,
    /// Where it ends, exclusive; may equal `start`, as at the text's end.
    pub end: usize,
    /// The pass, the column and what is wrong there; empty without an error.
    #[wasm_bindgen(getter_with_clone)]
    pub message: String,
}

impl From<Result<usize, PassError>> for InputCheck {
    /// The number of items a line would add, or its error, for JavaScript.
    fn from(result: Result<usize, PassError>) -> Self {
        match result {
            Ok(items) => InputCheck { items, pass: 0, start: 0, end: 0, message: String::new() },
            Err(err) => InputCheck { items: 0, pass: err.pass, start: err.start, end: err.end, message: err.message },
        }
    }
}

#[wasm_bindgen]
impl Score {
    /// The highest staff number with a staff item, or `undefined` without
    /// one; WinScore's Input box proposes the staff above it.
    #[wasm_bindgen(js_name = highestStaff)]
    pub fn highest_staff(&self) -> Option<i32> {
        score_render::Document::new(self.0.file()).staves.highest()
    }

    /// Checks one line of five-pass input against this score, its motives
    /// included, without changing it.
    #[wasm_bindgen(js_name = checkInput)]
    pub fn check_input(&self, line: &InputLine) -> InputCheck {
        let mut motives = self.0.motives().clone();
        InputCheck::from(line_items(self.0.file(), line, &mut motives).map(|items| items.len()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(items: &[&[f32]]) -> MusFile {
        MusFile { items: items.iter().map(|params| Item::from_values(params)).collect(), ..MusFile::empty() }
    }

    fn line(notes: &str, rhythms: &str) -> InputLine {
        let passes = [notes, rhythms, ";", ";", ";"].map(str::to_owned).to_vec();
        InputLine::new(passes, 1, 2.0, 200.0).unwrap_or_else(|_| panic!("five passes"))
    }

    fn notes(items: &[Item]) -> Vec<&Item> {
        items.iter().filter(|item| item.code() == 1).collect()
    }

    #[test]
    fn adds_a_staff_when_missing() {
        let items = line_items(&file(&[]), &line("C4/D/E/F;", "4/4/4/4;"), &mut Motives::new()).unwrap();
        assert_eq!(items[0].code(), 8);
        assert_eq!(items[0].param(2), 1.0);
        assert_eq!(items.len(), 5);
    }

    #[test]
    fn pitches_follow_the_clef_in_force() {
        let treble = file(&[&[8.0, 1.0]]);
        let bass = file(&[&[8.0, 1.0], &[3.0, 1.0, 2.0, 0.0, 1.0]]);
        let level = |f: &MusFile| line_items(f, &line("C4;", "4;"), &mut Motives::new()).unwrap()[0].param(4);
        assert_ne!(level(&treble), level(&bass));
    }

    #[test]
    fn a_line_takes_the_staffs_size_and_last_clef() {
        let score = file(&[&[8.0, 1.0, 0.0, 0.0, 0.5], &[3.0, 1.0, 2.0, 0.0, 1.0], &[8.0, 2.0], &[3.0, 1.0, 90.0, 0.0, 0.0]]);
        let options = options(&score, &line(";", ";"));
        assert_eq!((options.staff, options.size, options.begin, options.end), (1, 0.5, 2.0, 200.0));
        assert_eq!(options.clef, Clef::Treble);
        assert_eq!(options.staff_end, Options::default().staff_end);
    }

    #[test]
    fn the_staff_end_clips_the_range() {
        let short = file(&[&[8.0, 1.0, 0.0, 0.0, 0.0, 100.0]]);
        let items = line_items(&short, &line("C4/D/E/F;", "4/4/4/4;"), &mut Motives::new()).unwrap();
        assert!(notes(&items).iter().all(|note| note.param(3) <= 100.0));
    }

    #[test]
    fn motives_outlive_a_line() {
        let score = file(&[&[8.0, 1.0]]);
        let mut motives = Motives::new();
        line_items(&score, &line("C4/A[D/E];", "4/4/4;"), &mut motives).unwrap();
        let recalled = line_items(&score, &line("@A;", "4/4;"), &mut motives).unwrap();
        assert_eq!(notes(&recalled).len(), 2);
        assert!(line_items(&score, &line("@A;", "4/4;"), &mut Motives::new()).is_err());
    }

    #[test]
    fn reports_the_failing_pass_in_utf16() {
        let err = line_items(&file(&[]), &line("C4/D;", "4/Y;"), &mut Motives::new()).unwrap_err();
        assert_eq!(err.pass, 2);
        assert_eq!((err.start, err.end), (2, 3));
        let check = InputCheck::from(Err(err.clone()));
        assert_eq!((check.items, check.pass, check.start, check.end, check.message), (0, 2, 2, 3, err.message));
    }

    #[test]
    fn ranges_count_utf16_units_and_whole_characters() {
        let range = |text, start, end| utf16_range(text, Span { start, end });
        assert_eq!((range("é/x", 3, 4), range("𝄞/x", 5, 6)), ((2, 3), (3, 4)));
        assert_eq!((range("é/x", 0, 1), range("é/x", 1, 1)), ((0, 1), (0, 1)), "an end within a character");
        assert_eq!(range("é/x", 99, 99), (3, 3));
    }
}

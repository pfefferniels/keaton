//! SCORE's input files: what WinScore saves as `INPUT.TMP` (and the SAVE choice at the end of
//! input) and reads back with READ. Example:
//!
//! ```text
//! in 1
//! ;
//! G3/G4/D4/B3;
//! SX4;
//! ;
//! 2B;
//! 1+4;
//! ```
//!
//! Line 1 is the `IN` command, line 2 the input range (`begin end`, or `;` for the default),
//! then the five passes, each ending at its first `;` and possibly continued over lines.
//! A file may hold several such blocks, entered one after the other into the same score, and
//! between them lines starting with `!` that stand for other commands (`!SP n`, the spacing
//! staff, is not supported yet).

use std::collections::HashMap;
use std::fmt;

use score_format::Item;

use crate::notes::Clef;
use crate::{run_with_motives, ErrorKind, InputError, Motives, Neighbours, Options, Pass, Passes, Span};

const PASS_COUNT: usize = 5;

/// `IN a b c d e`: the staff's number, left end, vertical offset, size factor and right
/// end (P2 to P6 of the staff item). Zeros mean the defaults (left end 0, no offset, size
/// 1, right end 200).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StaffArgs {
    pub number: u8,
    pub left: f32,
    pub offset: f32,
    pub size: f32,
    pub right: f32,
}

impl StaffArgs {
    /// `IN n` with all other values left at 0.
    pub fn on(number: u8) -> Self {
        Self { number, left: 0.0, offset: 0.0, size: 0.0, right: 0.0 }
    }

    /// The code-8 staff item IN creates when staff `number` does not exist yet; the engine
    /// stores the values as typed, zeros included.
    pub fn staff_item(&self) -> Item {
        Item::from_values(&[8.0, f32::from(self.number), self.left, self.offset, self.size, self.right])
    }
}

/// One `IN` block, as typed.
#[derive(Debug, Clone, PartialEq)]
pub struct InputLine {
    pub staff: StaffArgs,
    /// The input range (P3), if one is given.
    pub range: Option<(f32, f32)>,
    /// The five passes in order, each with its `;`.
    pub passes: [String; PASS_COUNT],
}

/// A part of an input file.
#[derive(Debug, Clone, PartialEq)]
pub enum Step {
    /// A line of music.
    Line(InputLine),
    /// A command between blocks, without its `!`.
    Command(String),
}

/// An input file; it has at least one step when it comes from [`InputFile::parse`].
#[derive(Debug, Clone, PartialEq)]
pub struct InputFile {
    pub steps: Vec<Step>,
}

/// Why a text is no input file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileError {
    /// A block starts with something other than `IN`, or the file is empty.
    NoInCommand,
    /// A word on a block's first two lines that is no number.
    BadNumber(String),
    /// The text ends before the `;` of this pass (1 to 5).
    MissingPass(usize),
}

impl fmt::Display for FileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            FileError::NoInCommand => write!(f, "the first line must be an IN command"),
            FileError::BadNumber(text) => write!(f, "not a number: {text:?}"),
            FileError::MissingPass(n) => write!(f, "pass {n} is missing or does not end with ';'"),
        }
    }
}

impl std::error::Error for FileError {}

/// The number `text` stands for, as [`f32`] parses it; fails with [`FileError::BadNumber`].
fn number(text: &str) -> Result<f32, FileError> {
    text.parse().map_err(|_| FileError::BadNumber(text.to_string()))
}

/// `"IN" { number }` with spaces or commas between them, `IN` in either case. Numbers
/// left out are 0, more than five are ignored, and the staff number is brought into 1 to
/// 255.
///
/// # Errors
///
/// [`FileError::NoInCommand`] and [`FileError::BadNumber`].
fn staff_args(line: &str) -> Result<StaffArgs, FileError> {
    let mut words = line.split(|c: char| c.is_whitespace() || c == ',').filter(|w| !w.is_empty());
    if !words.next().is_some_and(|w| w.eq_ignore_ascii_case("IN")) {
        return Err(FileError::NoInCommand);
    }
    let values = words.map(number).collect::<Result<Vec<f32>, _>>()?;
    let value = |i: usize| values.get(i).copied().unwrap_or(0.0);
    Ok(StaffArgs { number: value(0).max(1.0) as u8, left: value(1), offset: value(2), size: value(3), right: value(4) })
}

/// `begin end`, with spaces, commas or semicolons between them; more numbers are ignored.
/// `None` for fewer than two. Fails with [`FileError::BadNumber`].
fn input_range(line: &str) -> Result<Option<(f32, f32)>, FileError> {
    let values = line
        .split(|c: char| c.is_whitespace() || c == ',' || c == ';')
        .filter(|w| !w.is_empty())
        .map(number)
        .collect::<Result<Vec<f32>, _>>()?;
    Ok(match values[..] {
        [begin, end, ..] => Some((begin, end)),
        _ => None,
    })
}

impl InputLine {
    /// One block from the start of `text`: a line for [`staff_args`], one for
    /// [`input_range`], then five passes of any number of lines, each up to its first
    /// `;`. Returns it and the text after the last `;`.
    ///
    /// # Errors
    ///
    /// [`FileError::MissingPass`], and those of the two lines.
    fn parse(text: &str) -> Result<(Self, &str), FileError> {
        let mut lines = text.splitn(3, '\n');
        let staff = staff_args(lines.next().unwrap_or(""))?;
        let range = input_range(lines.next().unwrap_or(""))?;
        let mut rest = lines.next().unwrap_or("");
        let mut passes = Vec::with_capacity(PASS_COUNT);
        for n in 1..=PASS_COUNT {
            let end = rest.find(';').ok_or(FileError::MissingPass(n))?;
            passes.push(rest[..=end].trim().to_string());
            rest = &rest[end + 1..];
        }
        let passes = passes.try_into().map_err(|_| FileError::MissingPass(PASS_COUNT))?;
        Ok((Self { staff, range, passes }, rest))
    }

    /// The five texts for [`crate::run`].
    pub fn passes(&self) -> Passes<'_> {
        let [notes, rhythms, marks, beams, slurs] = &self.passes;
        Passes { notes, rhythms, marks, beams, slurs }
    }

    /// Staff, size and range for [`crate::run`] on a staff created by these IN arguments; the
    /// range ends at the staff's right end if that is shorter.
    pub fn options(&self) -> Options {
        self.options_on(&self.staff, Clef::Treble)
    }

    /// The options for this block on the staff that `staff` created, with `clef` in force.
    fn options_on(&self, staff: &StaffArgs, clef: Clef) -> Options {
        let default = Options::default();
        let (begin, mut end) = self.range.unwrap_or((default.begin, default.end));
        if staff.right > 0.0 {
            end = end.min(staff.right);
        }
        let size = if staff.size == 0.0 { 1.0 } else { staff.size };
        let staff_end = if staff.right > 0.0 { staff.right } else { default.staff_end };
        Options { staff: self.staff.number, size, begin, end, clef, staff_end, neighbours: Neighbours::defaults(self.staff.number) }
    }
}

impl InputFile {
    /// Reads a whole file: blocks and lines that start with `!`, in any order, with blank
    /// lines between them. The passes themselves are not read.
    ///
    /// # Errors
    ///
    /// The first mistake in a block's form, and [`FileError::NoInCommand`] for a file
    /// without any step.
    pub fn parse(text: &str) -> Result<Self, FileError> {
        let text = text.replace("\r\n", "\n");
        let mut rest = text.trim_start_matches('\n');
        let mut steps = Vec::new();
        while !rest.trim().is_empty() {
            let (step, tail) = match rest.strip_prefix('!') {
                Some(command) => {
                    let (line, tail) = command.split_once('\n').unwrap_or((command, ""));
                    (Step::Command(line.trim().to_string()), tail)
                }
                None => InputLine::parse(rest).map(|(line, tail)| (Step::Line(line), tail))?,
            };
            steps.push(step);
            rest = tail.trim_start_matches(['\n', ' ']);
        }
        if steps.is_empty() {
            return Err(FileError::NoInCommand);
        }
        Ok(Self { steps })
    }

    /// The items of all blocks, as the engine leaves them: a staff item where IN creates a
    /// staff, then the line's items. A later line on the same staff starts in the clef the
    /// staff's last clef item set, and motives carry over.
    ///
    /// # Errors
    ///
    /// The first mistake in a pass, and [`ErrorKind::Unsupported`] for a command between
    /// blocks. The error does not tell which block it is in.
    pub fn items(&self) -> Result<Vec<Item>, InputError> {
        let mut items: Vec<Item> = Vec::new();
        let mut staves: HashMap<u8, StaffArgs> = HashMap::new();
        let mut motives = Motives::new();
        for step in &self.steps {
            let line = match step {
                Step::Line(line) => line,
                Step::Command(command) => {
                    return Err(InputError::new(Pass::Notes, Span::default(), ErrorKind::Unsupported(command.clone())));
                }
            };
            let number = line.staff.number;
            if let std::collections::hash_map::Entry::Vacant(slot) = staves.entry(number) {
                slot.insert(line.staff);
                items.push(line.staff.staff_item());
            }
            let clef = current_clef(&items, number);
            let options = Options { neighbours: Neighbours::from_items(&items, number), ..line.options_on(&staves[&number], clef) };
            items.extend(run_with_motives(&line.passes(), &options, &mut motives)?);
        }
        Ok(items)
    }
}

/// The clef of the staff's last clef item (treble if it has none).
fn current_clef(items: &[Item], staff: u8) -> Clef {
    items
        .iter()
        .rev()
        .find(|item| item.code() == 3 && item.param(2) as u8 == staff)
        .map_or(Clef::Treble, |item| Clef::from_code(item.param(5) as i32))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_block_is_two_lines_and_five_passes() {
        let file = InputFile::parse("in 2 5, 0 .75 150\r\n10 120;\r\nC4/\r\nD; 4;\n;;; \n\nIN\n\nR;4;;;;").unwrap();
        let [Step::Line(first), Step::Line(second)] = &file.steps[..] else { panic!("{file:?}") };
        assert_eq!(first.staff, StaffArgs { number: 2, left: 5.0, offset: 0.0, size: 0.75, right: 150.0 });
        assert_eq!(first.range, Some((10.0, 120.0)));
        assert_eq!(first.passes, ["C4/\nD;", "4;", ";", ";", ";"]);
        assert_eq!((second.staff, second.range), (StaffArgs::on(1), None));
    }

    #[test]
    fn mistakes_in_the_form_of_a_file() {
        let error = |text| InputFile::parse(text).unwrap_err();
        assert!(["", " \n", "C4;4;;;;"].iter().all(|text| error(text) == FileError::NoInCommand));
        assert_eq!(error("IN x\n;\n;;;;;"), FileError::BadNumber("x".into()));
        assert_eq!(error("IN 1\n1 b\n;;;;;"), FileError::BadNumber("b".into()));
        assert_eq!(error("IN 1\n;\nC4;4;"), FileError::MissingPass(3));
    }

    #[test]
    fn commands_are_read_but_not_run() {
        let file = InputFile::parse("!SP 2\n\nIN 1\n;\n;;;;;").unwrap();
        assert_eq!(file.steps[0], Step::Command("SP 2".into()));
        assert_eq!(file.items().unwrap_err().kind, ErrorKind::Unsupported("SP 2".into()));
    }

    #[test]
    fn the_range_ends_with_the_staff() {
        let options = |text| match &InputFile::parse(text).unwrap().steps[0] {
            Step::Line(line) => line.options(),
            other => panic!("{other:?}"),
        };
        let short = options("IN 1 0 0 0 150\n10 180\n;;;;;");
        assert_eq!((short.begin, short.end, short.staff_end, short.size), (10.0, 150.0, 150.0, 1.0));
        let full = options("IN 3\n;\n;;;;;");
        assert_eq!((full.staff, full.begin, full.end, full.staff_end), (3, 2.0, 200.0, 200.0));
    }

    #[test]
    fn a_later_line_goes_on_in_the_clef_of_its_staff() {
        let items = InputFile::parse("IN 1\n;\nBA/C3;4;;;;\nIN 1\n;\nC3;4;;;;").unwrap().items().unwrap();
        assert_eq!(items.iter().map(Item::code).collect::<Vec<_>>(), [8, 3, 1, 1]);
        assert_eq!(items[2].param(4), items[3].param(4));
    }
}

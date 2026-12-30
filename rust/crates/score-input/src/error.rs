use std::fmt;

/// The five passes of SCORE's input procedure, in the order they are typed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Pass {
    Notes,
    Rhythms,
    Marks,
    Beams,
    Slurs,
}

impl Pass {
    /// The passes in order.
    pub const ALL: [Pass; 5] = [Pass::Notes, Pass::Rhythms, Pass::Marks, Pass::Beams, Pass::Slurs];

    /// The pass's number, 1 to 5.
    pub fn number(self) -> usize {
        self as usize + 1
    }

    /// What the pass is called in messages.
    pub fn name(self) -> &'static str {
        match self {
            Pass::Notes => "notes",
            Pass::Rhythms => "rhythms",
            Pass::Marks => "marks",
            Pass::Beams => "beams",
            Pass::Slurs => "slurs",
        }
    }
}

/// Byte range `start..end` in the text of one pass.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct Span {
    pub start: usize,
    pub end: usize,
}

impl Span {
    /// The range `start..end`.
    pub fn new(start: usize, end: usize) -> Self {
        Self { start, end }
    }

    /// The one byte at `pos`, which may be the end of the text.
    pub fn at(pos: usize) -> Self {
        Self::new(pos, pos + 1)
    }
}

/// What is wrong with a text.
#[derive(Debug, Clone, PartialEq)]
pub enum ErrorKind {
    /// A character or word that cannot stand there, or `end of entry` when more must
    /// follow.
    Unexpected(String),
    /// The pass text does not end with a semicolon.
    MissingSemicolon,
    /// A number was expected, as after `X` or a mark's name.
    ExpectedNumber,
    /// A number beyond what the entry can hold; the text says of what (`measures`, `dots`).
    OutOfRange(String),
    /// A repeat (an empty entry, `X`, `Z`, `=`) that reaches back before the first entry.
    NothingToRepeat,
    /// `@x` names a motive that is not defined.
    UnknownMotive(char),
    /// Pass 3 marks a note in a line without any, or a slur of pass 5 starts at a note
    /// number that does not exist.
    NoSuchNote(f32),
    /// Something the engine can do that this crate does not: a command in an input file.
    Unsupported(String),
}

impl fmt::Display for ErrorKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ErrorKind::Unexpected(text) => write!(f, "unexpected {text:?}"),
            ErrorKind::MissingSemicolon => write!(f, "the pass must end with ';'"),
            ErrorKind::ExpectedNumber => write!(f, "expected a number"),
            ErrorKind::OutOfRange(what) => write!(f, "{what} out of range"),
            ErrorKind::NothingToRepeat => write!(f, "nothing to repeat"),
            ErrorKind::UnknownMotive(name) => write!(f, "motive {name} is not defined"),
            ErrorKind::NoSuchNote(n) => write!(f, "there is no note {n}"),
            ErrorKind::Unsupported(what) => write!(f, "not supported yet: {what}"),
        }
    }
}

/// A text that a pass does not accept.
#[derive(Debug, Clone, PartialEq)]
pub struct InputError {
    pub pass: Pass,
    /// Where in the pass's typed text; 0..0 for an error that has no one place there
    /// (`NoSuchNote`, `Unsupported`).
    pub span: Span,
    pub kind: ErrorKind,
}

impl InputError {
    /// The error `kind` of `pass` at `span`.
    pub fn new(pass: Pass, span: Span, kind: ErrorKind) -> Self {
        Self { pass, span, kind }
    }
}

impl fmt::Display for InputError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "pass {} ({}), column {}: {}",
            self.pass.number(),
            self.pass.name(),
            self.span.start + 1,
            self.kind
        )
    }
}

impl std::error::Error for InputError {}

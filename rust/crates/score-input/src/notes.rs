//! Pass 1: notes, rests, barlines, clefs, key signatures, meters and the switches between them.
//!
//! The engine's item parser. The text has been through the reader (reader.rs), and scan.rs
//! splits it into items; spaces inside an item are passed over.

use crate::error::{ErrorKind, InputError, Pass};
use crate::motives::Motives;
use crate::scan::{entries, recall_parts, Cursor, Entry};

const PASS: Pass = Pass::Notes;

/// The letter of a note name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Letter {
    C,
    D,
    E,
    F,
    G,
    A,
    B,
}

impl Letter {
    /// The letter typed as `byte`, `None` for another character.
    fn from_byte(byte: u8) -> Option<Self> {
        Some(match byte {
            b'C' => Letter::C,
            b'D' => Letter::D,
            b'E' => Letter::E,
            b'F' => Letter::F,
            b'G' => Letter::G,
            b'A' => Letter::A,
            b'B' => Letter::B,
            _ => return None,
        })
    }

    /// The letter as typed.
    fn byte(self) -> u8 {
        b"CDEFGAB"[self as usize]
    }

    /// Diatonic step within the octave, C = 0.
    pub fn step(self) -> i32 {
        self as i32
    }

    /// The letter `step` diatonic steps above (or, if negative, below) a C.
    pub fn from_step(step: i32) -> Self {
        [Letter::C, Letter::D, Letter::E, Letter::F, Letter::G, Letter::A, Letter::B][step.rem_euclid(7) as usize]
    }
}

/// Accidentals, numbered as in the right digit of a note's P5.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Accidental {
    Flat = 1,
    Sharp = 2,
    Natural = 3,
    DoubleFlat = 4,
    DoubleSharp = 5,
    QuarterFlat = 6,
    ThreeQuarterFlat = 7,
    QuarterSharp = 8,
    ThreeQuarterSharp = 9,
}

impl Accidental {
    /// The right digit of P5.
    pub fn code(self) -> i32 {
        self as i32
    }

    /// The accidental with this code; `None` outside 1 to 9.
    pub fn from_code(code: i32) -> Option<Self> {
        use Accidental::*;
        [Flat, Sharp, Natural, DoubleFlat, DoubleSharp, QuarterFlat, ThreeQuarterFlat, QuarterSharp, ThreeQuarterSharp]
            .into_iter()
            .find(|a| a.code() == code)
    }
}

/// How a note without an octave number finds its octave.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum OctaveMode {
    /// `O`: keep the current octave.
    Ordinary,
    /// `P`: take the octave that gives the smallest step from the previous note.
    Proximity,
}

/// Up or down: a jump (`U`/`J`), the octave added to a dyad (`+`/`-`), a rest moved off the
/// middle (`RU`/`RD`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Direction {
    Up,
    Down,
}

/// An octave digit or a jump (`U` up, `J` down) after the note letter; they act in the
/// order typed, so `C4U` is C5 and `CU4` is C4.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum OctaveMark {
    Digit(u8),
    Jump(Direction),
}

/// A note as typed. Without a digit its octave depends on the notes before it.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct NoteName {
    pub mode: Option<OctaveMode>,
    pub letter: Letter,
    pub accidental: Option<Accidental>,
    /// `(`: the accidental is drawn in parentheses.
    pub cautionary: bool,
    pub octave: Vec<OctaveMark>,
    /// `+`/`-`: the note together with its octave above or below.
    pub dyad: Option<Direction>,
}

impl NoteName {
    /// The plain note `letter`, without any mark.
    pub fn new(letter: Letter) -> Self {
        NoteName { mode: None, letter, accidental: None, cautionary: false, octave: Vec::new(), dyad: None }
    }

    /// Whether an octave number is among the marks.
    pub fn has_digit(&self) -> bool {
        self.octave.iter().any(|mark| matches!(mark, OctaveMark::Digit(_)))
    }

    /// Whether a jump is among the marks.
    pub fn has_jump(&self) -> bool {
        self.octave.iter().any(|mark| matches!(mark, OctaveMark::Jump(_)))
    }

    /// The octave number typed last, if the octave marks end with one.
    pub fn final_digit(&self) -> Option<u8> {
        match self.octave.last() {
            Some(OctaveMark::Digit(d)) => Some(*d),
            _ => None,
        }
    }
}

/// What a rest is drawn as.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RestKind {
    Normal,
    /// `RW`: a whole rest centred in its measure.
    Whole,
    /// `RI`.
    Invisible,
    /// `RF`.
    Fermata,
    /// `RP`: a measure-repeat sign centred in its measure.
    RepeatSign,
    /// `Rn`: a rest for n measures with the number n above it: a whole rest centred in its
    /// measure, from four measures on a bar rest spread over the measure.
    Measures(u8),
}

/// A rest without its rhythm.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Rest {
    pub kind: RestKind,
    /// `RU`, `RD`, `RFU`, `RFD`: six steps above or below the middle.
    pub shift: Option<Direction>,
}

impl Rest {
    /// A rest of `kind` in the middle of the staff.
    pub fn new(kind: RestKind) -> Self {
        Rest { kind, shift: None }
    }
}

/// Barline types, numbered as in a barline's P5.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BarStyle {
    Single = 0,
    Double = 1,
    Heavy = 2,
    LeftRepeat = 3,
    RightRepeat = 4,
    DoubleRepeat = 5,
    Dashed = 7,
    /// Stored as a negative P4 and no P5.
    Invisible = 9,
}

impl BarStyle {
    /// P5 of the barline, but for an invisible one.
    pub fn code(self) -> i32 {
        self as i32
    }
}

/// Clefs, numbered as in a clef's P5.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Clef {
    Treble = 0,
    Bass = 1,
    Alto = 2,
    Tenor = 3,
    Percussion = 4,
}

impl Clef {
    /// P5 of the clef item.
    pub fn code(self) -> i32 {
        self as i32
    }

    /// The clef of a clef item's P5 (treble for codes it does not know).
    pub fn from_code(code: i32) -> Self {
        match code {
            1 => Clef::Bass,
            2 => Clef::Alto,
            3 => Clef::Tenor,
            4 => Clef::Percussion,
            _ => Clef::Treble,
        }
    }

    /// Scale steps from a pitch's treble-clef level to its level on this clef's staff.
    pub fn level_offset(self) -> i32 {
        match self {
            Clef::Treble | Clef::Percussion => 0,
            Clef::Bass => 12,
            Clef::Alto => 6,
            Clef::Tenor => 8,
        }
    }
}

/// A key signature of `count` sharps or flats, with `naturals` that many naturals in their
/// place. `count` 0 (`K0S`) makes no item.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct KeySignature {
    pub count: u8,
    pub sharps: bool,
    pub naturals: bool,
}

/// A time signature.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Meter {
    Common,
    Cut,
    /// P5 and P6 of the meter item; a single number n is stored as (0, n).
    Fraction(i32, i32),
}

/// `SU`, `SD`, `SO`: stems up, down, or as the notes' levels ask.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StemMode {
    Up,
    Down,
    Ordinary,
}

/// `S0`, `S+`, `S-`: notes stand on their own staff, on the one above or on the one below.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StaffShift {
    Main,
    Above,
    Below,
}

/// A barline as typed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Bar {
    pub style: BarStyle,
    /// Staves spanned; the previous barline's number when none is typed.
    pub span: Option<u8>,
}

/// What an item of pass 1 stands for.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum NoteEntry {
    Chord(Vec<NoteName>),
    Rest(Rest),
    Bar(Bar),
    Clef(Clef),
    /// `-TR`, `-BA`, ...: later notes are read in this clef; the staff's clef stays.
    InputClef(Clef),
    Key(KeySignature),
    Meter(Meter),
    /// `T`: the last meter typed (in this line or an earlier one) again.
    LastMeter,
    Stems(StemMode),
    Staff(StaffShift),
    /// `Q+` cue-size notes from here on, `Q-` or `Q0` normal ones again.
    Cue(bool),
    /// `Xn m`, `Zn m`, `REPn m`, or `Xn` after an item (n = 1): the last `items` items
    /// repeated so that there are `times` in all; `X` drops accidentals, `Z` keeps them.
    Repeat { items: u32, times: u32, keep_accidentals: bool },
    /// `=` (typed `.`, accidentals dropped) or `==` (typed `..`, kept): the item before the
    /// previous one again.
    RepeatChord { keep_accidentals: bool },
    /// `@Xn`: motive X again, transposed by n steps.
    Recall { name: char, steps: i32, joins: Join },
    /// `Xn` without its count: the parser returns a token 0.
    ZeroToken,
}

/// How a recall `@X` inside an item joins what precedes it. The tokenizer puts the motive's
/// text in place of the call and starts the item there, so the item's text before `@` is
/// lost, but a chord it continued goes on with the motive's first note.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Join {
    /// A call on its own.
    Separate,
    /// After `:`: the motive's first note is a further note of the chord.
    ChordMember,
    /// `]@X`, a call right after a definition: it replaces the definition's last note.
    LastNote,
}

/// A value read from a text, and where it was typed.
#[derive(Debug, Clone, PartialEq)]
pub struct Spanned<T> {
    pub value: T,
    /// The number of its item in the text, from 0.
    pub entry: usize,
    /// Its item in the text the reader left.
    pub span: crate::Span,
    /// The motive this entry defines, if it stands between `X[` and `]`.
    pub motive: Option<char>,
}

/// The items of a pass-1 text as the reader leaves it, in order; an item with a repeat
/// suffix (`C4X3`) gives two. Items are separated by `/` or `,` and end at the first `;`.
/// Notes that a repeat or a recall adds are not entered here. Motive definitions are only
/// marked.
///
/// # Errors
///
/// The first item that cannot be read, or [`ErrorKind::MissingSemicolon`].
pub fn parse(text: &str, motives: &mut Motives) -> Result<Vec<Spanned<NoteEntry>>, InputError> {
    let parsed: Vec<Vec<Spanned<NoteEntry>>> = entries(text, PASS, motives)?
        .iter()
        .enumerate()
        .map(|(index, entry)| {
            let spanned = |value| Spanned { value, entry: index, span: entry.span(), motive: entry.motive };
            parse_entry(entry).map(|values| values.into_iter().map(spanned).collect())
        })
        .collect::<Result<_, _>>()?;
    Ok(parsed.into_iter().flatten().collect())
}

/// One item, its spaces passed over: usually one entry, two with a repeat suffix (`C4X3`).
/// The first characters tell what it is:
///
/// - nothing: the item before again;
/// - `@`: a motive ([`recall_parts`]), also inside the item ([`joined_recall`]);
/// - `A` to `G`: a word ([`note_word`]), else a [`chord`]; `O`, `P`: a [`chord`];
/// - `PR`: the percussion clef; `-`: an input clef ([`input_clef`]);
/// - `K`: a [`key`]; `M`: a [`bar`]; `R`: a [`rest`]; `0` to `9`: a [`meter`];
/// - `S`: a [`switch`]; `T`: a clef or meter ([`t_item`]); `Q`: a [`cue`];
/// - `=`, `.`: a [`chord_repeat`]; `X`, `Z`: a [`group_repeat`].
///
/// # Errors
///
/// Those of the functions named, and [`ErrorKind::Unexpected`] for any other first
/// character, for text behind what they read and for an `X` or `Z` without `[` or 1 to 9
/// after it.
fn parse_entry(entry: &Entry) -> Result<Vec<NoteEntry>, InputError> {
    if let Some((name, steps)) = recall_parts(&entry.text) {
        return Ok(vec![NoteEntry::Recall { name, steps: steps.round() as i32, joins: Join::Separate }]);
    }
    if let Some(at) = entry.text.find('@') {
        return joined_recall(entry, at);
    }
    check_repeat_letters(entry)?;
    let mut c = entry.spaced_cursor(PASS);
    if c.at_end() {
        return Ok(vec![NoteEntry::Repeat { items: 1, times: 2, keep_accidentals: false }]);
    }
    let first = c.peek().unwrap_or(b' ');
    let (value, suffix) = match first {
        b'A'..=b'G' => match note_word(&mut c) {
            Some(word) => (word, None),
            None => chord(&mut c)?,
        },
        b'O' => chord(&mut c)?,
        b'P' if c.peek_at(1) == Some(b'R') => (word(&mut c, 2, NoteEntry::Clef(Clef::Percussion)), None),
        b'P' => chord(&mut c)?,
        b'K' => (key(&mut c)?, None),
        b'M' => (NoteEntry::Bar(bar(&mut c)?), None),
        b'R' => rest(&mut c)?,
        b'S' => (switch(&mut c)?, None),
        b'T' => (t_item(&mut c)?, None),
        b'X' | b'Z' => (group_repeat(&mut c)?, None),
        b'-' => (input_clef(&mut c), None),
        b'=' | b'.' => (chord_repeat(&mut c)?, None),
        b'Q' => (cue(&mut c), None),
        b'0'..=b'9' => (meter(&mut c)?, None),
        _ => return Err(c.unexpected()),
    };
    c.finish()?;
    Ok(std::iter::once(value).chain(suffix).collect())
}

/// A call at byte `at` of an item: the chord notes before the last `:` stay, the rest
/// before `@` is lost (see [`Join`]).
///
/// # Errors
///
/// [`ErrorKind::Unexpected`] at the `@` when no letter follows, or something other than a
/// number after that; those of [`chord`] for the notes that stay.
fn joined_recall(entry: &Entry, at: usize) -> Result<Vec<NoteEntry>, InputError> {
    let (before, call) = entry.text.split_at(at);
    let error = || InputError::new(PASS, crate::Span::at(entry.start + at), ErrorKind::Unexpected(call.into()));
    let (name, steps) = recall_parts(call).ok_or_else(error)?;
    let recall = |joins| NoteEntry::Recall { name, steps: steps.round() as i32, joins };
    if before == "]" {
        return Ok(vec![recall(Join::LastNote)]);
    }
    match before.rfind(':') {
        Some(colon) => {
            let chord_text = Entry { text: before[..colon].to_string(), ..entry.clone() };
            let mut c = chord_text.spaced_cursor(PASS);
            let (chord, _) = chord(&mut c)?;
            c.finish()?;
            Ok(vec![chord, recall(Join::ChordMember)])
        }
        None => Ok(vec![recall(Join::Separate)]),
    }
}

/// Fails with [`ErrorKind::Unexpected`] at the first `X` or `Z` that is not followed by
/// `[` or a digit 1 to 9.
fn check_repeat_letters(entry: &Entry) -> Result<(), InputError> {
    let bytes = entry.text.as_bytes();
    let bad = bytes
        .iter()
        .enumerate()
        .find(|&(i, &b)| matches!(b, b'X' | b'Z') && !matches!(bytes.get(i + 1), Some(b'[' | b'1'..=b'9')));
    match bad {
        Some((i, _)) => Err(InputError::new(PASS, crate::Span::at(entry.start + i), ErrorKind::Unexpected(char::from(bytes[i]).into()))),
        None => Ok(()),
    }
}

/// `entry`, for a word of `len` characters: takes them and the rest of the item, which the
/// parser ignores.
fn word(c: &mut Cursor, len: usize, entry: NoteEntry) -> NoteEntry {
    c.skip(len);
    c.skip_rest();
    entry
}

/// Items that start with a note letter: `BA`, `AL`, and `C?M`, `C?T` (common and cut time,
/// whatever the second character). `None`, with nothing taken, for a note.
fn note_word(c: &mut Cursor) -> Option<NoteEntry> {
    let entry = match (c.peek(), c.peek_at(1), c.peek_at(2)) {
        (Some(b'B'), Some(b'A'), _) => NoteEntry::Clef(Clef::Bass),
        (Some(b'A'), Some(b'L'), _) => NoteEntry::Clef(Clef::Alto),
        (Some(b'C'), Some(_), Some(b'M')) => NoteEntry::Meter(Meter::Common),
        (Some(b'C'), Some(_), Some(b'T')) => NoteEntry::Meter(Meter::Cut),
        _ => return None,
    };
    Some(word(c, 0, entry))
}

/// `note { ":" note }`; a repeat suffix on the last note repeats the chord. Fails as
/// [`note`] does.
fn chord(c: &mut Cursor) -> Result<(NoteEntry, Option<NoteEntry>), InputError> {
    let mut notes = Vec::new();
    loop {
        let (name, suffix) = note(c)?;
        notes.push(name);
        if suffix.is_some() || !c.eat(b':') {
            return Ok((NoteEntry::Chord(notes), suffix));
        }
    }
}

/// `{ "O" | "P" } letter round { ("U" | "J") round }`, where a round is
/// `{ accidental } [ digit ] [ "+" | "-" ] [ suffix ]`. The note ends at a `:`, at the end
/// of the item or with a suffix, which is returned with it.
///
/// The accidentals of all rounds make one: `F`, `S` and `N` set 1, 2 and 3, the same
/// letter again adds 3 (`FF` is a double flat), and the note's own letter before any of
/// them adds 1 (`BB` is B flat). `(` before them puts the accidental in parentheses.
///
/// # Errors
///
/// [`ErrorKind::Unexpected`] for a missing letter or anything that cannot follow, and
/// [`ErrorKind::OutOfRange`] for an accidental code above 9.
fn note(c: &mut Cursor) -> Result<(NoteName, Option<NoteEntry>), InputError> {
    let mut mode = None;
    while let Some(prefix) = octave_mode(c) {
        mode = Some(prefix);
    }
    let letter = c.peek().and_then(Letter::from_byte).ok_or_else(|| c.unexpected())?;
    c.bump();
    let mut name = NoteName { mode, ..NoteName::new(letter) };
    let mut accidental = 0;
    // Typing this letter again changes the accidental: the note letter, after an
    // accidental that accidental's letter.
    let mut repeated = letter.byte();
    loop {
        match c.peek() {
            None | Some(b':') => break,
            Some(next) if next == repeated => {
                c.bump();
                accidental += if repeated == letter.byte() { 1 } else { 3 };
                continue;
            }
            // Parentheses only before a letter accidental: `CF(` is rejected.
            Some(b'(') if repeated == letter.byte() => {
                c.bump();
                name.cautionary = true;
                continue;
            }
            Some(next @ (b'F' | b'S' | b'N')) => {
                c.bump();
                accidental = match next {
                    b'F' => 1,
                    b'S' => 2,
                    _ => 3,
                };
                repeated = next;
                continue;
            }
            Some(_) => {}
        }
        if let Some(digit) = c.digit() {
            name.octave.push(OctaveMark::Digit(digit));
        }
        if let Some(direction) = direction(c, b'+', b'-') {
            name.dyad = Some(direction);
        }
        if let Some(suffix) = repeat_suffix(c)? {
            name.accidental = accidental_code(c, accidental)?;
            return Ok((name, Some(suffix)));
        }
        match direction(c, b'U', b'J') {
            Some(jump) => name.octave.push(OctaveMark::Jump(jump)),
            None if c.at_end() || c.peek() == Some(b':') => break,
            None => return Err(c.unexpected()),
        }
    }
    name.accidental = accidental_code(c, accidental)?;
    Ok((name, None))
}

/// The accidental the letters of a note add up to, `None` for 0. Fails with
/// [`ErrorKind::OutOfRange`] above 9.
fn accidental_code(c: &Cursor, code: i32) -> Result<Option<Accidental>, InputError> {
    match code {
        0 => Ok(None),
        code => Accidental::from_code(code).map(Some).ok_or_else(|| c.error_here(ErrorKind::OutOfRange("accidental".into()))),
    }
}

/// `O` or `P`, if one follows.
fn octave_mode(c: &mut Cursor) -> Option<OctaveMode> {
    if c.eat(b'O') {
        Some(OctaveMode::Ordinary)
    } else if c.eat(b'P') {
        Some(OctaveMode::Proximity)
    } else {
        None
    }
}

/// The character `up` or `down`, if one follows.
fn direction(c: &mut Cursor, up: u8, down: u8) -> Option<Direction> {
    if c.eat(up) {
        Some(Direction::Up)
    } else if c.eat(down) {
        Some(Direction::Down)
    } else {
        None
    }
}

/// `Xn` or `Zn` after an item: n of it in all. `None` when neither follows. Fails with
/// [`ErrorKind::ExpectedNumber`] without n.
fn repeat_suffix(c: &mut Cursor) -> Result<Option<NoteEntry>, InputError> {
    let keep_accidentals = match c.peek() {
        Some(b'X') => false,
        Some(b'Z') => true,
        _ => return Ok(None),
    };
    c.bump();
    let times = c.integer().ok_or_else(|| c.error_here(ErrorKind::ExpectedNumber))?;
    Ok(Some(NoteEntry::Repeat { items: 1, times, keep_accidentals }))
}

/// `( "X" | "Z" ) n [ m ]`, as [`repeat_counts`] reads the counts.
fn group_repeat(c: &mut Cursor) -> Result<NoteEntry, InputError> {
    let keep_accidentals = c.bump() == Some(b'Z');
    repeat_counts(c, keep_accidentals)
}

/// `n [ m ]`: the last n items, m times in all; without m the engine's token 0. Fails with
/// [`ErrorKind::ExpectedNumber`] without n.
fn repeat_counts(c: &mut Cursor, keep_accidentals: bool) -> Result<NoteEntry, InputError> {
    let items = c.integer().ok_or_else(|| c.error_here(ErrorKind::ExpectedNumber))?;
    Ok(match c.integer() {
        Some(times) => NoteEntry::Repeat { items, times, keep_accidentals },
        None => NoteEntry::ZeroToken,
    })
}

/// `"R" [ "I" | "P" | "W" [ud] | "F" [ud] | ud | n ] [ suffix ]`, where `ud` is `U` or
/// `D`, or `"REP" n [ m ]`. `R0` and `RWU` are `RW`.
///
/// # Errors
///
/// [`ErrorKind::OutOfRange`] for more than 255 measures, and those of [`repeat_suffix`] and
/// [`repeat_counts`].
fn rest(c: &mut Cursor) -> Result<(NoteEntry, Option<NoteEntry>), InputError> {
    c.bump();
    if c.eat_word("EP") {
        return Ok((repeat_counts(c, false)?, None));
    }
    let shift = |c: &mut Cursor| direction(c, b'U', b'D');
    let kind = |c: &mut Cursor, kind| {
        c.bump();
        NoteEntry::Rest(Rest::new(kind))
    };
    let rest = match c.peek() {
        Some(b'I') => kind(c, RestKind::Invisible),
        Some(b'P') => kind(c, RestKind::RepeatSign),
        Some(b'W') => {
            c.bump();
            // `RWU` and `RWD` are plain `RW`.
            shift(c);
            NoteEntry::Rest(Rest::new(RestKind::Whole))
        }
        Some(b'F') => {
            c.bump();
            NoteEntry::Rest(Rest { kind: RestKind::Fermata, shift: shift(c) })
        }
        Some(b'U' | b'D') => NoteEntry::Rest(Rest { kind: RestKind::Normal, shift: shift(c) }),
        Some(b'0'..=b'9') => {
            let n = c.integer().unwrap_or(0);
            let n = u8::try_from(n).map_err(|_| c.error_here(ErrorKind::OutOfRange("measures".into())))?;
            NoteEntry::Rest(Rest::new(if n == 0 { RestKind::Whole } else { RestKind::Measures(n) }))
        }
        _ => NoteEntry::Rest(Rest::new(RestKind::Normal)),
    };
    Ok((rest, repeat_suffix(c)?))
}

/// `"K" [ n ( "S" | "F" ) [ "N" ] ]`; `K` alone takes a key name that input never sets, and
/// makes no item.
///
/// # Errors
///
/// [`ErrorKind::Unexpected`] when n is missing before other text, or is not followed by
/// `S` or `F`; [`ErrorKind::OutOfRange`] for n above 255.
fn key(c: &mut Cursor) -> Result<NoteEntry, InputError> {
    c.bump();
    let none = KeySignature { count: 0, sharps: true, naturals: false };
    let Some(count) = c.integer() else {
        return if c.at_end() { Ok(NoteEntry::Key(none)) } else { Err(c.unexpected()) };
    };
    let count = u8::try_from(count).map_err(|_| c.error_here(ErrorKind::OutOfRange("number of accidentals".into())))?;
    let sharps = c.eat(b'S');
    if !sharps && !c.eat(b'F') {
        return Err(c.unexpected());
    }
    let naturals = c.eat(b'N');
    Ok(NoteEntry::Key(KeySignature { count, sharps, naturals }))
}

/// `"M" { type } [ span ]`: types are `D` or `M` double, a second one heavy, after
/// another type a double repeat; `H` heavy, `L` and `R` repeats, `S` dashed, `I`
/// invisible; the last counts. What follows the span is ignored, and a span above 255 is
/// 255. Fails with [`ErrorKind::Unexpected`] for any other character.
fn bar(c: &mut Cursor) -> Result<Bar, InputError> {
    c.bump();
    let mut style = BarStyle::Single;
    loop {
        style = match c.peek() {
            None => return Ok(Bar { style, span: None }),
            Some(b'0'..=b'9') => {
                let span = c.integer().map(|n| n.min(u32::from(u8::MAX)) as u8);
                c.skip_rest();
                return Ok(Bar { style, span });
            }
            Some(b'D' | b'M') => match style {
                BarStyle::Single => BarStyle::Double,
                BarStyle::Double => BarStyle::Heavy,
                _ => BarStyle::DoubleRepeat,
            },
            Some(b'H') => BarStyle::Heavy,
            Some(b'L') => BarStyle::LeftRepeat,
            Some(b'R') => BarStyle::RightRepeat,
            Some(b'S') => BarStyle::Dashed,
            Some(b'I') => BarStyle::Invisible,
            Some(_) => return Err(c.unexpected()),
        };
        c.bump();
    }
}

/// `SU`, `SD`, `SO` (stems) and `S+`, `S-`, `S0` (staff); later characters are ignored.
/// Fails with [`ErrorKind::Unexpected`] for any other second character.
fn switch(c: &mut Cursor) -> Result<NoteEntry, InputError> {
    let entry = match c.peek_at(1) {
        Some(b'U') => NoteEntry::Stems(StemMode::Up),
        Some(b'D') => NoteEntry::Stems(StemMode::Down),
        Some(b'O') => NoteEntry::Stems(StemMode::Ordinary),
        Some(b'+') => NoteEntry::Staff(StaffShift::Above),
        Some(b'-') => NoteEntry::Staff(StaffShift::Below),
        Some(b'0') => NoteEntry::Staff(StaffShift::Main),
        _ => {
            c.bump();
            return Err(c.unexpected());
        }
    };
    Ok(word(c, 2, entry))
}

/// `TR` and `TE`, later characters ignored; `T` alone (the last meter) and `T` before a
/// [`meter`]. Fails with [`ErrorKind::Unexpected`] for any other second character.
fn t_item(c: &mut Cursor) -> Result<NoteEntry, InputError> {
    match c.peek_at(1) {
        Some(b'R') => Ok(word(c, 2, NoteEntry::Clef(Clef::Treble))),
        Some(b'E') => Ok(word(c, 2, NoteEntry::Clef(Clef::Tenor))),
        None => Ok(word(c, 1, NoteEntry::LastMeter)),
        Some(b'0'..=b'9') => {
            c.bump();
            meter(c)
        }
        Some(_) => {
            c.bump();
            Err(c.unexpected())
        }
    }
}

/// `-` and a clef: `B` bass, `A` alto, `TE` tenor, anything else treble; later characters
/// are ignored.
fn input_clef(c: &mut Cursor) -> NoteEntry {
    let clef = match (c.peek_at(1), c.peek_at(2)) {
        (Some(b'B'), _) => Clef::Bass,
        (Some(b'A'), _) => Clef::Alto,
        (Some(b'T'), Some(b'E')) => Clef::Tenor,
        _ => Clef::Treble,
    };
    word(c, 1, NoteEntry::InputClef(clef))
}

/// `=` or `==`, a `.` counting as `=`. Fails with [`ErrorKind::Unexpected`] for more.
fn chord_repeat(c: &mut Cursor) -> Result<NoteEntry, InputError> {
    c.bump();
    let keep_accidentals = c.eat(b'=') || c.eat(b'.');
    match c.peek() {
        Some(b'=' | b'.') => Err(c.unexpected()),
        _ => Ok(NoteEntry::RepeatChord { keep_accidentals }),
    }
}

/// `Q+`: cue size on; `Q` with anything else: off.
fn cue(c: &mut Cursor) -> NoteEntry {
    let on = c.peek_at(1) == Some(b'+');
    word(c, 1, NoteEntry::Cue(on))
}

/// `n [ m ]`; a single number n (or `n 0`) is stored as (0, n). Fails with
/// [`ErrorKind::ExpectedNumber`] without n and [`ErrorKind::OutOfRange`] above i32.
fn meter(c: &mut Cursor) -> Result<NoteEntry, InputError> {
    let fit = |c: &Cursor, n: u32| i32::try_from(n).map_err(|_| c.error_here(ErrorKind::OutOfRange("meter".into())));
    let top = c.integer().ok_or_else(|| c.error_here(ErrorKind::ExpectedNumber))?;
    let top = fit(c, top)?;
    let bottom = match c.integer() {
        Some(n) => fit(c, n)?,
        None => 0,
    };
    let meter = if bottom == 0 { Meter::Fraction(0, top) } else { Meter::Fraction(top, bottom) };
    Ok(NoteEntry::Meter(meter))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn values(text: &str) -> Vec<NoteEntry> {
        parse(text, &mut Motives::new()).unwrap().into_iter().map(|s| s.value).collect()
    }

    #[test]
    fn notes_chords_and_words() {
        let parsed = values("C4/BF3:D/BA/K2S/3 4/RUX3/M2/;");
        assert_eq!(parsed.len(), 9);
        assert!(matches!(parsed[1], NoteEntry::Chord(ref notes) if notes.len() == 2
            && notes[0].accidental == Some(Accidental::Flat) && notes[0].final_digit() == Some(3)));
        assert_eq!(parsed[2], NoteEntry::Clef(Clef::Bass));
        assert_eq!(parsed[3], NoteEntry::Key(KeySignature { count: 2, sharps: true, naturals: false }));
        assert_eq!(parsed[4], NoteEntry::Meter(Meter::Fraction(3, 4)));
        assert_eq!(parsed[5], NoteEntry::Rest(Rest { kind: RestKind::Normal, shift: Some(Direction::Up) }));
        assert_eq!(parsed[6], NoteEntry::Repeat { items: 1, times: 3, keep_accidentals: false });
        assert_eq!(parsed[7], NoteEntry::Bar(Bar { style: BarStyle::Single, span: Some(2) }));
        assert_eq!(parsed[8], NoteEntry::Repeat { items: 1, times: 2, keep_accidentals: false });
    }

    #[test]
    fn accidentals_from_letters_and_repeats() {
        let accidental = |text: &str| match &values(text)[0] {
            NoteEntry::Chord(notes) => notes[0].accidental.map(Accidental::code),
            other => panic!("{other:?}"),
        };
        assert_eq!(accidental("BB4;"), Some(1));
        assert_eq!(accidental("FFF;"), Some(2));
        assert_eq!(accidental("AAS;"), Some(2));
        assert_eq!(accidental("GGFF;"), Some(4));
        assert_eq!(accidental("BNN;"), Some(6));
        assert_eq!(accidental("C S 4;"), Some(2));
    }

    #[test]
    fn octave_marks_keep_their_order() {
        let marks = |text: &str| match &values(text)[0] {
            NoteEntry::Chord(notes) => notes[0].octave.clone(),
            other => panic!("{other:?}"),
        };
        assert_eq!(marks("C4U;"), [OctaveMark::Digit(4), OctaveMark::Jump(Direction::Up)]);
        assert_eq!(marks("CU4;"), [OctaveMark::Jump(Direction::Up), OctaveMark::Digit(4)]);
        assert!(parse("C4S;", &mut Motives::new()).is_err());
    }

    #[test]
    fn barline_types() {
        let style = |text: &str| match values(text)[0] {
            NoteEntry::Bar(bar) => (bar.style, bar.span),
            ref other => panic!("{other:?}"),
        };
        assert_eq!(style("MRD;"), (BarStyle::DoubleRepeat, None));
        assert_eq!(style("MDD;"), (BarStyle::Heavy, None));
        assert_eq!(style("M2D;"), (BarStyle::Single, Some(2)));
        assert_eq!((style("MI3;"), style("M99999999999;")), ((BarStyle::Invisible, Some(3)), (BarStyle::Single, Some(255))));
    }

    #[test]
    fn errors_point_at_the_entry() {
        let err = parse("C4/Y/D;", &mut Motives::new()).unwrap_err();
        assert_eq!(err.span.start, 3);
        assert!(parse("C4/D", &mut Motives::new()).is_err());
        assert!(parse("RX/C4;", &mut Motives::new()).is_err());
    }

    #[test]
    fn errors_name_what_is_wrong() {
        let kind = |text: &str| parse(text, &mut Motives::new()).unwrap_err().kind;
        let unexpected = |text: &str| ErrorKind::Unexpected(text.into());
        assert_eq!(kind("C4"), ErrorKind::MissingSemicolon);
        assert_eq!(kind("C4S;"), unexpected("S"));
        assert_eq!(kind("C4:;"), unexpected("end of entry"));
        assert_eq!(kind("CSSSS;"), ErrorKind::OutOfRange("accidental".into()));
        assert_eq!(kind("R256;"), ErrorKind::OutOfRange("measures".into()));
        assert_eq!(kind("REP;"), ErrorKind::ExpectedNumber);
        assert_eq!(kind("MX;"), unexpected("X"));
        assert_eq!((kind("===;"), kind("K2A;")), (unexpected("="), unexpected("A")));
        assert_eq!(kind("R99999999999;"), ErrorKind::OutOfRange("measures".into()));
    }

    #[test]
    fn rests_and_their_directions() {
        let rest = |text: &str| values(text).remove(0);
        let of = |kind, shift| NoteEntry::Rest(Rest { shift, ..Rest::new(kind) });
        assert_eq!(rest("RFD;"), of(RestKind::Fermata, Some(Direction::Down)));
        assert_eq!(rest("RI;"), of(RestKind::Invisible, None));
        assert_eq!(rest("R4;"), of(RestKind::Measures(4), None));
        assert_eq!(rest("R0;"), of(RestKind::Whole, None));
        assert_eq!(rest("REP2 3;"), NoteEntry::Repeat { items: 2, times: 3, keep_accidentals: false });
        assert_eq!(rest("REP2;"), NoteEntry::ZeroToken);
    }

    #[test]
    fn letters_and_steps() {
        assert_eq!([0, 6, 7, -1].map(Letter::from_step), [Letter::C, Letter::B, Letter::C, Letter::B]);
        assert_eq!(Accidental::from_code(0), None);
        assert_eq!((1..=9).filter_map(Accidental::from_code).map(Accidental::code).collect::<Vec<_>>(), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    }
}

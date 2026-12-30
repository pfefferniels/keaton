//! Splitting a pass into its entries, and a cursor for reading one entry: the tokenizer.
//!
//! The engine upper-cases what is typed, ignores line breaks (a long pass continues on the
//! next line) and stops at the first semicolon. Entries are separated by `/` or `,`; a
//! leading `/` is skipped.

use crate::error::{ErrorKind, InputError, Pass, Span};
use crate::motives::{augment, renumber, Motives};

/// The most items a pass may come to with its repeats and motives. The engine's own arrays
/// end far earlier.
pub(crate) const MAX_ITEMS: usize = 10_000;

/// Fails with [`ErrorKind::OutOfRange`] unless a pass of `len` items has room for `copies`
/// times `items` more; see [`MAX_ITEMS`].
pub(crate) fn room(len: usize, items: usize, copies: usize) -> Result<(), ErrorKind> {
    if items.saturating_mul(copies).saturating_add(len) <= MAX_ITEMS {
        Ok(())
    } else {
        Err(ErrorKind::OutOfRange("number of repeats".into()))
    }
}

/// One entry: its upper-cased text without line breaks, and where it starts in the pass
/// text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Entry {
    pub text: String,
    pub start: usize,
    /// The motive being defined, for entries between `X[` and `]`.
    pub motive: Option<char>,
}

impl Entry {
    /// The entry's place in the pass text, at least one byte.
    pub fn span(&self) -> Span {
        Span::new(self.start, self.start + self.text.len().max(1))
    }

    /// A cursor at the entry's start for which a space is a character like others.
    pub fn cursor(&self, pass: Pass) -> Cursor<'_> {
        Cursor { bytes: self.text.as_bytes(), pos: 0, origin: self.start, pass, skip_spaces: false }
    }

    /// A cursor that passes over spaces as the item parsers do; a number still
    /// ends at a space, so `3 4` is two numbers.
    pub fn spaced_cursor(&self, pass: Pass) -> Cursor<'_> {
        Cursor { skip_spaces: true, ..self.cursor(pass) }
    }

    /// An error of `kind` at the whole entry.
    pub fn error(&self, pass: Pass, kind: ErrorKind) -> InputError {
        InputError::new(pass, self.span(), kind)
    }
}

/// The entries of a pass, up to its first semicolon:
///
/// - `entry { "/" entry }` or with `,` for `/`; one `/` before the first is skipped;
/// - `X[entry / entry ...]` defines motive X, which is stored, and enters the entries;
/// - `@X` or `@Xn` in passes 2 to 5 enters those of motive X again. In pass 1 it stays an
///   entry (see events.rs).
///
/// A pass of spaces has none. Otherwise every separator has an entry on both sides, so
/// `A/;` ends with an empty one. In passes 3 to 5 `=` reads as `+`.
///
/// # Errors
///
/// - [`ErrorKind::MissingSemicolon`] at the end of the text.
/// - [`ErrorKind::Unexpected`] for an `X[` without a `]`, or an `@` without a letter or
///   with anything but a number after it.
/// - [`ErrorKind::UnknownMotive`] for a motive this pass has not stored.
/// - [`ErrorKind::OutOfRange`] when `n` moves a note number out of 0 to 99.
pub(crate) fn entries(text: &str, pass: Pass, motives: &mut Motives) -> Result<Vec<Entry>, InputError> {
    let end = text.find(';').ok_or_else(|| InputError::new(pass, Span::at(text.len()), ErrorKind::MissingSemicolon))?;
    let body = &text[..end];
    if body.trim().is_empty() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    let mut at = body.find(|c: char| c != ' ').filter(|&i| body[i..].starts_with('/')).map_or(0, |i| i + 1);
    loop {
        let rest = &body[at..];
        let upper: Vec<u8> = rest.bytes().take(2).map(|b| b.to_ascii_uppercase()).collect();
        if upper.len() == 2 && upper[0].is_ascii_alphabetic() && upper[1] == b'[' {
            let close = rest.find(']').ok_or_else(|| InputError::new(pass, Span::at(at), ErrorKind::Unexpected("[".into())))?;
            let name = upper[0] as char;
            let inner = &rest[2..close];
            if pass != Pass::Notes {
                motives.store_text(pass, name, &joined_upper(inner));
            }
            out.extend(split(inner, at + 2, Some(name)));
            at += close + 1;
            match body[at..].chars().next() {
                Some('/' | ',') => at += 1,
                // A call right after the definition continues its last item (see notes.rs).
                Some('@') if pass == Pass::Notes => at -= 1,
                None => break,
                Some(_) => {}
            }
            continue;
        }
        let piece_len = rest.find(is_separator).unwrap_or(rest.len());
        let piece = &rest[..piece_len];
        if pass != Pass::Notes && piece.trim_start().starts_with('@') {
            out.extend(recall(piece, at, pass, motives)?);
        } else {
            out.push(Entry { text: joined_upper(piece), start: at, motive: None });
        }
        if piece_len == rest.len() {
            break;
        }
        at += piece_len + 1;
    }
    // In passes 3-5 "=" is typed for "+" (same key without shift).
    if pass > Pass::Rhythms {
        out.iter_mut().for_each(|e| e.text = e.text.replace('=', "+"));
    }
    Ok(out)
}

/// Whether the character ends an entry.
fn is_separator(c: char) -> bool {
    matches!(c, '/' | ',')
}

/// The entries of `text`, which starts at `origin` in the pass text; all belong to
/// `motive`.
fn split(text: &str, origin: usize, motive: Option<char>) -> Vec<Entry> {
    let mut start = origin;
    text.split(is_separator)
        .map(|piece| {
            let entry = Entry { text: joined_upper(piece), start, motive };
            start += piece.len() + 1;
            entry
        })
        .collect()
}

/// The entries of the recall `piece` typed at `at`, which they all point to: those
/// stored, augmented by n in pass 2 and renumbered from n in passes 3 to 5. Without n, or
/// with 0, they are as stored. Errors as [`entries`] lists them.
fn recall(piece: &str, at: usize, pass: Pass, motives: &Motives) -> Result<Vec<Entry>, InputError> {
    let (name, number) = recall_parts(piece).ok_or_else(|| InputError::new(pass, Span::at(at), ErrorKind::Unexpected(piece.into())))?;
    let stored = motives.text(pass, name).ok_or_else(|| InputError::new(pass, Span::at(at), ErrorKind::UnknownMotive(name)))?;
    let text = match number {
        0.0 => stored.to_string(),
        factor if pass == Pass::Rhythms => augment(stored, factor),
        first => renumber(stored, first.round() as i32, pass, at)?,
    };
    Ok(split(&text, at, None).into_iter().map(|e| Entry { start: at, ..e }).collect())
}

/// The letter and the number (possibly negative or fractional) of a recall `@Xn`, 0 when
/// none follows; `None` for anything else.
pub(crate) fn recall_parts(piece: &str) -> Option<(char, f32)> {
    let text = piece.trim();
    let mut chars = text.strip_prefix('@')?.chars();
    let name = chars.next()?.to_ascii_uppercase();
    if !name.is_ascii_alphabetic() {
        return None;
    }
    // `@X-` without a number is the plain recall.
    let number = chars.as_str().trim().trim_end_matches('-');
    let value = if number.is_empty() { 0.0 } else { number.parse().ok()? };
    Some((name, value))
}

/// The piece in upper case without its line breaks.
fn joined_upper(piece: &str) -> String {
    piece.chars().filter(|c| !matches!(c, '\r' | '\n')).map(|c| c.to_ascii_uppercase()).collect()
}

/// Reads the characters of one entry. A cursor from [`Entry::spaced_cursor`] passes over
/// the spaces before each character it looks at or takes; another one stops at them.
#[derive(Clone)]
pub(crate) struct Cursor<'a> {
    bytes: &'a [u8],
    /// The next byte to read.
    pos: usize,
    /// Where the entry starts in the pass text.
    origin: usize,
    pass: Pass,
    skip_spaces: bool,
}

impl Cursor<'_> {
    /// Moves over spaces, if this cursor skips them.
    fn pass_spaces(&mut self) {
        if self.skip_spaces {
            self.skip_spaces();
        }
    }

    /// The next character, spaces included.
    pub fn peek_raw(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    /// The character `ahead` places further on, spaces included.
    pub fn peek_raw_at(&self, ahead: usize) -> Option<u8> {
        self.bytes.get(self.pos + ahead).copied()
    }

    /// The next character, `None` at the end.
    pub fn peek(&self) -> Option<u8> {
        let mut ahead = self.clone();
        ahead.pass_spaces();
        ahead.bytes.get(ahead.pos).copied()
    }

    /// The character `ahead` characters after the next.
    pub fn peek_at(&self, ahead: usize) -> Option<u8> {
        let mut c = self.clone();
        (0..ahead).for_each(|_| {
            c.bump();
        });
        c.peek()
    }

    /// Takes the next character, `None` at the end.
    pub fn bump(&mut self) -> Option<u8> {
        self.pass_spaces();
        let byte = self.bytes.get(self.pos).copied()?;
        self.pos += 1;
        Some(byte)
    }

    /// Moves over `count` characters, or to the end.
    pub fn skip(&mut self, count: usize) {
        (0..count).for_each(|_| {
            self.bump();
        });
    }

    /// Moves to the end of the entry: the parser ignores what follows.
    pub fn skip_rest(&mut self) {
        self.pos = self.bytes.len();
    }

    /// Takes the next character if it is `byte`, and tells whether it was.
    pub fn eat(&mut self, byte: u8) -> bool {
        let found = self.peek() == Some(byte);
        if found {
            self.bump();
        }
        found
    }

    /// Takes `word` if it follows, and tells whether it did; the cursor stays otherwise.
    pub fn eat_word(&mut self, word: &str) -> bool {
        let mut ahead = self.clone();
        let found = word.bytes().all(|b| ahead.bump() == Some(b));
        if found {
            *self = ahead;
        }
        found
    }

    /// Whether no character is left.
    pub fn at_end(&self) -> bool {
        self.peek().is_none()
    }

    /// The text from the cursor on.
    pub fn rest(&self) -> &str {
        std::str::from_utf8(&self.bytes[self.pos..]).unwrap_or("")
    }

    /// Moves over spaces, whichever kind the cursor is.
    pub fn skip_spaces(&mut self) {
        while self.bytes.get(self.pos) == Some(&b' ') {
            self.pos += 1;
        }
    }

    /// The cursor's position in the pass text.
    pub fn position(&self) -> usize {
        self.origin + self.pos
    }

    /// A decimal digit, if one follows.
    pub fn digit(&mut self) -> Option<u8> {
        let digit = self.peek().filter(u8::is_ascii_digit)?;
        self.bump();
        Some(digit - b'0')
    }

    /// An unsigned integer, if one follows; one beyond u32 is `u32::MAX`.
    pub fn integer(&mut self) -> Option<u32> {
        self.pass_spaces();
        let digits = self.take_while(|b| b.is_ascii_digit());
        (!digits.is_empty()).then(|| digits.parse().unwrap_or(u32::MAX))
    }

    /// A number such as `12`, `.5` or `2.7`, if one follows; the cursor stays otherwise.
    pub fn number(&mut self) -> Option<f32> {
        self.pass_spaces();
        let start = self.pos;
        self.take_while(|b| b.is_ascii_digit());
        if self.peek() == Some(b'.') && self.peek_at(1).is_some_and(|b| b.is_ascii_digit()) {
            self.pos += 1;
            self.take_while(|b| b.is_ascii_digit());
        }
        let text = std::str::from_utf8(&self.bytes[start..self.pos]).unwrap_or("");
        text.parse().ok().or_else(|| {
            self.pos = start;
            None
        })
    }

    /// Takes the characters up to the first that `keep` rejects.
    fn take_while(&mut self, keep: impl Fn(u8) -> bool) -> &str {
        let start = self.pos;
        while self.bytes.get(self.pos).is_some_and(|&b| keep(b)) {
            self.pos += 1;
        }
        std::str::from_utf8(&self.bytes[start..self.pos]).unwrap_or("")
    }

    /// An error of `kind` at the cursor.
    pub fn error_here(&self, kind: ErrorKind) -> InputError {
        InputError::new(self.pass, Span::at(self.position()), kind)
    }

    /// The next character as an [`ErrorKind::Unexpected`].
    pub fn unexpected(&self) -> InputError {
        let mut at = self.clone();
        at.pass_spaces();
        let text = at.rest().chars().next().map_or_else(|| "end of entry".to_string(), String::from);
        at.error_here(ErrorKind::Unexpected(text))
    }

    /// Fails with [`Cursor::unexpected`] unless the whole entry has been read.
    pub fn finish(&self) -> Result<(), InputError> {
        if self.at_end() {
            Ok(())
        } else {
            Err(self.unexpected())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(text: &str, pass: Pass, motives: &mut Motives) -> Vec<(String, usize)> {
        entries(text, pass, motives).unwrap().into_iter().map(|e| (e.text, e.start)).collect()
    }

    fn error(text: &str, pass: Pass) -> ErrorKind {
        entries(text, pass, &mut Motives::new()).unwrap_err().kind
    }

    #[test]
    fn entries_have_a_separator_between_them() {
        let read = |text| texts(text, Pass::Rhythms, &mut Motives::new());
        assert_eq!(read("  ; 4"), []);
        assert_eq!(read("/4,e/;8"), [("4".into(), 1), ("E".into(), 3), (String::new(), 5)]);
        assert_eq!(read("4\n4;"), [("44".into(), 0)]);
        assert_eq!(texts("=2;", Pass::Slurs, &mut Motives::new()), [("+2".into(), 0)]);
    }

    #[test]
    fn motives_are_stored_and_recalled() {
        let mut motives = Motives::new();
        assert_eq!(texts("a[s 1/a 2]/@A4;", Pass::Marks, &mut motives), [
            ("S 1".into(), 2),
            ("A 2".into(), 6),
            ("S 4".into(), 11),
            ("A 5".into(), 11)
        ]);
        // Each pass has its own.
        assert_eq!(entries("@A;", Pass::Beams, &mut motives).unwrap_err().kind, ErrorKind::UnknownMotive('A'));
        assert_eq!(texts("@A;", Pass::Notes, &mut motives), [("@A".into(), 0)]);
    }

    #[test]
    fn entries_that_are_refused() {
        assert_eq!(error("4/8", Pass::Rhythms), ErrorKind::MissingSemicolon);
        assert_eq!(error("A[4/8;", Pass::Rhythms), ErrorKind::Unexpected("[".into()));
        assert_eq!(error("@4;", Pass::Rhythms), ErrorKind::Unexpected("@4".into()));
        assert_eq!(error("A[S 1:50]/@A60;", Pass::Marks), ErrorKind::OutOfRange("motive note number".into()));
    }

    #[test]
    fn recalls_have_a_letter_and_perhaps_a_number() {
        assert_eq!(recall_parts(" @r1.5 "), Some(('R', 1.5)));
        assert_eq!(recall_parts("@R-2"), Some(('R', -2.0)));
        assert_eq!([recall_parts("@R"), recall_parts("@R-")], [Some(('R', 0.0)); 2]);
        assert_eq!([recall_parts("@"), recall_parts("@2"), recall_parts("@RX"), recall_parts("R2")], [None; 4]);
    }

    #[test]
    fn a_spaced_cursor_passes_over_spaces() {
        let entry = Entry { text: " A 12.5".into(), start: 10, motive: None };
        let mut plain = entry.cursor(Pass::Marks);
        assert!(!plain.eat(b'A'));
        assert_eq!(plain.bump(), Some(b' '));
        let mut spaced = entry.spaced_cursor(Pass::Marks);
        assert!(spaced.eat_word("A"));
        assert_eq!((spaced.position(), spaced.number()), (12, Some(12.5)));
        assert!(spaced.finish().is_ok());
        assert_eq!(spaced.unexpected().kind, ErrorKind::Unexpected("end of entry".into()));
    }

    #[test]
    fn repeats_have_room_up_to_the_limit() {
        assert_eq!([room(0, 2, MAX_ITEMS / 2), room(1, 1, MAX_ITEMS - 1)], [Ok(()), Ok(())]);
        assert!(room(1, 1, MAX_ITEMS).is_err() && room(1, usize::MAX, 2).is_err());
    }

    #[test]
    fn a_number_that_is_too_large_is_taken_all_the_same() {
        let entry = Entry { text: "99999999999A".into(), start: 0, motive: None };
        let mut c = entry.cursor(Pass::Notes);
        assert_eq!((c.integer(), c.peek(), c.integer()), (Some(u32::MAX), Some(b'A'), None));
        assert_eq!((c.number(), c.peek()), (None, Some(b'A')));
    }
}

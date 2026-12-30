//! Motives: `X[...]` stores the entries between the brackets under the letter X (and enters
//! them), `@X` enters them again, `@Xn` changed by n. The number transposes notes by n steps,
//! divides rhythm numbers by n, and in passes 3-5 renumbers the notes so that the first
//! number becomes n. The engine keeps motives in files (`!TMP\X.MOT`, `.MRH`, `.MRK`, `.MBM`,
//! `.MSL`), so they outlive a line; [`Motives`] plays that part, together with the rest of
//! what pass 1 carries from line to line (see [`Carried`]).
//!
//! The engine's recall substitutes text; its renumbering reads numbers of at most two digits,
//! and its augmentation rounds to whole rhythm numbers.

use std::collections::HashMap;

use crate::error::{ErrorKind, InputError, Pass, Span};
use crate::notes::{Meter, NoteEntry, NoteName, OctaveMark};
use crate::rhythm::leading_value;

/// Stored motives, by pass and letter, and the pass-1 state that outlives a line. A new
/// definition replaces the one before.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Motives {
    texts: HashMap<(Pass, char), String>,
    notes: HashMap<char, Vec<NoteEntry>>,
    pub(crate) carried: Carried,
}

/// What the pass-1 parser keeps from earlier lines: the letter (C = 1 ... B = 7) and step
/// of the last note, for `U`/`J` and `P` on a line's first note, and the last meter, for `T`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Carried {
    pub last_letter: i32,
    pub last_step: i32,
    pub last_meter: Option<Meter>,
}

impl Default for Carried {
    /// A fresh engine: letter C, step 0, meter 4/4.
    fn default() -> Self {
        Carried { last_letter: 1, last_step: 0, last_meter: Some(Meter::Fraction(4, 4)) }
    }
}

impl Motives {
    /// No motives, and the state of a fresh engine.
    pub fn new() -> Self {
        Self::default()
    }

    /// Stores the text of motive `name` for `pass` (2 to 5).
    pub(crate) fn store_text(&mut self, pass: Pass, name: char, text: &str) {
        self.texts.insert((pass, name), text.to_string());
    }

    /// The text of motive `name` in `pass` (2 to 5), if it is defined.
    pub(crate) fn text(&self, pass: Pass, name: char) -> Option<&str> {
        self.texts.get(&(pass, name)).map(String::as_str)
    }

    /// Stores motive `name` for pass 1. Its notes have the octaves they resolved to, as
    /// the engine rewrites the definition with explicit octave numbers.
    pub(crate) fn store_notes(&mut self, name: char, entries: Vec<NoteEntry>) {
        self.notes.insert(name, entries);
    }

    /// The pass-1 entries of motive `name`, if it is defined.
    pub(crate) fn notes(&self, name: char) -> Option<&[NoteEntry]> {
        self.notes.get(&name).map(Vec::as_slice)
    }
}

/// A stored note name moved by `steps` diatonic steps; octaves stop at 0 and 9. Octave 4
/// where the name does not end with one.
pub(crate) fn transpose(name: &NoteName, steps: i32) -> NoteName {
    let octave = i32::from(name.final_digit().unwrap_or(4));
    let diatonic = 7 * octave + name.letter.step() + steps;
    NoteName {
        letter: crate::notes::Letter::from_step(diatonic.rem_euclid(7)),
        octave: vec![OctaveMark::Digit(diatonic.div_euclid(7).clamp(0, 9) as u8)],
        ..name.clone()
    }
}

/// `@Rn` in pass 2: every rhythm of `text` (letters as their numbers) divided by `factor`
/// and rounded to a whole rhythm number, so the durations are multiplied by it; grace
/// notes, ratios and what is no rhythm stay.
pub(crate) fn augment(text: &str, factor: f32) -> String {
    text.split('/')
        .map(|piece| match leading_value(piece) {
            Some((value, rest)) => {
                let scaled = value / factor;
                let number = if scaled == 0.5 { ".5".to_string() } else { (scaled.abs() + 0.5).trunc().to_string() };
                format!("{number}{rest}")
            }
            None => piece.to_string(),
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// `@Xn` in passes 3-5: the first note number becomes `first` and all others move with it.
/// Numbers have one or two digits; a longer one is read as several.
///
/// # Errors
///
/// [`ErrorKind::OutOfRange`] at `at` when a number leaves 0 to 99.
pub(crate) fn renumber(text: &str, first: i32, pass: Pass, at: usize) -> Result<String, InputError> {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut offset = None;
    let mut i = 0;
    while i < bytes.len() {
        if !bytes[i].is_ascii_digit() {
            out.push(bytes[i] as char);
            i += 1;
            continue;
        }
        let len = if bytes.get(i + 1).is_some_and(u8::is_ascii_digit) { 2 } else { 1 };
        let number: i32 = text[i..i + len].parse().unwrap_or(0);
        let shift = *offset.get_or_insert(number - first);
        let moved = number - shift;
        if !(0..100).contains(&moved) {
            return Err(InputError::new(pass, Span::at(at), ErrorKind::OutOfRange("motive note number".into())));
        }
        out.push_str(&moved.to_string());
        i += len;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notes::Letter;

    #[test]
    fn renumbering_follows_the_first_number() {
        assert_eq!(renumber("S 5:8/A 11", 14, Pass::Marks, 0).unwrap(), "S 14:17/A 20");
        assert_eq!(renumber("A 6/S 7:9", 1, Pass::Marks, 0).unwrap(), "A 1/S 2:4");
        assert!(renumber("301 3", 4, Pass::Beams, 0).is_err());
    }

    #[test]
    fn transposed_notes_have_their_own_octave() {
        let digits = |letter, octave: Vec<OctaveMark>, steps| {
            let moved = transpose(&NoteName { octave, ..NoteName::new(letter) }, steps);
            (moved.letter, moved.octave)
        };
        assert_eq!(digits(Letter::B, vec![OctaveMark::Digit(4)], 1), (Letter::C, vec![OctaveMark::Digit(5)]));
        assert_eq!(digits(Letter::C, vec![], -1), (Letter::B, vec![OctaveMark::Digit(3)]));
        assert_eq!(digits(Letter::C, vec![OctaveMark::Digit(9)], 7), (Letter::C, vec![OctaveMark::Digit(9)]));
    }

    #[test]
    fn each_pass_has_its_own_motives() {
        let mut motives = Motives::new();
        motives.store_text(Pass::Marks, 'A', "S 1");
        motives.store_text(Pass::Marks, 'A', "S 2");
        assert_eq!((motives.text(Pass::Marks, 'A'), motives.text(Pass::Beams, 'A')), (Some("S 2"), None));
        assert_eq!(motives.notes('A'), None);
    }

    #[test]
    fn augmentation_divides_rhythm_numbers() {
        assert_eq!(augment("8/8/4", 2.0), "4/4/2");
        assert_eq!(augment("4/8/8", 0.5), "8/16/16");
        assert_eq!(augment("8./Q/1", 2.0), "4./2/.5");
        assert_eq!(augment("T/E./TQ/G", 2.0), "6/4./3/G");
    }
}

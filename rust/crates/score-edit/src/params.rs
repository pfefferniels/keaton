//! A mutable copy of one item's parameters, the unit every edit command works on.

use score_format::{Item, Word};

/// P1 of text items, whose characters follow the parameters.
pub const TEXT_CODE: i32 = 16;

/// The engine keeps at least P1–P3 when it drops trailing zero parameters.
const MIN_STORED: usize = 3;
/// Words before the characters of a text item without a colour (P1–P13).
const TEXT_WORDS: usize = 13;
/// Words before the characters of a text item with a colour (P1–P16).
const TEXT_COLOUR_WORDS: usize = 16;
/// P14 of a text item: -1 when layer and colour follow.
const TEXT_COLOUR_FLAG: usize = 14;
/// P15 of a text item with a colour: its layer, which holds the opacity.
const TEXT_LAYER: usize = 15;
/// P16 of a text item with a colour.
const TEXT_COLOUR: usize = 16;
/// P26 of other items: colour or grey.
const COLOUR: usize = 26;
const USER_SYMBOL_CODE: i32 = 11;
const PICTURE_CODE: i32 = 15;
/// The last parameter before layer and colour that a file name may reach.
const NAME_END: usize = 24;
/// Above four blanks read as a number, which may pad a file name.
const BLANK: f32 = 1e-6;

/// Highest parameter number an edit may set; the engine ignores `46 v` and above.
pub const MAX_PARAM: usize = 45;

/// The parameters P1…Pn of an item as floats, plus the characters of a text item.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Draft {
    params: Vec<f32>,
    text: Vec<u8>,
}

impl Draft {
    /// A draft with the parameters P1, P2, … and no characters.
    pub fn new(params: &[f32]) -> Self {
        Self { params: params.to_vec(), text: Vec::new() }
    }

    /// The parameters and characters of `item`.
    pub fn of(item: &Item) -> Self {
        Self { params: item.values(), text: item.text().to_vec() }
    }

    /// P1 without its fraction.
    pub fn code(&self) -> i32 {
        self.get(1) as i32
    }

    /// Parameter `n` (1-based); parameters not stored are zero, and so is `n` = 0.
    pub fn get(&self, n: usize) -> f32 {
        n.checked_sub(1).and_then(|i| self.params.get(i)).copied().unwrap_or(0.0)
    }

    /// Sets parameter `n` (1-based, at most [`MAX_PARAM`]); missing parameters below it become zero.
    pub fn set(&mut self, n: usize, value: f32) {
        debug_assert!((1..=MAX_PARAM).contains(&n), "parameter P{n} out of range");
        if self.params.len() < n {
            self.params.resize(n, 0.0);
        }
        self.params[n - 1] = value;
    }

    /// Adds `delta` to parameter `n` (1-based, at most [`MAX_PARAM`]).
    pub fn add(&mut self, n: usize, delta: f32) {
        self.set(n, self.get(n) + delta);
    }

    /// Number of stored parameters, trailing zeros included.
    pub fn len(&self) -> usize {
        self.params.len()
    }

    /// Whether no parameter is stored.
    pub fn is_empty(&self) -> bool {
        self.params.is_empty()
    }

    /// Zeroes the stored ones of parameters `from..=to` (1-based); no parameter is
    /// added.
    pub fn zero(&mut self, from: usize, to: usize) {
        let end = to.min(self.params.len());
        if from <= end {
            self.params[from - 1..end].fill(0.0);
        }
    }

    /// Sets the colour or grey: P26, or P16 of a text item, whose P14 = -1 says
    /// that it has one (its characters begin where P17 would be). Pictures, and
    /// user symbols whose file name reaches that far, stay as they are.
    pub fn set_colour(&mut self, value: f32) {
        match self.code() {
            TEXT_CODE => {
                let layer = if self.get(TEXT_COLOUR_FLAG) == -1.0 { self.get(TEXT_LAYER) } else { 0.0 };
                let coloured = value != 0.0 || layer != 0.0;
                self.set(TEXT_COLOUR_FLAG, if coloured { -1.0 } else { 0.0 });
                self.set(TEXT_LAYER, layer);
                self.set(TEXT_COLOUR, value);
            }
            PICTURE_CODE => {}
            USER_SYMBOL_CODE if self.get(NAME_END).abs() >= BLANK => {}
            USER_SYMBOL_CODE => {
                // A name padded with blanks ends before them, or it would run on into the colour.
                self.set(NAME_END, 0.0);
                self.set(COLOUR, value);
            }
            _ => self.set(COLOUR, value),
        }
    }

    /// The characters of a text item as the file holds them, one byte each; empty
    /// for other items.
    pub fn text(&self) -> &[u8] {
        &self.text
    }

    /// Replaces the characters; they are stored only if P1 is 16.
    pub fn set_text(&mut self, text: &[u8]) {
        self.text = text.to_vec();
    }

    /// Parameters that must be stored whatever their value: P1–P3, and for
    /// text items every word before the characters, which the engine reads
    /// from word 14 (word 17 when P14 = -1 adds a colour).
    fn min_stored(&self) -> usize {
        match self.code() {
            TEXT_CODE if self.get(TEXT_COLOUR_FLAG) == -1.0 => TEXT_COLOUR_WORDS,
            TEXT_CODE => TEXT_WORDS,
            _ => MIN_STORED,
        }
    }

    /// The item the engine would store: trailing zeros dropped, but never
    /// below the words that must be stored.
    pub fn to_item(&self) -> Item {
        let kept = self.params.iter().rposition(|&p| p != 0.0).map_or(0, |i| i + 1).max(self.min_stored());
        let mut params: Vec<Word> = self.params.iter().map(|&p| Word::from_f32(zero_signless(p))).collect();
        params.resize(kept, Word::from_f32(0.0));
        if self.code() == TEXT_CODE {
            Item::with_text(params, self.text.clone())
        } else {
            Item::new(params)
        }
    }

    /// Whether `item` already holds these parameters, so storing the draft would change nothing.
    pub fn describes(&self, item: &Item) -> bool {
        Draft::of(item).normalized() == self.normalized()
    }

    /// The draft as it reads back once stored.
    fn normalized(&self) -> Draft {
        Draft::of(&self.to_item())
    }
}

/// -0.0 stored as 0.0, so negating an unset parameter leaves it unset.
fn zero_signless(value: f32) -> f32 {
    if value == 0.0 {
        0.0
    } else {
        value
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unset_parameters_read_as_zero() {
        let draft = Draft::new(&[1.0, 1.0, 100.0]);
        assert_eq!(draft.get(9), 0.0);
        assert_eq!(draft.code(), 1);
    }

    #[test]
    fn storing_drops_trailing_zeros_down_to_p3() {
        let mut draft = Draft::new(&[8.0, 1.0]);
        assert_eq!(draft.to_item().params().len(), 3);
        draft.set(9, 0.0);
        assert_eq!(draft.to_item().params().len(), 3);
        draft.set(7, 2.0);
        assert_eq!(draft.to_item().params().len(), 7);
    }

    #[test]
    fn negative_zero_is_stored_as_zero() {
        let mut draft = Draft::new(&[1.0, 1.0, 100.0, 6.0, 10.0]);
        draft.set(4, -0.0);
        assert_eq!(draft.to_item().params()[3].bits(), 0);
    }

    #[test]
    fn zero_clears_a_range_within_the_stored_parameters() {
        let mut draft = Draft::new(&[1.0, 1.0, 100.0, 6.0, 10.0, 0.0, 1.0]);
        draft.zero(5, 20);
        assert_eq!(draft.to_item().params().len(), 4);
    }

    #[test]
    fn text_survives_a_parameter_change() {
        let mut params = vec![Word::from_f32(0.0); 12];
        params[0] = Word::from_f32(16.0);
        params[11] = Word::from_f32(5.0);
        let item = Item::with_text(params, b"Hello   ".to_vec());
        let mut draft = Draft::of(&item);
        draft.set(4, 3.0);
        let stored = draft.to_item();
        assert_eq!(stored.text(), b"Hello");
        assert_eq!(stored.param(4), 3.0);
    }

    #[test]
    fn a_texts_colour_goes_before_its_characters() {
        let mut params = [0.0; 13];
        (params[0], params[11]) = (16.0, 5.0);
        let plain = Item::with_text(params.iter().map(|&p| Word::from_f32(p)).collect(), b"Hello   ".to_vec());
        let mut draft = Draft::of(&plain);
        draft.set_colour(990000.0);
        let red = draft.to_item();
        assert_eq!(red.params().len(), 16);
        assert_eq!((red.param(14), red.param(15), red.param(16)), (-1.0, 0.0, 990000.0));
        assert_eq!(red.text(), plain.text());
        draft.set_colour(0.0);
        assert_eq!(draft.to_item(), plain);
        // The layer, and with it the opacity, survives going back to black.
        draft.set(14, -1.0);
        draft.set(15, 0.4);
        draft.set_colour(0.0);
        assert_eq!((draft.get(14), draft.get(15)), (-1.0, 0.4));
    }

    #[test]
    fn colour_leaves_file_names_alone() {
        let mut picture = Draft::new(&[15.0, 1.0, 20.0]);
        picture.set_colour(990000.0);
        assert_eq!(picture.len(), 3);
        let blank = f32::from_le_bytes(*b"    ");
        let named = |last: f32| {
            let mut symbol = Draft::new(&[11.0, 1.0, 20.0]);
            (14..=45).for_each(|n| symbol.set(n, if n == 24 { last } else { blank }));
            symbol.set_colour(990000.0);
            (symbol.get(24), symbol.get(26))
        };
        assert_eq!(named(blank), (0.0, 990000.0));
        assert_eq!(named(f32::from_le_bytes(*b"NAME")), (f32::from_le_bytes(*b"NAME"), blank));
        let mut note = Draft::new(&[1.0, 1.0, 20.0]);
        note.set_colour(0.5);
        assert_eq!(note.get(26), 0.5);
    }

    #[test]
    fn describes_ignores_trailing_zeros() {
        let item = Item::from_values(&[8.0, 1.0]);
        assert!(Draft::new(&[8.0, 1.0, 0.0, 0.0]).describes(&item));
        assert!(!Draft::new(&[8.0, 2.0]).describes(&item));
    }
}

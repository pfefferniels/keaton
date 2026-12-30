//! The item list as the layout routines work on it: each item's parameters as f32, with
//! the index of the item it came from.

use score_format::{Item, STAFF_LIMIT};

use crate::num::trunc;

/// Item codes (P1).
pub const NOTE: i32 = 1;
pub const REST: i32 = 2;
pub const CLEF: i32 = 3;
pub const BEAM: i32 = 6;
pub const STAFF: i32 = 8;
pub const BARLINE: i32 = 14;
pub const KEY: i32 = 17;
pub const METER: i32 = 18;

/// Whether items of this code hang between others: codes 4 to 16 but for barlines. The
/// line-up gives them no event of their own and moves them with the items around them.
pub fn hangs_between(code: i32) -> bool {
    3 < code && code < 17 && code != BARLINE
}

/// Item `i` (1-based) of a list that is not empty; 0 gives the last item, as in the
/// engine's table lookups.
pub fn item(rows: &[Row], i: usize) -> &Row {
    &rows[(i + rows.len() - 1) % rows.len()]
}

/// One item: its parameters, free to change, and where it came from.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Row {
    /// The stored parameters, P1 first.
    pub p: Vec<f32>,
    /// The item's index in the command's input.
    pub source: usize,
    /// Words of text after the parameters (text items).
    pub text_words: usize,
}

impl Row {
    /// The row of `item`, item `source` of the input.
    pub fn of(item: &Item, source: usize) -> Self {
        Row { p: item.values(), source, text_words: item.text().len().div_ceil(4) }
    }

    /// The words the item takes in the engine's item store, its length word included.
    pub fn store_words(&self) -> usize {
        self.p.len() + self.text_words + 1
    }

    /// The number of stored parameters.
    pub fn len(&self) -> usize {
        self.p.len()
    }

    /// Parameter `k` (1-based); parameters not stored are zero.
    pub fn par(&self, k: usize) -> f32 {
        k.checked_sub(1).and_then(|i| self.p.get(i)).copied().unwrap_or(0.0)
    }

    /// Sets parameter `k`, storing the parameters before it as zeros if needed.
    pub fn set(&mut self, k: usize, value: f32) {
        if self.p.len() < k {
            self.p.resize(k, 0.0);
        }
        self.p[k - 1] = value;
    }

    /// P1, truncated.
    pub fn code(&self) -> i32 {
        trunc(self.par(1))
    }

    /// P2, kept within ±[`STAFF_LIMIT`].
    pub fn staff(&self) -> i32 {
        trunc(self.par(2)).clamp(-STAFF_LIMIT, STAFF_LIMIT)
    }

    /// P3, the horizontal position.
    pub fn x(&self) -> f32 {
        self.par(3)
    }

    /// Sets P3.
    pub fn set_x(&mut self, x: f32) {
        self.set(3, x);
    }

    /// The parameters of a beam item that hold the x of a secondary beam's end, in order:
    /// P11 and, with `further`, P12, P14 and P15, as far as they are above 0. P14 and P15
    /// count only for a second group (P13).
    pub fn secondary_beam_ends(&self, further: bool) -> Vec<usize> {
        let second_group = further && self.par(13) != 0.0;
        [(11, true), (12, further), (14, second_group), (15, second_group)]
            .into_iter()
            .filter(|&(k, counts)| counts && self.par(k) > 0.0)
            .map(|(k, _)| k)
            .collect()
    }

    /// The item to store: `original` when nothing changed, else with the row's parameters.
    pub fn to_item(&self, original: &Item) -> Item {
        original.with_values(&self.p)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secondary_beams_end_at_the_set_parameters() {
        let beam = |p13: f32| Row { p: vec![6.0, 1.0, 10.0, 5.0, 5.0, 40.0, 0.0, 0.0, 0.0, 0.0, 20.0, 30.0, p13, 35.0], ..Row::default() };
        assert_eq!(beam(1.0).secondary_beam_ends(true), [11, 12, 14]);
        assert_eq!(beam(0.0).secondary_beam_ends(true), [11, 12]);
        assert_eq!(beam(1.0).secondary_beam_ends(false), [11]);
        assert_eq!(Row::default().secondary_beam_ends(true), []);
    }

    #[test]
    fn item_0_is_the_last_one() {
        let rows = [1.0, 2.0].map(|code| Row { p: vec![code], ..Row::default() });
        assert_eq!([0, 1, 2].map(|i| item(&rows, i).code()), [2, 1, 2]);
    }
}

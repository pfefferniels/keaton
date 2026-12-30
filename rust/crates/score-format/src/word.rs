//! The 32-bit word that SCORE files are made of.

/// One 32-bit word of a SCORE file.
///
/// Almost every word is an IEEE single-precision float, but a few hold integer
/// bit patterns (the serial number in the trailer) and text items embed raw
/// characters. Keeping the bits makes reading and writing lossless.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct Word(u32);

impl Word {
    /// The word with these bits.
    pub const fn from_bits(bits: u32) -> Self {
        Self(bits)
    }

    /// The word that holds a float.
    pub fn from_f32(value: f32) -> Self {
        Self(value.to_bits())
    }

    /// The bits, for words that hold an integer.
    pub const fn bits(self) -> u32 {
        self.0
    }

    /// The word read as a float; any bits are one, NaN included.
    pub fn as_f32(self) -> f32 {
        f32::from_bits(self.0)
    }

    /// The four bytes as a file stores them.
    pub fn to_le_bytes(self) -> [u8; 4] {
        self.0.to_le_bytes()
    }
}

impl std::fmt::Debug for Word {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.as_f32())
    }
}

impl From<f32> for Word {
    fn from(value: f32) -> Self {
        Self::from_f32(value)
    }
}

/// A total order of parameter values, for sorting: numbers by size, the two
/// zeros equal, and NaN, which a damaged file may hold, beyond the infinities.
pub fn total_order(a: f32, b: f32) -> std::cmp::Ordering {
    // Adding zero turns -0.0 into 0.0 and changes no other value.
    (a + 0.0).total_cmp(&(b + 0.0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cmp::Ordering;

    #[test]
    fn a_word_keeps_every_bit() {
        for bits in [0, 1, 0x8000_0000, 0x7fc0_1234, 0x41c8_0000, u32::MAX] {
            let word = Word::from_bits(bits);
            assert_eq!(word.bits(), bits);
            assert_eq!(word.to_le_bytes(), bits.to_le_bytes());
        }
        assert_eq!(Word::from(25.0).bits(), 0x41c8_0000);
        assert_eq!(Word::from_f32(-0.5).as_f32(), -0.5);
        assert_eq!(format!("{:?}", Word::from(2.5)), "2.5");
    }

    #[test]
    fn values_are_ordered_totally() {
        assert_eq!(total_order(-0.0, 0.0), Ordering::Equal);
        let ascending = [f32::NEG_INFINITY, -2.0, 0.0, 1e-40, 3.0, f32::INFINITY, f32::NAN];
        for (i, &a) in ascending.iter().enumerate() {
            for (j, &b) in ascending.iter().enumerate() {
                assert_eq!(total_order(a, b), i.cmp(&j), "{a} and {b}");
            }
        }
    }
}

//! The engine's arithmetic: expressions evaluated in extended precision, results stored as
//! f32. A single operation on two f32 values rounds the same in f32 and in f64, so only
//! compound expressions and comparisons go through f64 explicitly.

/// Truncation toward zero, as the engine's integer conversions do; NaN gives 0.
pub fn trunc(x: f32) -> i32 {
    x as i32
}

/// ANINT: the nearest integer, halves away from zero.
pub fn nint(x: f64) -> i64 {
    if x >= 0.0 {
        (x + 0.5) as i64
    } else {
        (x - 0.5) as i64
    }
}

/// An f32 value or constant widened for an extended-precision expression.
pub fn wide(x: f32) -> f64 {
    f64::from(x)
}

/// Entry `k` (1-based) of a list; 0 outside it, where the engine finds the zero it wrote
/// after the list.
pub fn at(values: &[f32], k: usize) -> f32 {
    k.checked_sub(1).and_then(|i| values.get(i)).copied().unwrap_or(0.0)
}

/// The engine's AMOD: x minus y times the truncated quotient, stored as f32. It
/// has the sign of x.
pub fn amod(x: f32, y: f32) -> f32 {
    let quotient = (wide(x) / wide(y)) as i64;
    (wide(x) - quotient as f64 * wide(y)) as f32
}

/// The runtime's exact remainder with the sign of x, stored as f32.
pub fn fmod(x: f32, y: f32) -> f32 {
    (wide(x) % wide(y)) as f32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nint_rounds_half_away_from_zero() {
        assert_eq!(nint(2.5), 3);
        assert_eq!(nint(-2.5), -3);
        assert_eq!(nint(2.4999), 2);
    }

    #[test]
    fn remainders_take_the_sign_of_the_dividend() {
        assert_eq!((amod(213.0, 100.0), amod(-213.0, 100.0)), (13.0, -13.0));
        assert_eq!((fmod(105.0, 100.0), fmod(-105.0, 100.0)), (5.0, -5.0));
    }

    #[test]
    fn lists_read_zero_outside() {
        assert_eq!([0, 1, 2, 3].map(|k| at(&[5.0, 6.0], k)), [0.0, 5.0, 6.0, 0.0]);
    }
}

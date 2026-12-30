//! Arithmetic and searches several commands share.

/// The engine's AMOD in REAL*4: `x` less the whole multiples of `y` in it,
/// with the sign of `x`. Not the exact remainder `%` gives.
pub(crate) fn amod(x: f32, y: f32) -> f32 {
    x - (x / y).trunc() * y
}

/// Of `candidates` with their distances the nearest, the first of equals;
/// `None` when there are none.
pub(crate) fn nearest<T, D: PartialOrd>(candidates: impl Iterator<Item = (T, D)>) -> Option<T> {
    candidates.reduce(|best, next| if best.1 <= next.1 { best } else { next }).map(|(candidate, _)| candidate)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn amod_keeps_the_sign() {
        assert_eq!((amod(106.5, 100.0), amod(-103.0, 100.0), amod(7.0, 10.0)), (6.5, -3.0, 7.0));
    }

    #[test]
    fn the_first_of_the_nearest_is_found() {
        assert_eq!(nearest([('a', 2.0), ('b', 1.0), ('c', 1.0), ('d', 3.0)].into_iter()), Some('b'));
        assert_eq!(nearest(std::iter::empty::<(char, f32)>()), None);
    }
}

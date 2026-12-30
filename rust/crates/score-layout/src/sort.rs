//! The item sort the layout commands start with.

use score_format::total_order;

use crate::num::{nint, wide};
use crate::rows::{Row, REST};
use crate::LayoutErrorKind;

/// Rounds every P3 to hundredths, then orders the items stably by staff and P3, notes and
/// rests before the other codes at the same P3, then by P4 (a rest's P4 counted 5 higher).
///
/// # Errors
///
/// [`LayoutErrorKind::P4TooLarge`], with the P3 rounded and nothing reordered.
pub fn sort_rows(rows: &mut [Row]) -> Result<(), LayoutErrorKind> {
    for row in rows.iter_mut().filter(|r| r.len() > 2) {
        let hundredths = nint(wide(row.x()) * 100.0) as f32;
        row.set_x(hundredths / 100.0);
    }
    if rows.iter().any(|r| secondary(r) >= 900.0) {
        // The engine's selection sort would then repeat the last item.
        return Err(LayoutErrorKind::P4TooLarge);
    }
    rows.sort_by(|a, b| primary(a).cmp(&primary(b)).then(total_order(secondary(a), secondary(b))));
    Ok(())
}

/// The first sort key: staff, then P3 in thousandths, one more for codes above 2.
fn primary(row: &Row) -> i64 {
    let key = (f64::from(row.staff()) * 1e6 + wide(row.x()) * 1000.0) as i64;
    key.saturating_add(i64::from(row.par(1) > 2.0))
}

/// The second sort key: P4, 5 higher for a rest, 0 for items without a P4.
fn secondary(row: &Row) -> f32 {
    match row.len() {
        0..=3 => 0.0,
        _ if row.par(1) == REST as f32 => row.par(4) + 5.0,
        _ => row.par(4),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(source: usize, p: &[f32]) -> Row {
        Row { p: p.to_vec(), source, text_words: 0 }
    }

    #[test]
    fn notes_and_rests_come_first_at_one_place() {
        let mut rows = [
            row(0, &[14.0, 1.0, 20.0, 1.0]),
            row(1, &[2.0, 1.0, 20.0, 2.0]),
            row(2, &[1.0, 1.0, 20.001, 6.0]),
            row(3, &[1.0, 1.0, 10.0, 9.0]),
            row(4, &[8.0, 2.0, 0.0]),
        ];
        sort_rows(&mut rows).unwrap();
        // The rest's P4 counts as 7.
        assert_eq!(rows.each_ref().map(|r| r.source), [3, 2, 1, 0, 4]);
        assert_eq!(rows[1].x(), 20.0);
    }

    #[test]
    fn a_p4_of_900_leaves_the_order() {
        let mut rows = [row(0, &[1.0, 1.0, 20.004, 900.0]), row(1, &[1.0, 1.0, 10.0, 5.0])];
        assert_eq!(sort_rows(&mut rows), Err(LayoutErrorKind::P4TooLarge));
        assert_eq!((rows[0].source, rows[0].x()), (0, 20.0));
    }
}

//! Where slurs belong: the places of their ends at notes and at the ends of a
//! line, as SCORE's words CV, CNL and CNR put them, and the curve CR gives
//! them. The page snaps onto these while a slur is drawn or one of its ends
//! is dragged.

use score_edit::command::centre::{slur_ends, Side};
use score_edit::command::line::default_curve;
use score_edit::Draft;
use score_format::MusFile;
use score_render::codes::slur;
use score_render::page::{self, page_offset};
use score_render::{Document, ItemId};
use wasm_bindgen::prelude::*;

use crate::guides::HALF_HEAD;
use crate::Score;

/// Numbers per place in [`ends`].
pub const END_WORDS: usize = 8;

/// The places for the ends of `slur` among the items of `file`: per place 0
/// for the left end or 1 for the right one, the index of the note or rest
/// there (-1: the start or end of the line), P3 or P6, P4 or P5 (NaN: any
/// level), the page x and y at which the slur then ends as it is drawn (y
/// NaN with the level), and the page x and y of the note head's middle that
/// lies farthest from there (NaN without a note).
pub fn ends(file: &MusFile, slur: &Draft) -> Vec<f32> {
    let items: Vec<Draft> = file.items.iter().map(Draft::of).collect();
    let mut with_slur = file.clone();
    with_slur.items.push(slur.to_item());
    let doc = Document::new(&with_slur);
    let Some(drawn) = doc.item(ItemId(items.len() as u32)) else { return Vec::new() };
    let staff = doc.staff_of(drawn);
    let offset = page_offset(drawn.staff());
    let (dx, dy) = (f64::from(offset.x), f64::from(offset.y));
    let page_y = |level: f32| (staff.y(f64::from(level)) + dy) as f32;
    slur_ends(slur, &items, &doc.staves)
        .into_iter()
        .flat_map(|end| {
            let (at, level, other) = match end.side {
                Side::Start => (3, 4, (6, slur.get(6).max(end.at + 20.0))),
                Side::End => (6, 5, (3, slur.get(3).min(end.at - 20.0))),
            };
            let changed = drawn.with_params(&[(at, end.at), (level, end.level.unwrap_or(slur.get(level))), other]);
            let shape = slur::shape(&doc, drawn.changed(&changed));
            let point = if end.side == Side::Start { shape.left } else { shape.right };
            let (x, y) = ((point.x + dx) as f32, (point.y + dy) as f32);
            let below = slur.get(7) < 0.0;
            let tie = matches!(slur.get(8), -2.0 | -3.0);
            let note = end.item.map(|i| &items[i]).filter(|_| end.level.is_some());
            let head = note.map(|note| {
                // Notes that sound together share a slur, a tie has one of them.
                let chord = items.iter().filter(|d| !tie && d.code() == 1 && d.get(2) == note.get(2) && d.get(3) == note.get(3));
                let levels = chord.chain([note]).map(|d| d.get(4) % 100.0);
                levels.reduce(|a, b| if below { a.max(b) } else { a.min(b) }).unwrap_or(0.0)
            });
            [
                if end.side == Side::Start { 0.0 } else { 1.0 },
                end.item.map_or(-1.0, |i| i as f32),
                end.at,
                end.level.unwrap_or(f32::NAN),
                x,
                end.level.map_or(f32::NAN, |_| y),
                note.map_or(f32::NAN, |note| (page::x(note.get(3)) + HALF_HEAD * staff.step + dx) as f32),
                head.map_or(f32::NAN, page_y),
            ]
        })
        .collect()
}

#[wasm_bindgen]
impl Score {
    /// The places for the ends of a slur with parameters P1, P2, …
    /// (`params`), which need not be in the score, eight numbers each: 0 for
    /// its left end or 1 for its right one, the index of the note or rest
    /// there (-1: the start or end of the line), P3 or P6, P4 or P5 (NaN: any
    /// level), the page x and y of the slur's end there (y NaN with the
    /// level), and the page x and y of the middle of the note's head (NaN
    /// without one; of a chord the one farthest from the slur). None for
    /// endings. The time grows with the number of items.
    #[wasm_bindgen(js_name = slurEnds)]
    pub fn slur_ends(&self, params: Vec<f32>) -> Vec<f32> {
        ends(self.0.file(), &Draft::new(&params))
    }
}

/// P7 of a slur with parameters P1, P2, … (`params`) as CR sets it for its
/// length and slope, on the side it curves to.
#[wasm_bindgen(js_name = defaultCurve)]
pub fn default_curve_of(params: Vec<f32>) -> f32 {
    let mut slur = Draft::new(&params);
    default_curve(&mut slur);
    slur.get(7)
}

#[cfg(test)]
mod tests {
    use super::*;
    use score_render::codes;
    use std::path::PathBuf;

    fn mozart() -> MusFile {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../assets/samples/mozart.mus");
        MusFile::parse(&std::fs::read(path).unwrap()).unwrap()
    }

    #[test]
    fn a_slur_put_at_its_places_ends_there() {
        let file = mozart();
        for p8 in [0.0, -1.0, -2.0] {
            let slur = Draft::new(&[5.0, 7.0, 50.0, 14.0, 14.0, 70.0, 3.0, p8]);
            let words = ends(&file, &slur);
            let places: Vec<&[f32]> = words.chunks(END_WORDS).collect();
            assert_eq!(words.len() % END_WORDS, 0);
            let of = |side: f32| places.iter().filter(|p| p[0] == side && !p[3].is_nan()).copied().collect::<Vec<_>>();
            let (start, end) = (of(0.0)[1], of(1.0)[4]);
            let note = &file.items[start[1] as usize];
            assert_eq!((note.code(), note.param(2), note.param(3)), (codes::NOTE, 7.0, start[2]));
            assert!(start[7] < start[5], "the slur is above the head");
            let mut placed = slur.clone();
            [(3, start[2]), (4, start[3]), (6, end[2]), (5, end[3])].into_iter().for_each(|(n, v)| placed.set(n, v));
            let mut with_slur = file.clone();
            with_slur.items.push(placed.to_item());
            let doc = Document::new(&with_slur);
            let shape = slur::shape(&doc, doc.item(ItemId(file.items.len() as u32)).unwrap());
            let offset = page_offset(7);
            let (dx, dy) = (f64::from(offset.x), f64::from(offset.y));
            let close = |a: f64, b: f32| (a - f64::from(b)).abs() < 1.0;
            assert!(close(shape.left.x + dx, start[4]) && close(shape.left.y + dy, start[5]), "{start:?}");
            assert!(close(shape.right.x + dx, end[4]) && close(shape.right.y + dy, end[5]), "{end:?}");
        }
    }

    #[test]
    fn the_curve_is_that_of_cr() {
        assert_eq!(default_curve_of(vec![5.0, 1.0, 100.0, 5.0, 5.0, 120.0, -3.0, -1.0]), -1.9);
    }
}

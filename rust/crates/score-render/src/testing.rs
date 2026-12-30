//! Small files and what they draw, for the unit tests.

use score_format::{Item, MusFile};

use crate::display::{ItemId, Point, Shape};
use crate::document::{Document, Medium, Options};

/// A file of a size-1 staff 1, then `items`.
pub fn file(items: &[&[f32]]) -> MusFile {
    let staff: &[f32] = &[8.0, 1.0, 0.0, 0.0, 1.0];
    MusFile { items: std::iter::once(staff).chain(items.iter().copied()).map(Item::from_values).collect(), ..MusFile::empty() }
}

/// The default options for `medium`.
pub fn on(medium: Medium) -> Options {
    Options { medium, ..Options::default() }
}

/// The shapes item `n` of `file` draws for `options`.
pub fn shapes_with(file: &MusFile, n: u32, options: Options) -> Vec<Shape> {
    let list = crate::render(&Document::with_options(file, options));
    list.shapes.into_iter().filter(|s| s.source == Some(ItemId(n))).collect()
}

/// The shapes item `n` of `file` draws on the screen.
pub fn shapes(file: &MusFile, n: u32) -> Vec<Shape> {
    shapes_with(file, n, Options::default())
}

/// Every point of `shape`.
pub fn points(shape: &Shape) -> impl Iterator<Item = Point> + '_ {
    shape.paths.iter().flatten().copied()
}

/// The middle of a shape's bounding box.
pub fn centre(shape: &Shape) -> (i32, i32) {
    let (xs, ys): (Vec<i32>, Vec<i32>) = points(shape).map(|p| (p.x, p.y)).unzip();
    let mid = |v: &[i32]| (v.iter().min().unwrap() + v.iter().max().unwrap()) / 2;
    (mid(&xs), mid(&ys))
}

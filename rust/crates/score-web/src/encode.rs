//! A flat encoding of a display list that crosses into JavaScript as typed
//! arrays and one small JSON string.
//!
//! `shapes` (`Uint32Array`) holds one record per shape, in drawing order:
//!
//! | word | meaning |
//! |---|---|
//! | 0 | flags: bit 0 set = filled (even-odd), clear = polyline |
//! | 1 | colour as `0xRRGGBB` |
//! | 2 | source item index + 1; 0 = no source item |
//! | 3 | pen width in hundredths of an engine unit; 0 = the default pen |
//! | 4 | opacity in percent |
//! | 5 | number of paths `n` |
//! | 6 … 5+n | number of points of each path |
//!
//! `coords` (`Int32Array`) holds `x, y` of every point of every path, in the
//! same order, in page coordinates (engine units, y up).
//!
//! `texts` is a JSON array of the text runs with the fields of [`TextRun`];
//! a run's `source` is its item's index or null, its `colour` `[r, g, b]`.

use score_render::{Colour, DisplayList, ItemId, Shape, ShapeKind, TextRun};
use serde::Serialize;

/// Bit 0 of a record's flags: the shape is filled.
pub const FLAG_FILL: u32 = 1;

/// A display list in the form the module describes.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Encoded {
    /// One record per shape.
    pub shapes: Vec<u32>,
    /// x, y of the points the records count.
    pub coords: Vec<i32>,
    /// The text runs as JSON.
    pub texts: String,
}

/// A text run as JavaScript reads it, in the units of [`TextRun`].
#[derive(Serialize)]
struct RunRow<'a> {
    font: &'a str,
    height: f32,
    width: f32,
    escapement: i32,
    colour: [u8; 3],
    opacity: f32,
    weight: i32,
    italic: bool,
    underline: bool,
    outline: bool,
    strings: Vec<StringRow<'a>>,
    source: Option<u32>,
}

/// One string of a run, from the point (`x`, `y`) on its baseline.
#[derive(Serialize)]
struct StringRow<'a> {
    text: &'a str,
    x: i32,
    y: i32,
}

impl<'a> From<&'a TextRun> for RunRow<'a> {
    fn from(run: &'a TextRun) -> Self {
        RunRow {
            font: &run.font,
            height: run.height,
            width: run.width,
            escapement: run.escapement,
            colour: [run.colour.r, run.colour.g, run.colour.b],
            opacity: run.opacity,
            weight: run.weight,
            italic: run.italic,
            underline: run.underline,
            outline: run.outline,
            strings: run.strings.iter().map(|s| StringRow { text: &s.text, x: s.origin.x, y: s.origin.y }).collect(),
            source: run.source.map(|id| id.0),
        }
    }
}

/// `colour` as `0xRRGGBB`.
fn rgb(colour: Colour) -> u32 {
    u32::from(colour.r) << 16 | u32::from(colour.g) << 8 | u32::from(colour.b)
}

/// The index of the source item + 1, or 0 for none.
fn source_word(source: Option<ItemId>) -> u32 {
    source.map_or(0, |id| id.0 + 1)
}

/// A shape's record without its coordinates.
fn header(shape: &Shape) -> impl Iterator<Item = u32> + '_ {
    let flags = match shape.kind {
        ShapeKind::Fill => FLAG_FILL,
        ShapeKind::Stroke => 0,
    };
    let width = (shape.width.max(0.0) * 100.0).round() as u32;
    let opacity = (shape.opacity * 100.0).round() as u32;
    [flags, rgb(shape.colour), source_word(shape.source), width, opacity, shape.paths.len() as u32]
        .into_iter()
        .chain(shape.paths.iter().map(|path| path.len() as u32))
}

/// x, y of every point of a shape.
fn coords(shape: &Shape) -> impl Iterator<Item = i32> + '_ {
    shape.paths.iter().flatten().flat_map(|p| [p.x, p.y])
}

/// Encodes `list` for JavaScript, in time linear in its points and characters.
pub fn encode(list: &DisplayList) -> Encoded {
    let texts: Vec<RunRow<'_>> = list.texts.iter().map(RunRow::from).collect();
    Encoded {
        shapes: list.shapes.iter().flat_map(header).collect(),
        coords: list.shapes.iter().flat_map(coords).collect(),
        texts: serde_json::to_string(&texts).expect("strings and numbers serialise"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use score_render::{PlacedText, Point, TextRun};

    #[test]
    fn encodes_records_in_order() {
        let list = DisplayList {
            shapes: vec![
                Shape {
                    kind: ShapeKind::Fill,
                    colour: Colour { r: 0x12, g: 0x34, b: 0x56 },
                    paths: vec![vec![Point::new(1, 2), Point::new(3, 4), Point::new(5, 6)], vec![Point::new(7, 8)]],
                    width: 12.5,
                    opacity: 0.4,
                    source: Some(ItemId(4)),
                },
                Shape {
                    kind: ShapeKind::Stroke,
                    colour: Colour::BLACK,
                    paths: vec![vec![Point::new(-1, -2), Point::new(9, 9)]],
                    width: 0.0,
                    opacity: 1.0,
                    source: None,
                },
            ],
            texts: vec![],
        };
        let encoded = encode(&list);
        assert_eq!(encoded.shapes, vec![1, 0x123456, 5, 1250, 40, 2, 3, 1, 0, 0, 0, 0, 100, 1, 2]);
        assert_eq!(encoded.coords, vec![1, 2, 3, 4, 5, 6, 7, 8, -1, -2, 9, 9]);
    }

    #[test]
    fn texts_are_rows_with_the_fields_of_a_run() {
        let run = TextRun {
            font: "Times".into(),
            height: 487.25,
            width: 201.0,
            escapement: 0,
            colour: Colour { r: 0, g: 115, b: 51 },
            opacity: 0.5,
            weight: 400,
            italic: false,
            underline: false,
            outline: true,
            strings: vec![PlacedText { origin: Point::new(10, -20), text: "\"é\"".into() }],
            source: Some(ItemId(2)),
        };
        let list = DisplayList { shapes: vec![], texts: vec![run.clone(), TextRun { source: None, strings: vec![], ..run }] };
        let rows: serde_json::Value = serde_json::from_str(&encode(&list).texts).unwrap();
        let strings = serde_json::json!([{ "text": "\"é\"", "x": 10, "y": -20 }]);
        let row = |source: Option<u32>, strings| {
            serde_json::json!({
                "font": "Times", "height": 487.25, "width": 201.0, "escapement": 0, "colour": [0, 115, 51], "opacity": 0.5, "weight": 400,
                "italic": false, "underline": false, "outline": true, "strings": strings, "source": source,
            })
        };
        assert_eq!(rows, serde_json::json!([row(Some(2), strings), row(None, serde_json::json!([]))]));
    }
}

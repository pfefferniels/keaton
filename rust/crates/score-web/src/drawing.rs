//! Drawings of one's own: vector symbols drawn on the page, kept in `.DRW`
//! files and shown by user symbols (code 11).
//!
//! A drawing travels as points, three numbers each: x and y in page
//! coordinates and the pen of the library format (1 starts a line, 2 a
//! filled shape, 3 a hole in the filled shape before it, 0 goes on). In its
//! file the points stand on a grid of library units around the item's place,
//! four to a unit at the usual size, so the item's size is P6 = 0.25.
//!
//! A drawing is a file of its own, named by what is in it: the same drawing
//! has the same name everywhere, and changing one makes another file, so
//! that undo and other scores keep what they had.

use score_format::drw::MAX_COMPACT_POINTS;
use score_format::{DrwLibrary, DrwRecord, Item, MusFile};
use score_render::geometry::turned;
use score_render::page::page_offset;
use score_render::symbols::library::library_unit;
use score_render::symbols::{user, Scale, SymbolCall};
use score_render::units::Pos;
use score_render::{codes, render_item, DisplayList, ItemId, ItemRef};
use wasm_bindgen::prelude::*;

use crate::editing::Outcome;
use crate::placing::{place_at, place_on, Place};
use crate::{EncodedList, Score};

/// P6 of a drawing: its grid is four times as fine as the libraries'.
const SIZE: f32 = 0.25;
/// Numbers per point: x, y, pen.
const WORDS: usize = 3;
/// The name of the symbol in a drawing's file.
const SYMBOL_NAME: &str = "draw";
/// The file a preview is drawn from; no drawing can have its name.
const PREVIEW: &str = "~SKETCH.DRW";
/// The parameters of a code-11 item: symbol, sizes, rotation, print pixels, and the words of the file name.
const SYMBOL: usize = 5;
const SIZE_X: usize = 6;
const SIZE_Y: usize = 7;
const ROTATION: usize = 9;
const PIXELS: usize = 10;
const NAME_FROM: usize = 14;
const NAME_TO: usize = 45;
/// The last word a name may fill that leaves P25 and P26 to layer and colour.
const SHORT_NAME_TO: usize = 24;
/// Above four blanks read as a number, which may pad a file name.
const BLANK: f32 = 1e-6;

/// Where the grid of a drawing lies: the page point of its origin and the size of its unit.
struct Grid {
    origin: Pos,
    unit: Scale,
}

impl Grid {
    /// The grid of the drawing that the code-11 item `item` shows in `file`, before its rotation.
    fn of(file: &MusFile, item: &Item) -> Self {
        let doc = score_render::Document::new(file);
        let item = ItemRef { id: ItemId(0), item };
        let at = doc.position(item);
        let offset = page_offset(item.staff());
        let call = SymbolCall::sized(0, f64::from(item.p(SIZE_X)), f64::from(item.p(SIZE_Y)));
        Grid {
            origin: Pos::new(at.x + f64::from(offset.x), at.y + f64::from(offset.y)),
            unit: library_unit(doc.staff_of(item).step, &call, 1.0),
        }
    }

    /// The records of the page points `points` on this grid.
    fn records(&self, points: &[f32]) -> Vec<DrwRecord> {
        let on_grid = |v: f32, from: f64, unit: f64| ((f64::from(v) - from) / unit).round().clamp(-32000.0, 32000.0) as f32;
        let (points, _) = points.as_chunks::<WORDS>();
        points
            .iter()
            .map(|&[x, y, pen]| DrwRecord { x: on_grid(x, self.origin.x, self.unit.x), y: on_grid(y, self.origin.y, self.unit.y), pen: pen as i16 })
            .collect()
    }
}

/// Why points are no drawing, or `None`.
fn refused(points: &[f32]) -> Option<&'static str> {
    let count = points.len() / WORDS;
    if !points.len().is_multiple_of(WORDS) || points.iter().any(|v| !v.is_finite()) {
        return Some("a drawing's points are three numbers each");
    }
    match count {
        0 => Some("there is nothing drawn"),
        n if n > MAX_COMPACT_POINTS => Some("the drawing has more points than a .DRW file holds"),
        _ => None,
    }
}

/// The name of a drawing with the file contents `bytes`: `D` and seven
/// letters and digits of a hash (FNV-1a) of them.
fn name_of(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 36] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    let hash = bytes.iter().fold(0xcbf2_9ce4_8422_2325_u64, |hash, &b| (hash ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3));
    let digits = (0..7).scan(hash, |rest, _| {
        let digit = DIGITS[(*rest % 36) as usize];
        *rest /= 36;
        Some(char::from(digit))
    });
    format!("D{}.DRW", digits.collect::<String>())
}

/// The parameters up to P24 that make a code-11 item name `file`: P14 on, four characters each, and 0 after them.
fn name_params(file: &str) -> impl Iterator<Item = (usize, f32)> + '_ {
    let bytes = file.as_bytes();
    let word = move |i: usize| -> f32 {
        let at = |k: usize| bytes.get(4 * i + k).copied().unwrap_or(if 4 * i < bytes.len() { b' ' } else { 0 });
        f32::from_le_bytes([at(0), at(1), at(2), at(3)])
    };
    (NAME_FROM..=SHORT_NAME_TO).enumerate().map(move |(i, n)| (n, word(i)))
}

/// What to change in the parameters of a code-11 item so that it shows the drawing `file` as drawn, with a pen
/// `pixels` print pixels wider than the default. What a longer name, or blanks behind it, left in P25 and on goes;
/// layer and colour stay.
fn drawing_params(item: &Item, file: &str, pixels: f32) -> Vec<(usize, f32)> {
    let long = item.param(SHORT_NAME_TO).abs() >= BLANK;
    let of_name = |n: &usize| long || (item.param(*n) != 0.0 && item.param(*n).abs() < BLANK);
    let rest = (SHORT_NAME_TO + 1..=item.params().len().min(NAME_TO)).filter(of_name).map(|n| (n, 0.0));
    let shown = [(SYMBOL, 0.0), (SIZE_X, SIZE), (SIZE_Y, 0.0), (ROTATION, 0.0), (PIXELS, pixels.round())];
    shown.into_iter().chain(name_params(file)).chain(rest).collect()
}

/// `item` with the parameters `changes`.
fn changed(item: &Item, changes: &[(usize, f32)]) -> Item {
    let mut values = item.values();
    values.resize(values.len().max(changes.iter().map(|&(n, _)| n).max().unwrap_or(0)), 0.0);
    changes.iter().for_each(|&(n, value)| values[n - 1] = value);
    Item::from_values(&values)
}

/// An item for a new drawing of `points`: its left edge at P3, its middle at P4 of the staff nearest to it
/// (staff 1 where it would be when there is none).
fn new_item(file: &MusFile, points: &[f32]) -> Item {
    let range = |k: usize| {
        let values = points.as_chunks::<WORDS>().0.iter().map(move |p| f64::from(p[k]));
        values.fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), v| (low.min(v), high.max(v)))
    };
    let ((left, _), (bottom, top)) = (range(0), range(1));
    let middle = (bottom + top) / 2.0;
    let Place { staff, p3, p4 } = place_at(file, left, middle)
        .unwrap_or_else(|| place_on(&score_render::Document::new(file).staves.get(1), left, middle));
    Item::from_values(&[codes::USER_SYMBOL as f32, staff as f32, p3, p4])
}

/// The item that shows the drawing `points` in place of `item`, or new, with the changes that make it so and
/// the file, under `name` or a name of its own.
struct Drawn {
    item: Item,
    changes: Vec<(usize, f32)>,
    name: String,
    bytes: Vec<u8>,
}

impl Drawn {
    fn new(file: &MusFile, item: Option<&Item>, points: &[f32], pixels: f32, name: Option<&str>) -> Result<Self, &'static str> {
        if let Some(why) = refused(points) {
            return Err(why);
        }
        let base = item.cloned().unwrap_or_else(|| new_item(file, points));
        let sized = changed(&base, &[(SIZE_X, SIZE), (SIZE_Y, 0.0)]);
        let library = DrwLibrary::of_one(SYMBOL_NAME, Grid::of(file, &sized).records(points));
        let bytes = library.to_compact_bytes().ok_or("the drawing does not fit a .DRW file")?;
        let name = name.map_or_else(|| name_of(&bytes), str::to_owned);
        let changes = drawing_params(&base, &name, pixels);
        Ok(Drawn { item: changed(&base, &changes), changes, name, bytes })
    }

    /// Hands the file to the renderer.
    fn keep(&self) {
        user::add(&self.name, &self.bytes).expect("a library just written reads back");
    }
}

/// The points of the symbol that the code-11 item `item` shows, where they lie on the page; `None` for another
/// item or a symbol that is not there.
pub fn points_of(file: &MusFile, item: &Item) -> Option<Vec<f32>> {
    if item.code() != codes::USER_SYMBOL {
        return None;
    }
    let library = user::find(&user::file_name(item)?)?;
    let records = &library.library.symbols.get(usize::try_from(item.param(SYMBOL) as i32).ok()?)?.records;
    let Grid { origin, unit } = Grid::of(file, item);
    // The renderer turns a symbol only by a rotation whose integer part is not 0.
    let rotation = Some(f64::from(item.param(ROTATION))).filter(|r| r.trunc() != 0.0).unwrap_or(0.0);
    let on_page = |r: &DrwRecord| {
        let at = Pos::new(origin.x + f64::from(r.x) * unit.x, origin.y + f64::from(r.y) * unit.y);
        let at = turned(at, origin, rotation);
        [at.x as f32, at.y as f32, f32::from(r.pen)]
    };
    (!records.is_empty()).then(|| records.iter().flat_map(on_page).collect())
}

/// What the drawing `points` looks like in place of `item`, or new.
fn preview(file: &MusFile, item: Option<&Item>, points: &[f32], pixels: f32) -> Result<DisplayList, &'static str> {
    let drawn = Drawn::new(file, item, points, pixels, Some(PREVIEW))?;
    drawn.keep();
    let mut list = DisplayList::default();
    render_item(&score_render::Document::new(file), ItemRef { id: ItemId(0), item: &drawn.item }, &mut list);
    Ok(list)
}

/// The files that the user symbols of `file` name, each once, without those every WinScore has.
pub fn files_of(file: &MusFile) -> Vec<String> {
    let symbols = file.items.iter().filter(|item| item.code() == codes::USER_SYMBOL);
    let mut names: Vec<String> = symbols.filter_map(user::file_name).filter(|name| !user::is_shipped(name)).collect();
    names.sort();
    names.dedup();
    names
}

/// Hands over the `.DRW` file `bytes` called `name`, for every user symbol
/// (code 11) of any score that names it; render the page again to see it.
/// Throws when it is no symbol library.
#[wasm_bindgen(js_name = addDrawingFile)]
pub fn add_drawing_file(name: &str, bytes: &[u8]) -> Result<(), JsError> {
    Ok(user::add(name, bytes)?)
}

/// The bytes of the `.DRW` file `name` that was handed over or drawn;
/// `undefined` when there is none.
#[wasm_bindgen(js_name = drawingFile)]
pub fn drawing_file(name: &str) -> Option<Vec<u8>> {
    user::added(&user::normalized(name)?).map(|file| file.bytes.clone())
}

#[wasm_bindgen]
impl Score {
    /// The names of the `.DRW` files that the score's user symbols are drawn
    /// from, each once, without the two that come with WinScore.
    #[wasm_bindgen(js_name = drawingFiles)]
    pub fn drawing_files(&self) -> Vec<String> {
        files_of(self.0.file())
    }

    /// The points of the symbol that user symbol `index` shows, three
    /// numbers each: x, y on the page and the pen (1 starts a line, 2 a
    /// filled shape, 3 a hole in it, others go on). `undefined` for other
    /// items and for a symbol whose file is not there.
    #[wasm_bindgen(js_name = drawingPoints)]
    pub fn drawing_points(&self, index: u32) -> Option<Vec<f32>> {
        points_of(self.0.file(), self.0.item(ItemId(index))?)
    }

    /// What `insertDrawing`, or with `index` `setDrawing`, would draw.
    #[wasm_bindgen(js_name = drawingPreview)]
    pub fn drawing_preview(&self, index: Option<u32>, points: Vec<f32>, pixels: f32) -> Result<EncodedList, JsError> {
        let item = index.and_then(|index| self.0.item(ItemId(index)));
        preview(self.0.file(), item, &points, pixels).map(|list| EncodedList::from(&list)).map_err(JsError::new)
    }

    /// Adds a drawing as a user symbol (code 11) on the nearest staff, as one
    /// undo step, and selects it. `points` are as `drawingPoints` gives them;
    /// `pixels` widens the pen by so many 1/600 inch. Its `.DRW` file is among
    /// `drawingFiles` then. Throws for points that make no drawing.
    #[wasm_bindgen(js_name = insertDrawing)]
    pub fn insert_drawing(&mut self, points: Vec<f32>, pixels: f32) -> Result<Outcome, JsError> {
        let drawn = Drawn::new(self.0.file(), None, &points, pixels, None).map_err(JsError::new)?;
        drawn.keep();
        let result = self.0.editor_mut().insert_item(&drawn.item.values(), "Draw");
        self.finish(result)
    }

    /// Shows the drawing `points` in user symbol `index` in place of its own,
    /// as one undo step: a new file, so that others showing the old one stay.
    /// It lies on the page where it was drawn, at the usual size, not turned.
    #[wasm_bindgen(js_name = setDrawing)]
    pub fn set_drawing(&mut self, index: u32, points: Vec<f32>, pixels: f32) -> Result<Outcome, JsError> {
        let id = self.0.id(ItemId(index))?;
        let item = self.0.item(ItemId(index)).filter(|item| item.code() == codes::USER_SYMBOL);
        let item = item.ok_or_else(|| JsError::new("only a user symbol shows a drawing"))?;
        let drawn = Drawn::new(self.0.file(), Some(item), &points, pixels, None).map_err(JsError::new)?;
        drawn.keep();
        let mark = self.0.editor().mark();
        let mut outcome = {
            let result = self.0.editor_mut().set_params_of(&[(id, drawn.changes)], "Drawing");
            self.finish(result)?
        };
        if self.0.editor_mut().combine(mark, "Edit drawing") {
            outcome.label = "Edit drawing".to_owned();
        }
        Ok(outcome)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use score_render::render;

    /// A filled triangle with a hole, and a line, on the page.
    const POINTS: [f32; 27] = [
        9000.0, 30000.0, 2.0, 12000.0, 30000.0, 0.0, 10500.0, 33000.0, 0.0, //
        10000.0, 30500.0, 3.0, 11000.0, 30500.0, 0.0, 10500.0, 31500.0, 0.0, //
        13000.0, 30000.0, 1.0, 14000.0, 31000.0, 0.0, 13000.0, 32000.0, 0.0,
    ];

    fn ok<T>(result: Result<T, JsError>) -> T {
        result.unwrap_or_else(|_| panic!("refused"))
    }

    fn near(a: &[f32], b: &[f32], tolerance: f32) -> bool {
        a.len() == b.len() && a.iter().zip(b).all(|(a, b)| (a - b).abs() <= tolerance)
    }

    /// The staff of `size` that the drawings of the tests lie on.
    fn staff(size: f32) -> Score {
        let mut score = Score::empty();
        ok(score.insert_item(vec![8.0, 9.0, 0.0, 0.0, size], "staff"));
        score
    }

    #[test]
    fn a_drawing_lies_on_the_page_where_it_was_drawn() {
        for mut score in [Score::empty(), staff(1.0), staff(0.7), staff(1.4)] {
            assert_eq!(ok(score.insert_drawing(POINTS.to_vec(), 3.0)).label, "Draw");
            let index = score.selection()[0];
            // Half a grid unit, 1/160 inch over eight at the usual size.
            assert!(near(&score.drawing_points(index).unwrap(), &POINTS, 5.0), "{:?}", score.drawing_points(index));
            let item = score.0.item(ItemId(index)).unwrap();
            assert_eq!([5, 6, 7, 9, 10].map(|n| item.param(n)), [0.0, 0.25, 0.0, 0.0, 3.0]);
            assert_eq!(score.drawing_files(), [user::file_name(item).unwrap()]);
            assert!(score.undo().is_some() && score.drawing_files().is_empty());
        }
    }

    #[test]
    fn the_preview_is_what_is_inserted() {
        let mut score = staff(1.0);
        let shown = preview(score.0.file(), None, &POINTS, 2.0).unwrap();
        ok(score.insert_drawing(POINTS.to_vec(), 2.0));
        let item = score.selection()[0];
        let list = render(&score_render::Document::new(score.0.file()));
        let drawn: Vec<_> = list.shapes.into_iter().filter(|s| s.source == Some(ItemId(item))).map(|s| (s.paths, s.width)).collect();
        assert_eq!(drawn.len(), 2);
        assert_eq!(shown.shapes.into_iter().map(|s| (s.paths, s.width)).collect::<Vec<_>>(), drawn);
    }

    #[test]
    fn editing_makes_another_file_and_undo_brings_the_old_one_back() {
        let mut score = staff(1.0);
        ok(score.insert_drawing(POINTS.to_vec(), 0.0));
        let item = score.selection()[0];
        // Coloured, twice as large and turned: editing starts from what is seen.
        ok(score.set_params(item, vec![6, 9, 26], vec![0.5, 90.0, 990000.0], "look"));
        let (before, files) = (score.drawing_points(item).unwrap(), score.drawing_files());
        let mut moved = before.clone();
        moved.chunks_mut(3).for_each(|p| p[0] += 1000.0);
        assert_eq!(ok(score.set_drawing(item, moved.clone(), 4.0)).label, "Edit drawing");
        assert!(near(&score.drawing_points(item).unwrap(), &moved, 5.0));
        assert_eq!(score.0.item(ItemId(item)).unwrap().param(26), 990000.0);
        assert_ne!(score.drawing_files(), files);
        assert_eq!(score.undo().as_deref(), Some("Edit drawing"));
        assert_eq!((score.drawing_points(item).unwrap(), score.drawing_files()), (before, files));
    }

    #[test]
    fn a_drawing_is_named_by_what_is_in_it() {
        let mut score = staff(1.0);
        ok(score.insert_drawing(POINTS.to_vec(), 0.0));
        ok(score.insert_drawing(POINTS.to_vec(), 5.0));
        let [name] = &score.drawing_files()[..] else { panic!("{:?}", score.drawing_files()) };
        assert!(name.len() == 12 && name.starts_with('D') && name.ends_with(".DRW"), "{name}");
        let bytes = drawing_file(name).unwrap();
        assert_eq!(name_of(&bytes), *name);
        assert_eq!(drawing_file(&name.to_lowercase()), Some(bytes));
        assert!(drawing_file("KBRHY.DRW").is_none() && drawing_file("").is_none());
    }

    /// The shipped `KBRHY.DRW` has a long name's worth of blanks behind it in real files.
    #[test]
    fn symbols_of_other_files_can_be_edited_too() {
        let mut score = staff(1.0);
        let mut params = vec![11.0, 9.0, 40.0, 7.0, 1.0];
        params.resize(13, 0.0);
        params.extend(format!("{:128}", "KBRHY.DRW").as_bytes().chunks(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])));
        ok(score.insert_item(params, "symbol"));
        let item = score.selection()[0];
        let points = score.drawing_points(item).unwrap();
        assert_eq!(points.len(), 3 * 177);
        assert!(score.drawing_files().is_empty());
        ok(score.set_drawing(item, points.clone(), 0.0));
        assert!(near(&score.drawing_points(item).unwrap(), &points, 5.0));
        assert_eq!(score.drawing_files().len(), 1);
        assert_eq!([25, 26].map(|n| score.0.item(ItemId(item)).unwrap().param(n)), [0.0, 0.0]);
    }

    #[test]
    fn what_is_no_drawing_is_refused() {
        assert!(refused(&POINTS).is_none());
        for points in [vec![], vec![1.0, 2.0], vec![1.0, f32::NAN, 1.0], vec![0.0; 3 * (MAX_COMPACT_POINTS + 1)]] {
            assert!(refused(&points).is_some());
        }
        let score = staff(1.0);
        assert!(score.drawing_points(0).is_none() && score.drawing_points(9).is_none());
    }
}

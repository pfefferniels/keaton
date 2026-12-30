//! Symbol library files (`LBnnn0.DRW`), ten Code 9 symbols per file.
//!
//! Float variant, as used by most WinScore 5 library files:
//! * 11 little-endian i16 offsets, 1-based (FORTRAN) point indices: symbol k
//!   uses points `off[k] ..< off[k+1]`, with `off[0] = 0` read as 1;
//!   `off[10] - 1` is the point count;
//! * 10 names of 24 blank-padded characters. The engine ignores the names:
//!   a slot with a blank name is drawn from its offsets like any other (e.g.
//!   LB1300 slot 0); only offsets outside the point table leave it empty;
//! * N x-coordinates (f32), N y-coordinates (f32), N pen codes (i16), with
//!   N = `off[10] - 1`. Pen 1 starts a stroked line, 2 a filled polygon,
//!   3 a further path of the same filled object, 0 continues the current
//!   path. Negative pens (-1, -2, -3) occur too; the engine draws them as
//!   continuation points. [`Symbol::records`] keeps every point with its pen.
//!
//! The engine draws one library unit as 25 engine units (1/160 inch) at
//! normal size.
//!
//! Compact variant (all SCORE 4 libraries, WinScore's `KBRHY.DRW` and
//! `FAULT.DRW`, user symbols of code 11), as the engine reads it:
//! an MS Fortran unformatted sequential file (first byte `K`, sub-records of
//! up to 128 bytes framed by length bytes, 0x81 for a full one that
//! continues, 0x82 at the end). The first record holds 11 i16 offsets in
//! i16 words (from the second on converted to points as offset/3 + 1) and
//! 10 names of 5 characters; the rest is i16 triples x, y, pen in library
//! units. Behind n points the offset is 3n + 1; the slots after the last one
//! that is used have 1, so that the tenth, where it is unused, reads as all
//! the points of the file. [`DrwLibrary::to_compact_bytes`] writes it so too.

const SYMBOLS: usize = 10;
const NAME_LEN: usize = 24;
const OFFSETS_LEN: usize = 2 * (SYMBOLS + 1);
const HEADER_LEN: usize = OFFSETS_LEN + SYMBOLS * NAME_LEN;
const COMPACT_MAGIC: &[u8; 2] = b"KH";
const COMPACT_NAME_LEN: usize = 5;
const COMPACT_HEADER_LEN: usize = OFFSETS_LEN + SYMBOLS * COMPACT_NAME_LEN;
/// MS Fortran sub-record framing: a full 128-byte sub-record that continues, the end of the file.
const SUBRECORD_CONTINUES: u8 = 0x81;
const FULL_SUBRECORD: usize = 128;
const END_OF_FILE: u8 = 0x82;
/// The most points a compact library holds: its offsets, three words to a point, are i16.
pub const MAX_COMPACT_POINTS: usize = (i16::MAX as usize - 1) / 3;

/// Engine units per library unit at size factor 1.
pub const ENGINE_UNITS_PER_DRW_UNIT: f32 = 25.0;

/// One point of a symbol as stored: coordinates in library units and the pen code.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DrwRecord {
    pub x: f32,
    pub y: f32,
    pub pen: i16,
}

/// One symbol of a library.
#[derive(Debug, Clone, PartialEq)]
pub struct Symbol {
    /// The name without its padding; empty for a slot that has none.
    pub name: String,
    /// Every point in file order; none in an empty slot.
    pub records: Vec<DrwRecord>,
}

/// A library file: ten slots in file order.
#[derive(Debug, Clone, PartialEq)]
pub struct DrwLibrary {
    pub symbols: Vec<Symbol>,
}

/// Why bytes are not a symbol library.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DrwError {
    /// The file ends within the header.
    TooShort,
    /// A compact library whose record framing is broken.
    BadRecords,
    /// A named symbol's points lie outside the point table.
    BadOffsets,
    /// The file's length disagrees with its number of points.
    SizeMismatch { points: usize, file_len: usize },
}

impl std::fmt::Display for DrwError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DrwError::TooShort => write!(f, "file shorter than the library header"),
            DrwError::BadRecords => write!(f, "compact library records are cut short"),
            DrwError::BadOffsets => write!(f, "offsets of a named symbol fall outside the point table"),
            DrwError::SizeMismatch { points, file_len } => {
                write!(f, "{points} points do not fit a file of {file_len} bytes")
            }
        }
    }
}

impl std::error::Error for DrwError {}

/// The `i`th i16 of `bytes`.
fn i16_at(bytes: &[u8], i: usize) -> i16 {
    i16::from_le_bytes([bytes[2 * i], bytes[2 * i + 1]])
}

/// The `i`th f32 of `bytes`.
fn f32_at(bytes: &[u8], i: usize) -> f32 {
    f32::from_le_bytes([bytes[4 * i], bytes[4 * i + 1], bytes[4 * i + 2], bytes[4 * i + 3]])
}

/// A blank- or NUL-padded name.
fn padded_name(field: &[u8]) -> String {
    String::from_utf8_lossy(field).trim_end_matches([' ', '\0']).to_string()
}

impl DrwLibrary {
    /// Reads either variant of a library file.
    pub fn parse(bytes: &[u8]) -> Result<Self, DrwError> {
        if bytes.starts_with(COMPACT_MAGIC) {
            Self::parse_compact(bytes)
        } else {
            Self::parse_float(bytes)
        }
    }

    /// The float variant.
    fn parse_float(bytes: &[u8]) -> Result<Self, DrwError> {
        if bytes.len() < HEADER_LEN {
            return Err(DrwError::TooShort);
        }
        let offsets: Vec<usize> = (0..=SYMBOLS).map(|i| (i16_at(bytes, i).max(1) - 1) as usize).collect();
        let n = offsets[SYMBOLS];
        if HEADER_LEN + 10 * n != bytes.len() {
            return Err(DrwError::SizeMismatch { points: n, file_len: bytes.len() });
        }
        let data = &bytes[HEADER_LEN..];
        let xs = &data[..4 * n];
        let ys = &data[4 * n..8 * n];
        let pens = &data[8 * n..];
        let record = |i: usize| DrwRecord { x: f32_at(xs, i), y: f32_at(ys, i), pen: i16_at(pens, i) };
        let symbol = |k: usize| {
            let name = padded_name(&bytes[OFFSETS_LEN + k * NAME_LEN..][..NAME_LEN]);
            let (start, end) = (offsets[k], offsets[k + 1]);
            match start <= end && end <= n {
                true => Ok(Symbol { name, records: (start..end).map(record).collect() }),
                false if name.is_empty() => Ok(Symbol { name, records: Vec::new() }),
                false => Err(DrwError::BadOffsets),
            }
        };
        let symbols = (0..SYMBOLS).map(symbol).collect::<Result<_, _>>()?;
        Ok(Self { symbols })
    }

    /// The compact variant. A slot whose offsets fall outside the point table
    /// is empty.
    fn parse_compact(bytes: &[u8]) -> Result<Self, DrwError> {
        let records = fortran_records(&bytes[1..])?;
        let header = records.first().filter(|h| h.len() >= COMPACT_HEADER_LEN).ok_or(DrwError::TooShort)?;
        let raw: Vec<i16> = (0..=SYMBOLS).map(|i| i16_at(header, i)).collect();
        let first_points: Vec<i32> = raw
            .iter()
            .enumerate()
            .map(|(k, &o)| if k > 0 && o > 1 { i32::from(o) / 3 + 1 } else { i32::from(o) })
            .collect();
        let data: Vec<u8> = records[1..].concat();
        let words: Vec<i16> = (0..data.len() / 2).map(|i| i16_at(&data, i)).collect();
        let count = (i32::from(raw[SYMBOLS]) + 1).max(0) as usize / 3;
        if words.len() < 3 * count {
            return Err(DrwError::SizeMismatch { points: count, file_len: bytes.len() });
        }
        let record = |i: usize| DrwRecord { x: f32::from(words[3 * i]), y: f32::from(words[3 * i + 1]), pen: words[3 * i + 2] };
        let symbol = |k: usize| {
            let name = padded_name(&header[OFFSETS_LEN + k * COMPACT_NAME_LEN..][..COMPACT_NAME_LEN]);
            let (start, end) = (first_points[k], first_points[k + 1]);
            let range = if start >= 1 && start <= end && end as usize <= count + 1 {
                (start as usize - 1)..(end as usize - 1)
            } else {
                0..0
            };
            Symbol { name, records: range.map(record).collect() }
        };
        Ok(Self { symbols: (0..SYMBOLS).map(symbol).collect() })
    }

    /// A library with one symbol, called `name`, in its first slot.
    pub fn of_one(name: &str, records: Vec<DrwRecord>) -> Self {
        let empty = Symbol { name: String::new(), records: Vec::new() };
        let mut symbols = vec![empty; SYMBOLS];
        symbols[0] = Symbol { name: name.to_owned(), records };
        Self { symbols }
    }

    /// The library as a file of the compact variant, the one SCORE reads user
    /// symbols (code 11) from; coordinates are rounded to whole library units
    /// and names cut to five ASCII characters. `None` with more than
    /// [`MAX_COMPACT_POINTS`] points or without exactly ten slots.
    pub fn to_compact_bytes(&self) -> Option<Vec<u8>> {
        if self.symbols.len() != SYMBOLS {
            return None;
        }
        // An unused tenth slot read from such a file holds the points of all the others.
        let (last, others) = self.symbols.split_last()?;
        let echo = last.name.is_empty() && last.records.iter().eq(others.iter().flat_map(|s| &s.records));
        let slots = if echo { others } else { &self.symbols[..] };
        let points_before = |k: usize| -> usize { slots.iter().take(k).map(|s| s.records.len()).sum() };
        if points_before(SYMBOLS) > MAX_COMPACT_POINTS {
            return None;
        }
        let used = slots.iter().rposition(|s| !s.records.is_empty()).map_or(0, |last| last + 1);
        let offset = |k: usize| if k == SYMBOLS || k <= used { 3 * points_before(k) as i16 + 1 } else { 1 };
        let name = |symbol: &Symbol| -> [u8; COMPACT_NAME_LEN] {
            let mut field = [b' '; COMPACT_NAME_LEN];
            let letters = symbol.name.bytes().filter(|b| (b' '..=b'~').contains(b));
            field.iter_mut().zip(letters).for_each(|(to, from)| *to = from);
            field
        };
        let header: Vec<u8> = (0..=SYMBOLS)
            .flat_map(|k| offset(k).to_le_bytes())
            .chain(self.symbols.iter().flat_map(name))
            .collect();
        let points: Vec<u8> = slots
            .iter()
            .flat_map(|s| &s.records)
            .flat_map(|r| [r.x.round() as i16, r.y.round() as i16, r.pen])
            .flat_map(i16::to_le_bytes)
            .collect();
        let mut bytes = vec![COMPACT_MAGIC[0]];
        push_record(&mut bytes, &header);
        push_record(&mut bytes, &points);
        bytes.push(END_OF_FILE);
        Some(bytes)
    }
}

/// Adds `record` to an MS Fortran unformatted sequential file, in sub-records
/// framed by their lengths; an empty one is left out.
fn push_record(bytes: &mut Vec<u8>, record: &[u8]) {
    let mut chunks = record.chunks(FULL_SUBRECORD).peekable();
    while let Some(chunk) = chunks.next() {
        let length = if chunks.peek().is_some() { SUBRECORD_CONTINUES } else { chunk.len() as u8 };
        bytes.push(length);
        bytes.extend_from_slice(chunk);
        bytes.push(length);
    }
}

/// The records of an MS Fortran unformatted sequential file after its
/// first byte: each a run of sub-records, a length byte before and after.
fn fortran_records(mut bytes: &[u8]) -> Result<Vec<Vec<u8>>, DrwError> {
    let mut records = Vec::new();
    let mut current = Vec::new();
    while let Some((&length, rest)) = bytes.split_first() {
        if length == END_OF_FILE {
            break;
        }
        let size = if length == SUBRECORD_CONTINUES { FULL_SUBRECORD } else { usize::from(length) };
        let chunk = rest.get(..size).ok_or(DrwError::BadRecords)?;
        current.extend_from_slice(chunk);
        bytes = rest.get(size + 1..).ok_or(DrwError::BadRecords)?;
        if length != SUBRECORD_CONTINUES {
            records.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        records.push(current);
    }
    Ok(records)
}

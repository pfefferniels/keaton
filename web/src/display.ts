// Display lists as the painter sees them, decoded from score-web's flat
// encoding (rust/crates/score-web/src/encode.rs). Page coordinates in engine
// units: 1/4000 inch, origin at the paper's bottom-left corner, y up.

/** Lines or a filled outline, drawn with one pen in one colour. */
export interface Shape {
  fill: boolean;
  /** 0xRRGGBB */
  colour: number;
  /** Index of the source item, or null for screen aids and reference lists. */
  source: number | null;
  /** Pen width in engine units for the polyline or the fill's outline; 0 = the default pen. */
  width: number;
  /** Over 0 to 1; an item's consecutive elements of one opacity are laid on the page as one. */
  opacity: number;
  /** x, y pairs; views into one shared coordinate array. */
  paths: Int32Array[];
}

/** Characters set side by side from one place. */
export interface PlacedString {
  text: string;
  x: number;
  /** The baseline. */
  y: number;
}

/** Strings set in one font, size and colour. */
export interface TextRun {
  /** Red, green and blue, 0 to 255 each. */
  colour: [number, number, number];
  /** Tenths of a degree, clockwise. */
  escapement: number;
  /** The engine's font name (fonts.ts gives the face). */
  font: string;
  /** Character height (em size) in engine units. */
  height: number;
  italic: boolean;
  /** As Shape's. */
  opacity: number;
  strings: PlacedString[];
  underline: boolean;
  weight: number;
  /** Average character width in engine units, 0 = font default. */
  width: number;
  /** Outlined letters, stroked with the pen instead of filled. */
  outline: boolean;
  /** As Shape's. */
  source: number | null;
}

/** What is drawn, in the order it is drawn: the shapes, then the texts. */
export interface DisplayList {
  shapes: Shape[];
  texts: TextRun[];
}

/** An upright box on the page: its left and bottom edges, then its right and top ones. */
export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A display list as score-web hands it over (its EncodedList). */
export interface Encoded {
  readonly shapes: Uint32Array;
  readonly coords: Int32Array;
  readonly texts: string;
}

/** The bit of a record's flags that says it is filled. */
const FLAG_FILL = 1;
/** The words of a record before its path lengths. */
const HEADER_WORDS = 6;

/** Nothing drawn. */
export const EMPTY: DisplayList = { shapes: [], texts: [] };

/** One shape in the header array. */
interface Record {
  flags: number;
  colour: number;
  /** The item's index plus one, 0 for none. */
  source: number;
  /** Hundredths of an engine unit. */
  width: number;
  /** Percent. */
  opacity: number;
  /** How many points each path has. */
  lengths: Uint32Array;
}

/** The variable-length shape records of the header array. */
function* records(header: Uint32Array): Generator<Record> {
  for (let at = 0; at < header.length; ) {
    const [flags = 0, colour = 0, source = 0, width = 0, opacity = 100, count = 0] = header.subarray(at, at + HEADER_WORDS);
    const lengths = header.subarray(at + HEADER_WORDS, at + HEADER_WORDS + count);
    yield { flags, colour, source, width, opacity, lengths };
    at += HEADER_WORDS + count;
  }
}

/** Decodes score-web's flat encoding. Each getter of `encoded` copies out of wasm memory, so each is read once. */
export function decode(encoded: Encoded): DisplayList {
  const coords = encoded.coords;
  let point = 0;
  const take = (length: number) => {
    const path = coords.subarray(2 * point, 2 * (point + length));
    point += length;
    return path;
  };
  const source = (word: number) => (word === 0 ? null : word - 1);
  const shapes = Array.from(records(encoded.shapes), (r) => ({
    fill: (r.flags & FLAG_FILL) !== 0,
    colour: r.colour,
    source: source(r.source),
    width: r.width / 100,
    opacity: r.opacity / 100,
    paths: Array.from(r.lengths, take),
  }));
  return { shapes, texts: JSON.parse(encoded.texts) as TextRun[] };
}

/** The elements of `list` whose source item `keep` keeps, in their order. */
export function drawnBy(list: DisplayList, keep: (source: number | null) => boolean): DisplayList {
  return { shapes: list.shapes.filter((s) => keep(s.source)), texts: list.texts.filter((r) => keep(r.source)) };
}

/** The elements of `list` drawn for one item. */
export function elementsOf(list: DisplayList, item: number): DisplayList {
  return drawnBy(list, (source) => source === item);
}

/** The box around both; null for none, so that boxes can be reduced to the one around them all. */
export function union(a: Box | null, b: Box | null): Box | null {
  if (!a) return b;
  if (!b) return a;
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

/** The box around the points of `path`, null without any. One pass over the x, y pairs; this runs over every point of a page, so it avoids intermediate arrays. */
function pathBounds(path: Int32Array): Box | null {
  if (path.length < 2) return null;
  const box = { x0: path[0]!, y0: path[1]!, x1: path[0]!, y1: path[1]! };
  for (let i = 2; i + 1 < path.length; i += 2) {
    const x = path[i]!;
    const y = path[i + 1]!;
    if (x < box.x0) box.x0 = x;
    else if (x > box.x1) box.x1 = x;
    if (y < box.y0) box.y0 = y;
    else if (y > box.y1) box.y1 = y;
  }
  return box;
}

/** Ascent and descent of a character cell in em (roughly Times New Roman), as score-web's hit test uses. */
export const CELL_ASCENT = 0.8;
export const CELL_DESCENT = 0.25;

/** The box around the strings of `run`, their widths estimated from its average character's; null without any. */
function textBounds(run: TextRun): Box | null {
  const advance = run.width > 0 ? run.width : run.height / 2;
  return run.strings
    .map((s) => ({
      x0: s.x,
      y0: s.y - CELL_DESCENT * run.height,
      x1: s.x + advance * Math.max(1, s.text.length),
      y1: s.y + CELL_ASCENT * run.height,
    }))
    .reduce<Box | null>(union, null);
}

/** The box of every item index below `count` that `list` draws, in one pass; null for items it does not draw. */
export function itemBoxes(list: DisplayList, count: number): (Box | null)[] {
  const boxes: (Box | null)[] = new Array<Box | null>(count).fill(null);
  const grow = (item: number | null, box: Box | null) => {
    if (item !== null && item < count) boxes[item] = union(boxes[item] ?? null, box);
  };
  list.shapes.forEach((s) => s.paths.forEach((path) => grow(s.source, pathBounds(path))));
  list.texts.forEach((run) => grow(run.source, textBounds(run)));
  return boxes;
}

/** The box around the points of `shape`, its pen left out; null without any. */
export function shapeBounds(shape: Shape): Box | null {
  return shape.paths.map(pathBounds).reduce<Box | null>(union, null);
}

/** The box around everything `list` draws; null when it draws nothing. */
export function bounds(list: DisplayList): Box | null {
  return [...list.shapes.map(shapeBounds), ...list.texts.map(textBounds)].reduce<Box | null>(union, null);
}

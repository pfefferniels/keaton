// Paints display lists on a canvas the way SCORE draws them on paper, after
// the prologue of WinScore's PostScript output: polylines with a pen of
// physical width, the shape's own or 1/150 inch (`wdl lw`), round joins
// (`1 setlinejoin`) and butt caps; filled objects with the even-odd rule and
// then outlined with that same pen (`gsave eofill grestore stroke`); text on
// its baseline at the engine's y + 96, in the run's proportions. Pens scale
// with the zoom. Drawing happens in device pixels; horizontal and vertical
// shapes are snapped to them as the prologue's stroke adjustment snaps them,
// so staff lines, stems and barlines stay crisp, and curved and slanted
// outlines are antialiased.
import { elementsOf, shapeBounds, type Box, type DisplayList, type Shape, type TextRun } from './display';
import { pixelRatio } from './dom';
import { ascent, cssFont, stretch } from './fonts';
import { fitted, toDevice, UNITS_PER_INCH, type Transform } from './view';

/** A display list of the page. */
export interface Layer {
  list: DisplayList;
  /** Paint every element in this colour instead of its own. */
  tint?: string;
  /** How it is laid on the layers before it (default: over them). */
  composite?: GlobalCompositeOperation;
}

/** An item whose elements in `list` are drawn highlighted. */
export interface Highlight {
  list: DisplayList;
  item: number;
  /** Default: the selection's colour. */
  colour?: string;
}

/** Drawn over the page in device pixels, after the highlights: handles, guides, readouts. */
export type Overlay = (ctx: CanvasRenderingContext2D, t: Transform) => void;

/** What the canvas shows: the paper on the desk, the layers on it in their order, then highlights and overlays. */
export interface Scene {
  transform: Transform;
  paper: Box;
  layers: Layer[];
  highlights: Highlight[];
  overlays?: Overlay[];
}

/** The default pen in engine units, score_render::PEN: 1/150 inch, SCORE's PostScript `wdl lw`. */
const PEN = UNITS_PER_INCH / 150;
/** Around the paper: a quiet grey a step darker than the app's chrome (style.css `--chrome`, `--border`). */
const DESK = '#f0f0f0';
const PAPER = '#ffffff';
/** The paper's edge and shadow on the desk; sizes in CSS pixels. */
const PAPER_EDGE = 'rgb(0 0 0 / 0.14)';
const PAPER_SHADOW = 'rgb(0 0 0 / 0.1)';
const SHADOW_BLUR = 6;
const SHADOW_DROP = 1;
const HIGHLIGHT = '#2563eb';

/** 0xRRGGBB as a CSS colour. */
function hex(colour: number): string {
  return `#${colour.toString(16).padStart(6, '0')}`;
}

/** Red, green and blue as a CSS colour. */
function rgb([r, g, b]: [number, number, number]): string {
  return `rgb(${r} ${g} ${b})`;
}

/** Whether every segment of `path` (with its closing one) is horizontal or vertical. */
function isRectilinear(path: Int32Array, close: boolean): boolean {
  for (let i = 2; i + 1 < path.length; i += 2) {
    if (path[i] !== path[i - 2] && path[i + 1] !== path[i - 1]) return false;
  }
  const last = path.length - 2;
  return !close || path[0] === path[last] || path[1] === path[last + 1];
}

/** A distance in whole device pixels, at least one where there is any, so thin bars do not vanish. */
function whole(d: number): number {
  return d === 0 ? 0 : Math.sign(d) * Math.max(1, Math.round(Math.abs(d)));
}

/** Device pixels of page coordinates, an axis at a time. */
interface Placement {
  x: (x: number) => number;
  y: (y: number) => number;
}

/**
 * Where `shape`'s points go on the device. Horizontal and vertical shapes
 * (staff lines, stems, barlines, flat beams, rests) are snapped as PostScript's
 * stroke adjustment snaps them, which SCORE's prologue turns on: drawn with a
 * whole number of pixels `pen`, they run along pixel centres for an odd pen
 * and along pixel edges for an even one (or none), so both edges are crisp,
 * and every point lies a whole number of pixels from the shape's first, so
 * equal barlines and beams come out equally wide wherever they lie. Curved and
 * slanted outlines keep their exact positions (`pen` null) and are
 * antialiased: snapped, noteheads, dots and slurs would turn into steps.
 * Snapping moves a line by half a pixel at most, which matters less the wider
 * it is, so it applies at every width.
 */
function placement(t: Transform, shape: Shape, pen: number | null): Placement {
  const x = (x: number) => x * t.k + t.ox;
  const y = (y: number) => t.oy - y * t.k;
  const first = shape.paths[0];
  if (pen === null || !first || first.length < 2) return { x, y };
  const centre = pen % 2 === 1 ? 0.5 : 0;
  const snap = (to: (v: number) => number, origin: number) => {
    const from = to(origin);
    const at = Math.round(from - centre) + centre;
    return (v: number) => at + whole(to(v) - from);
  };
  return { x: snap(x, first[0]!), y: snap(y, first[1]!) };
}

/** Whether polyline `path` ends where it starts (box and frame outlines, circles), after at least two other points. */
function isClosed(path: Int32Array): boolean {
  const last = path.length - 2;
  return path.length >= 8 && path[0] === path[last] && path[1] === path[last + 1];
}

/**
 * Traces `shape`'s paths. A polyline that ends where it starts is closed, so
 * that its first corner is joined like the others instead of showing two
 * butt ends.
 */
function tracePaths(ctx: CanvasRenderingContext2D, shape: Shape, at: Placement) {
  shape.paths.forEach((path) => {
    if (path.length < 2) return;
    const closed = !shape.fill && isClosed(path);
    const end = closed ? path.length - 2 : path.length;
    ctx.moveTo(at.x(path[0]!), at.y(path[1]!));
    for (let i = 2; i + 1 < end; i += 2) ctx.lineTo(at.x(path[i]!), at.y(path[i + 1]!));
    if (shape.fill || closed) ctx.closePath();
  });
}

/** Page boxes of the shapes, measured once per decoded shape. */
const boxes = new WeakMap<Shape, Box | null>();

/** `shapeBounds` of `shape`, from `boxes` where it is known. */
function pageBox(shape: Shape): Box | null {
  let box = boxes.get(shape);
  if (box === undefined) {
    box = shapeBounds(shape);
    boxes.set(shape, box);
  }
  return box;
}

/**
 * Whether `shape`, drawn with a pen `pen` pixels wide, reaches into the
 * canvas. Shapes outside it are not traced at all, which matters when zoomed
 * in: wider pens make every traced outline dearer.
 */
function onCanvas(ctx: CanvasRenderingContext2D, t: Transform, shape: Shape, pen: number): boolean {
  const box = pageBox(shape);
  if (!box) return false;
  const margin = pen + 2;
  const { width, height } = ctx.canvas;
  return box.x1 * t.k + t.ox > -margin && box.x0 * t.k + t.ox < width + margin && t.oy - box.y0 * t.k > -margin && t.oy - box.y1 * t.k < height + margin;
}

/**
 * The pen of a shape in device pixels, 0 for none. Lines are at least a pixel
 * wide, so the thinnest (score-render's hairline of an engine unit, a print
 * pen narrowed to almost nothing) are drawn one pixel wide, never with the
 * default pen. The outline of a fill with the default pen goes down to half a
 * pixel: a whole one closes the gaps between beams at 75 % and less on a 1×
 * screen, while much thinner slurs and the thin strokes of glyphs fade to
 * grey. Thinner pens lower that floor in proportion, and an outline under a
 * tenth of a pixel is left out, so a fill whose outline is a hairline does not
 * visibly grow. Pens under one and a half pixels are drawn at most
 * a pixel wide: canvases draw such pens as hairlines, several times faster
 * than wider ones, and the quarter pixel or less this takes off each side does
 * not show. Snapped shapes take whole pixels, as stroke adjustment rounds
 * them, a fill none below half a pixel.
 */
function shapePen(t: Transform, shape: Shape, snapped: boolean): number {
  const width = shape.width || PEN;
  const pen = width * t.k;
  if (snapped) return Math.max(shape.fill ? 0 : 1, Math.round(pen));
  if (!shape.fill) return pen < 1.5 ? 1 : pen;
  const drawn = Math.max(pen, 0.5 * Math.min(1, width / PEN));
  if (drawn < 0.1) return 0;
  return drawn < 1.5 ? Math.min(drawn, 1) : drawn;
}

/** Outward corners that turn further are rounded with several points; smaller turns get a mitre. */
const ARC_STEP = Math.PI / 8;

/**
 * Traces `path`, a closed outline that does not cross itself, placed by `at`
 * and grown by `r` pixels, to be filled with the nonzero rule: what
 * filling the outline and stroking it with a pen 2r wide and round joins
 * covers. Canvases fill that as fast as the outline alone, and several times
 * faster than they stroke with a pen wider than a pixel. Outward corners are
 * rounded; inward ones take the mitre, which is exact there. Where an inward
 * corner needs more of its edges than they have (a notch or a curve narrower
 * than the pen), or the outline does not go round once, it traces nothing and
 * returns false.
 */
function traceGrown(ctx: CanvasRenderingContext2D, path: Int32Array, at: Placement, r: number): boolean {
  const points: number[] = [];
  for (let i = 0; i + 1 < path.length; i += 2) {
    const x = at.x(path[i]!);
    const y = at.y(path[i + 1]!);
    if (points.length === 0 || x !== points[points.length - 2] || y !== points[points.length - 1]) points.push(x, y);
  }
  if (points[0] === points[points.length - 2] && points[1] === points[points.length - 1]) points.length -= 2;
  const n = points.length / 2;
  if (n < 3) return false;
  // The edges as unit vectors, and which way round the outline goes.
  const ux: number[] = [];
  const uy: number[] = [];
  const length: number[] = [];
  let area = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const dx = points[2 * j]! - points[2 * i]!;
    const dy = points[2 * j + 1]! - points[2 * i + 1]!;
    length.push(Math.hypot(dx, dy));
    ux.push(dx / length[i]!);
    uy.push(dy / length[i]!);
    area += points[2 * i]! * points[2 * j + 1]! - points[2 * j]! * points[2 * i + 1]!;
  }
  const sense = Math.sign(area);
  if (sense === 0) return false;
  // How far each corner turns, outward positive, and how much of its edges an inward one takes.
  const sin: number[] = [];
  const cos: number[] = [];
  const taken: number[] = new Array<number>(n).fill(0);
  let turning = 0;
  for (let i = 0; i < n; i++) {
    const h = (i + n - 1) % n;
    sin.push(sense * (ux[h]! * uy[i]! - uy[h]! * ux[i]!));
    cos.push(ux[h]! * ux[i]! + uy[h]! * uy[i]!);
    turning += Math.atan2(sin[i]!, cos[i]!);
    if (sin[i]! < 0) {
      if (cos[i]! < -0.99) return false;
      const cut = (-r * sin[i]!) / (1 + cos[i]!);
      taken[h] = taken[h]! + cut;
      taken[i] = taken[i]! + cut;
    }
  }
  if (Math.abs(turning - 2 * Math.PI) > 0.1 || taken.some((cut, i) => cut >= length[i]!)) return false;
  let started = false;
  const to = (x: number, y: number) => {
    if (started) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
    started = true;
  };
  for (let i = 0; i < n; i++) {
    const h = (i + n - 1) % n;
    const x = points[2 * i]!;
    const y = points[2 * i + 1]!;
    // Outward normals of the edges before and after the corner.
    const ax = sense * uy[h]!;
    const ay = -sense * ux[h]!;
    const bx = sense * uy[i]!;
    const by = -sense * ux[i]!;
    const turn = Math.atan2(sin[i]!, cos[i]!);
    if (turn <= ARC_STEP) {
      const m = r / (1 + cos[i]!);
      to(x + m * (ax + bx), y + m * (ay + by));
      continue;
    }
    const steps = Math.ceil(turn / ARC_STEP);
    for (let k = 0; k <= steps; k++) {
      const a = (sense * turn * k) / steps;
      to(x + r * (ax * Math.cos(a) - ay * Math.sin(a)), y + r * (ax * Math.sin(a) + ay * Math.cos(a)));
    }
  }
  ctx.closePath();
  return true;
}

/** Paints `shape` in `colour`, if it reaches into the canvas. */
function paintShape(ctx: CanvasRenderingContext2D, t: Transform, shape: Shape, colour: string) {
  const snapped = shape.paths.every((path) => isRectilinear(path, shape.fill));
  const pen = shapePen(t, shape, snapped);
  if (!onCanvas(ctx, t, shape, pen)) return;
  const at = placement(t, shape, snapped ? pen : null);
  ctx.beginPath();
  const [outline] = shape.paths;
  if (shape.fill && pen > 1 && shape.paths.length === 1 && outline && traceGrown(ctx, outline, at, pen / 2)) {
    ctx.fillStyle = colour;
    ctx.fill();
    return;
  }
  tracePaths(ctx, shape, at);
  if (shape.fill) {
    ctx.fillStyle = colour;
    ctx.fill('evenodd');
  }
  if (pen > 0) {
    ctx.lineWidth = pen;
    ctx.strokeStyle = colour;
    ctx.stroke();
  }
}

/**
 * Rotation of a run's glyphs: clockwise by escapement/10 degrees, following
 * the clockwise line on which the engine places the characters
 * (escapement = 10 × P9). How GDI turns glyphs in a y-up mapping is
 * inferred, not observed on Windows.
 */
function glyphAngle(run: TextRun): number {
  return (run.escapement / 10) * (Math.PI / 180);
}

/** Paints `run` in `colour`, unless it is too small to be seen. */
function paintText(ctx: CanvasRenderingContext2D, t: Transform, run: TextRun, colour: string) {
  const size = run.height * t.k;
  if (size < 0.5) return;
  const angle = glyphAngle(run);
  const scaleX = stretch(run);
  // GDI turns text about the cell's top-left corner, one ascent above the
  // baseline, and the engine's positions of rotated characters allow for it
  // (P9), so the glyphs turn about that corner here too.
  const drop = ascent(run) * t.k;
  ctx.font = cssFont(run, size);
  ctx.fillStyle = colour;
  // Outlined letters as SCORE prints them, `false charpath lw stroke`, with
  // the default pen and, like lines, at least a pixel wide.
  ctx.strokeStyle = colour;
  ctx.lineWidth = Math.max(1, PEN * t.k);
  run.strings.forEach((s) => {
    const origin = toDevice(t, s.x, s.y);
    ctx.save();
    // The engine spaces the letters: x stays between pixels, or the spacing
    // would wobble; a level baseline sits on a pixel row, which keeps it crisp.
    ctx.translate(origin.x, (angle === 0 ? Math.round(origin.y) : origin.y) - drop);
    if (angle !== 0) ctx.rotate(angle);
    ctx.translate(0, drop);
    ctx.scale(scaleX, 1);
    if (run.outline) ctx.strokeText(s.text, 0, 0);
    else ctx.fillText(s.text, 0, 0);
    if (run.underline) {
      ctx.fillRect(0, size / 10, ctx.measureText(s.text).width, Math.max(1, size / 20));
    }
    ctx.restore();
  });
}

/** The staff numbers at the left (score-render draws them in Helvetica-Narrow, WinScore's dark green): grey here, in the window's black and white. */
const STAFF_NUMBER = '#a3a3a3';

/** Told from text in the same font by the dark green of score-render's staff.rs. */
function isStaffNumber(run: TextRun): boolean {
  const [r, g, b] = run.colour;
  return run.font === 'Helvetica-Narrow' && r === 0x00 && g === 0x73 && b === 0x33;
}

/** Pixels of the canvas, whole ones. */
interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Whether the edge of the canvas cuts the shapes off. */
  cut: boolean;
}

/** What `shapes` cover of the canvas, their pens included; null for nothing. */
function areaOf(ctx: CanvasRenderingContext2D, t: Transform, shapes: Shape[]): Area | null {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const shape of shapes) {
    const box = pageBox(shape);
    if (!box) continue;
    const margin = Math.max(1, (shape.width || PEN) * t.k) + 2;
    left = Math.min(left, box.x0 * t.k + t.ox - margin);
    right = Math.max(right, box.x1 * t.k + t.ox + margin);
    top = Math.min(top, t.oy - box.y1 * t.k - margin);
    bottom = Math.max(bottom, t.oy - box.y0 * t.k + margin);
  }
  const x = Math.max(0, Math.floor(left));
  const y = Math.max(0, Math.floor(top));
  const width = Math.min(ctx.canvas.width, Math.ceil(right)) - x;
  const height = Math.min(ctx.canvas.height, Math.ceil(bottom)) - y;
  const cut = left < 0 || top < 0 || right > ctx.canvas.width || bottom > ctx.canvas.height;
  return width > 0 && height > 0 ? { x, y, width, height, cut } : null;
}

/** The canvas of `emptySheet`, kept for the next time. */
let sheet: CanvasRenderingContext2D | null = null;

/** The empty surface translucent shapes are put together on, as large as `like`. */
function emptySheet(like: HTMLCanvasElement): CanvasRenderingContext2D {
  sheet ??= document.createElement('canvas').getContext('2d')!;
  // Setting its size clears a canvas and its state.
  sheet.canvas.width = like.width;
  sheet.canvas.height = like.height;
  setPen(sheet);
  return sheet;
}

/** `shapes` in stretches that are laid on the page as one: an item's shapes of one opacity below 1; an opaque shape stands alone. */
export function stretches(shapes: Shape[]): Shape[][] {
  const groups: Shape[][] = [];
  let last: Shape | undefined;
  for (const shape of shapes) {
    if (last && shape.opacity < 1 && shape.opacity === last.opacity && shape.source === last.source) groups.at(-1)!.push(shape);
    else groups.push([shape]);
    last = shape;
  }
  return groups;
}

/**
 * Paints shapes of which some are translucent. What an item draws at one
 * opacity is laid on the page as a whole, so that a stem does not show
 * through its notehead nor a fill through its outline: it is first drawn
 * opaque on a sheet beside the page, in the place of the pixels it covers
 * and moved by whole ones, so it is snapped as on the page. As many items as
 * fit are drawn on the sheet, in rows, before any is copied: a canvas is
 * duplicated when it is drawn on after having been copied from, which once
 * per item takes seconds a page.
 */
function paintTranslucent(ctx: CanvasRenderingContext2D, t: Transform, shapes: Shape[]) {
  const { width, height } = ctx.canvas;
  const groups = stretches(shapes);
  for (let start = 0; start < groups.length; ) {
    const beside = emptySheet(ctx.canvas);
    const placed = new Map<Shape[], { area: Area; x: number; y: number }>();
    let [x, y, row] = [0, 0, 0];
    let end = start;
    for (; end < groups.length; end++) {
      const group = groups[end]!;
      const area = group[0]!.opacity < 1 ? areaOf(ctx, t, group) : null;
      if (!area) continue;
      if (x + area.width > width) [x, y, row] = [0, y + row, 0];
      // An area is no larger than the sheet, so an empty one always takes it.
      if (y + area.height > height) break;
      beside.save();
      if (area.cut) {
        beside.beginPath();
        beside.rect(x, y, area.width, area.height);
        beside.clip();
      }
      const there: Transform = { k: t.k, ox: t.ox + x - area.x, oy: t.oy + y - area.y };
      group.forEach((shape) => paintShape(beside, there, shape, hex(shape.colour)));
      beside.restore();
      placed.set(group, { area, x, y });
      x += area.width;
      row = Math.max(row, area.height);
    }
    for (const group of groups.slice(start, end)) {
      const [shape] = group;
      const at = placed.get(group);
      if (shape!.opacity === 1) paintShape(ctx, t, shape!, hex(shape!.colour));
      else if (at) {
        const { area } = at;
        ctx.globalAlpha = shape!.opacity;
        ctx.drawImage(beside.canvas, at.x, at.y, area.width, area.height, area.x, area.y, area.width, area.height);
        ctx.globalAlpha = 1;
      }
    }
    start = end;
  }
}

/** Paints `list`, all of it opaque in `tint` if there is one. */
function paintList(ctx: CanvasRenderingContext2D, t: Transform, list: DisplayList, tint: string | null) {
  if (tint === null && list.shapes.some((shape) => shape.opacity < 1)) paintTranslucent(ctx, t, list.shapes);
  else list.shapes.forEach((shape) => paintShape(ctx, t, shape, tint ?? hex(shape.colour)));
  // Letters stand side by side, so each can go straight on the page.
  list.texts.forEach((run) => {
    ctx.globalAlpha = tint === null ? run.opacity : 1;
    paintText(ctx, t, run, tint ?? (isStaffNumber(run) ? STAFF_NUMBER : rgb(run.colour)));
  });
  ctx.globalAlpha = 1;
}

/** SCORE's line style: round joins (`1 setlinejoin`), PostScript's default butt caps. */
function setPen(ctx: CanvasRenderingContext2D) {
  ctx.lineJoin = 'round';
  ctx.lineCap = 'butt';
  ctx.textBaseline = 'alphabetic';
}

/** White paper on the desk, with a hairline edge and a soft shadow. */
function paintPaper(ctx: CanvasRenderingContext2D, t: Transform, paper: Box) {
  const dpr = pixelRatio();
  const a = toDevice(t, paper.x0, paper.y1);
  const b = toDevice(t, paper.x1, paper.y0);
  const x = Math.round(a.x);
  const y = Math.round(a.y);
  const width = Math.round(b.x) - x;
  const height = Math.round(b.y) - y;
  ctx.save();
  ctx.shadowColor = PAPER_SHADOW;
  ctx.shadowBlur = SHADOW_BLUR * dpr;
  ctx.shadowOffsetY = SHADOW_DROP * dpr;
  ctx.fillStyle = PAPER;
  ctx.fillRect(x, y, width, height);
  ctx.restore();
  const edge = Math.max(1, Math.round(dpr));
  ctx.lineWidth = edge;
  ctx.strokeStyle = PAPER_EDGE;
  ctx.strokeRect(x - edge / 2, y - edge / 2, width + edge, height + edge);
}

/** The part of a thumbnail's width and height left free on each side. */
const THUMBNAIL_MARGIN = 0.15;

/** Paints `list`, whose bounds are `box`, scaled to fit the canvas with a margin, for previews. */
export function paintThumbnail(ctx: CanvasRenderingContext2D, list: DisplayList, box: Box) {
  const { width, height } = ctx.canvas;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);
  setPen(ctx);
  paintList(ctx, fitted(box, width, height, THUMBNAIL_MARGIN), list, null);
}

/** Paints `scene` over the whole canvas. */
export function paint(ctx: CanvasRenderingContext2D, scene: Scene) {
  const { width, height } = ctx.canvas;
  const t = scene.transform;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = DESK;
  ctx.fillRect(0, 0, width, height);
  paintPaper(ctx, t, scene.paper);
  setPen(ctx);
  scene.layers.forEach((layer) => {
    ctx.globalCompositeOperation = layer.composite ?? 'source-over';
    paintList(ctx, t, layer.list, layer.tint ?? null);
  });
  ctx.globalCompositeOperation = 'source-over';
  scene.highlights.forEach(({ list, item, colour }) => paintList(ctx, t, elementsOf(list, item), colour ?? HIGHLIGHT));
  // Overlays draw their own lines, with the canvas defaults.
  ctx.lineWidth = 1;
  ctx.lineJoin = 'miter';
  scene.overlays?.forEach((overlay) => {
    ctx.save();
    overlay(ctx, t);
    ctx.restore();
  });
}

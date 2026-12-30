// The shapes of a drawing (drawing.ts): lines and filled areas through a few
// nodes, each a corner or round, and their translation to and from the
// points a .DRW file holds, which are joined by straight pieces.
// A curve through round nodes is the smoothest there is through three at a
// time: where they lie on a circle, it is that circle.
import type { Point } from './view';

/** A point a shape goes through; at a corner it may turn sharply. */
export interface Node extends Point {
  corner: boolean;
}

/** What is drawn: a line, a filled area, or a hole in the filled area before it. */
export type Ink = 'line' | 'fill' | 'hole';

/** One shape of a drawing, in page coordinates. */
export interface Path {
  ink: Ink;
  /** Whether it comes back to its first node. */
  closed: boolean;
  nodes: Node[];
  /** The points it was read from, which it keeps until it is changed. */
  points?: Point[];
}

/** The pens of the library format, which start a path; 0 goes on. */
const PENS: Record<Ink, number> = { line: 1, fill: 2, hole: 3 };
/** A shape read from points turns sharply where they turn by this much or more (35°, as the renderer has it). */
const CORNER = (35 * Math.PI) / 180;
/** Pieces of a curve turn by at most this (15°)… */
const MOST_TURN = Math.PI / 12;
/** … and stray by at most this many page units (1/4000 inch). */
const FLATNESS = 2;
/** A piece is this many steps of the file's grid long at least, or rounding to the grid would show as bends. */
const GRID_STEPS = 4;
/** The most nodes a shape gets when it is found from points. */
const MOST_NODES = 200;

const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const length = (v: Point) => Math.hypot(v.x, v.y);
const between = (a: Point, b: Point) => length(minus(a, b));

/** The turn from direction `a` to `b`, −π … π, positive counter-clockwise. */
function turn(a: Point, b: Point): number {
  return Math.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y);
}

/** `v` at length 1; `v` itself for no direction. */
function unit(v: Point): Point {
  const l = length(v);
  return l > 0 ? { x: v.x / l, y: v.y / l } : v;
}

/** `v` turned counter-clockwise by `angle`. */
function rotated(v: Point, angle: number): Point {
  const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
  return { x: v.x * cos - v.y * sin, y: v.x * sin + v.y * cos };
}

/** The direction at `p` of the circle through `before`, `p` and `after`. */
function tangent(before: Point, p: Point, after: Point): Point {
  const [u, v] = [minus(p, before), minus(after, p)];
  const [uu, vv] = [u.x * u.x + u.y * u.y, v.x * v.x + v.y * v.y];
  if (uu === 0 || vv === 0) return unit(uu === 0 ? v : u);
  const sum = { x: u.x / uu + v.x / vv, y: u.y / uu + v.y / vv };
  // Straight back the way it came: across.
  return length(sum) * Math.sqrt(Math.min(uu, vv)) > 1e-9 ? unit(sum) : rotated(unit(u), Math.PI / 2);
}

/** A cubic curve: its ends and their handles. */
type Curve = [Point, Point, Point, Point];

/** The node `i` of `path`, counted on past either end of a closed one; undefined beyond an open one's. */
function nodeAt({ nodes, closed }: Path, i: number): Node | undefined {
  return closed ? nodes[((i % nodes.length) + nodes.length) % nodes.length] : nodes[i];
}

/** How many curves join the nodes of `path`. */
function curveCount({ nodes, closed }: Path): number {
  return nodes.length < 2 ? 0 : closed && nodes.length > 2 ? nodes.length : nodes.length - 1;
}

/** The curve from node `i` of `path` to the next. */
function curveFrom(path: Path, i: number): Curve {
  const [a, b] = [nodeAt(path, i)!, nodeAt(path, i + 1)!];
  const chord = minus(b, a);
  /** By how much the curve leaves the chord at a node; null where that node is a corner or an end. */
  const lean = (before: Node | undefined, node: Node, after: Node | undefined) => (node.corner || !before || !after ? null : turn(chord, tangent(before, node, after)));
  const start = lean(nodeAt(path, i - 1), a, b);
  const end = lean(a, b, nodeAt(path, i + 2));
  // Next to a corner the piece is an arc: it leaves the corner as it arrives at the other node.
  const [from, to] = [start ?? (end === null ? 0 : -end), end ?? (start === null ? 0 : -start)];
  /** A circle's arc has handles this long; a sharper lean than a half circle's gets no longer ones. */
  const handle = (angle: number) => length(chord) / (3 * Math.max(0.5, Math.cos(angle / 2) ** 2));
  const reach = (angle: number) => {
    const v = rotated(unit(chord), angle);
    return { x: v.x * handle(angle), y: v.y * handle(angle) };
  };
  const [out, back] = [reach(from), reach(to)];
  return [a, { x: a.x + out.x, y: a.y + out.y }, { x: b.x - back.x, y: b.y - back.y }, b];
}

/** The point of `curve` at `t`, 0 to 1. */
function onCurve([a, b, c, d]: Curve, t: number): Point {
  const s = 1 - t;
  const [p, q, r, w] = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
  return { x: p * a.x + q * b.x + r * c.x + w * d.x, y: p * a.y + q * b.y + r * c.y + w * d.y };
}

/** The points of `curve` after its first, in straight pieces: as few as keep to it, for a file whose grid has steps of `grid`. */
function pieces(curve: Curve, grid: number): Point[] {
  const [a, b, c, d] = curve;
  const [first, middle, last] = [minus(b, a), minus(c, b), minus(d, c)];
  const total = Math.abs(turn(first, middle)) + Math.abs(turn(middle, last));
  if (total < 1e-3) return [{ x: d.x, y: d.y }];
  const run = length(first) + length(middle) + length(last);
  // An arc's piece bulges by its length times an eighth of its turn.
  const flat = Math.sqrt((run * total) / 8 / FLATNESS);
  const fits = Math.max(1, Math.floor(run / (GRID_STEPS * grid)));
  const count = Math.min(fits, Math.max(2, Math.ceil(total / MOST_TURN), Math.ceil(flat)));
  return Array.from({ length: count }, (_, i) => (i + 1 === count ? { x: d.x, y: d.y } : onCurve(curve, (i + 1) / count)));
}

/** The points of each curve of `path`, in order: the first node, then what leads to each next one. */
function curvePoints(path: Path, grid: number): Point[][] {
  return Array.from({ length: curveCount(path) }, (_, i) => pieces(curveFrom(path, i), grid));
}

/** `path` as points joined by straight pieces; a closed one ends where it starts. */
export function outline(path: Path, grid = 0.01): Point[] {
  if (path.points) return path.points;
  const [first] = path.nodes;
  return first ? [{ x: first.x, y: first.y }, ...curvePoints(path, grid).flat()] : [];
}

// ---------------------------------------------------------------------------
// Distances

/** The nearest point to `p` of the piece from `a` to `b`: how far it is. */
function toPiece(p: Point, a: Point, b: Point): number {
  const ab = minus(b, a);
  const along = ab.x * ab.x + ab.y * ab.y;
  const t = along === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / along));
  return Math.hypot(p.x - a.x - t * ab.x, p.y - a.y - t * ab.y);
}

/** How far `p` is from the line through `points`, and the piece it is nearest to. */
function toLine(p: Point, points: Point[]): { distance: number; piece: number } {
  let best = { distance: points.length === 1 ? between(p, points[0]!) : Infinity, piece: 0 };
  for (let i = 0; i + 1 < points.length; i++) {
    const distance = toPiece(p, points[i]!, points[i + 1]!);
    if (distance < best.distance) best = { distance, piece: i };
  }
  return best;
}

/** Whether `p` lies inside the closed line through `points` (even-odd). */
function inside(p: Point, points: Point[]): boolean {
  let odd = false;
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length]!;
    if (a.y > p.y !== b.y > p.y && p.x < a.x + ((p.y - a.y) / (b.y - a.y)) * (b.x - a.x)) odd = !odd;
  });
  return odd;
}

/** The path of `paths` under page point `p`: the last drawn whose line is within `reach`, else the last filled one around it; null for none. */
export function pathAt(paths: Path[], p: Point, reach: number): number | null {
  const lines = paths.map((path) => outline(path));
  const last = (test: (points: Point[], path: Path) => boolean) => lines.flatMap((points, i) => (test(points, paths[i]!) ? [i] : [])).at(-1);
  return last((points) => toLine(p, points).distance <= reach) ?? last((points, path) => path.ink !== 'line' && inside(p, points)) ?? null;
}

/** The node of `path` within `reach` of `p`, the nearest; null for none. */
export function nodeNear(path: Path, p: Point, reach: number): number | null {
  const distances = path.nodes.map((node) => between(node, p));
  const nearest = Math.min(...distances);
  return nearest <= reach ? distances.indexOf(nearest) : null;
}

/** `path` with a round node on its line where that is nearest to `p`, and its index. */
export function withNode(path: Path, p: Point): { path: Path; node: number } {
  const start = { x: path.nodes[0]!.x, y: path.nodes[0]!.y };
  let from: Point = start;
  let best = { distance: Infinity, after: 0, at: p };
  for (let i = 0; i < curveCount(path); i++) {
    const points = [from, ...pieces(curveFrom(path, i), 1)];
    from = points.at(-1)!;
    points.slice(1).forEach((b, k) => {
      const a = points[k]!;
      const distance = toPiece(p, a, b);
      if (distance >= best.distance) return;
      const ab = minus(b, a);
      const t = Math.min(1, Math.max(0, ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / (ab.x * ab.x + ab.y * ab.y || 1)));
      best = { distance, after: i, at: { x: a.x + t * ab.x, y: a.y + t * ab.y } };
    });
  }
  const nodes = [...path.nodes];
  nodes.splice(best.after + 1, 0, { ...best.at, corner: false });
  return { path: { ...path, nodes, points: undefined }, node: best.after + 1 };
}

/** `path` moved by `dx`, `dy`. */
export function moved(path: Path, dx: number, dy: number): Path {
  const by = <T extends Point>(p: T): T => ({ ...p, x: p.x + dx, y: p.y + dy });
  return { ...path, nodes: path.nodes.map(by), points: path.points?.map(by) };
}

/** `path` with node `i` at `p`. */
export function withNodeAt(path: Path, i: number, p: Point): Path {
  return { ...path, nodes: path.nodes.map((node, k) => (k === i ? { ...node, ...p } : node)), points: undefined };
}

// ---------------------------------------------------------------------------
// Shapes made with the pointer

/** The corners of a box, clockwise from `a` with `b` opposite. */
export function box(a: Point, b: Point, ink: Ink): Path {
  const corners = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
  return { ink, closed: true, nodes: corners.map((p) => ({ ...p, corner: true })) };
}

/** A grid of a drawing on a staff of the usual size, in page units. */
const USUAL_GRID = 6.25;

/** The ellipse in the box from `a` to `b`: its own points until it is changed, and as many nodes as keep it nearly one then. */
export function ellipse(a: Point, b: Point, ink: Ink): Path {
  const [cx, cy, rx, ry] = [(a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2];
  const around = (count: number) =>
    Array.from({ length: count }, (_, i) => {
      const angle = (2 * Math.PI * i) / count;
      return { x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) };
    });
  const long = Math.max(rx, ry) > 1.3 * Math.min(rx, ry);
  const nodes = around(long ? 12 : 8).map((p) => ({ ...p, corner: false }));
  const run = 2 * Math.PI * Math.max(rx, ry);
  const wanted = Math.max((2 * Math.PI) / MOST_TURN, Math.sqrt((run * 2 * Math.PI) / 8 / FLATNESS));
  const points = around(Math.max(8, Math.ceil(Math.min(run / (GRID_STEPS * USUAL_GRID), wanted))));
  return { ink, closed: true, nodes, points: [...points, points[0]!] };
}

/** `points` without repeats next to each other; of a closed line without its last point where that is the first again. */
function distinct(points: Point[], closed: boolean): Point[] {
  const kept = points.filter((p, i) => i === 0 || between(p, points[i - 1]!) > 1e-6);
  while (closed && kept.length > 1 && between(kept[0]!, kept.at(-1)!) <= 1e-6) kept.pop();
  return kept;
}

/**
 * The path nearest to `points` with few nodes: a node at each index of
 * `corners` and where else one is needed to stay within `tolerance`.
 */
function fitted(points: Point[], corners: number[], closed: boolean, ink: Ink, tolerance: number): Path {
  const n = points.length;
  const sharp = new Set(corners);
  const chosen = new Set(corners);
  if (!closed) [0, n - 1].forEach((i) => chosen.add(i));
  // A closed curve needs three nodes to be one.
  const wanted = closed ? Math.min(n, 3) : 2;
  for (let i = 0; chosen.size < wanted; i++) chosen.add(Math.round((i * n) / wanted) % n);
  const build = () => {
    const at = [...chosen].sort((a, b) => a - b);
    const ends = (i: number) => !closed && (i === 0 || i === n - 1);
    return { at, path: { ink, closed, nodes: at.map((i) => ({ ...points[i]!, corner: sharp.has(i) || ends(i) })) } satisfies Path };
  };
  for (;;) {
    const { at, path } = build();
    const added: number[] = [];
    for (let k = 0; k < curveCount(path); k++) {
      const [from, to] = [at[k]!, at[(k + 1) % at.length]! + (k + 1 === at.length ? n : 0)];
      const curve = [points[from]!, ...pieces(curveFrom(path, k), 1)];
      let worst = { distance: tolerance, index: -1 };
      for (let i = from + 1; i < to; i++) {
        const { distance } = toLine(points[i % n]!, curve);
        if (distance > worst.distance) worst = { distance, index: i % n };
      }
      if (worst.index >= 0) added.push(worst.index);
    }
    if (added.length === 0 || chosen.size + added.length > MOST_NODES) return path;
    added.forEach((i) => chosen.add(i));
  }
}

/** The path a pen drew through `drawn`: closed when it comes back within `reach` of its start, its shaking within `tolerance` taken out; null for too short a one. */
export function penned(drawn: Point[], ink: Ink, tolerance: number, reach: number): Path | null {
  const points = distinct(drawn, false);
  const total = points.reduce((sum, p, i) => sum + (i > 0 ? between(p, points[i - 1]!) : 0), 0);
  if (points.length < 3 || total < reach) return null;
  const closed = ink !== 'line' || (total > 3 * reach && between(points[0]!, points.at(-1)!) <= reach);
  const even = evenly(closed ? [...points, points[0]!] : points, tolerance);
  const line = smoothed(closed ? distinct(even, true) : even, closed);
  return fitted(line, penCorners(line, closed), closed, ink, tolerance);
}

/** The line through `points` at steps of about `step`. */
function evenly(points: Point[], step: number): Point[] {
  const out: Point[] = [points[0]!];
  let left = step;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1]!, points[i]!];
    const run = between(a, b);
    for (; left <= run; left += step) out.push({ x: a.x + ((b.x - a.x) * left) / run, y: a.y + ((b.y - a.y) * left) / run });
    left -= run;
  }
  if (between(out.at(-1)!, points.at(-1)!) > step / 4) out.push(points.at(-1)!);
  return out;
}

/** `points` each between its neighbours, twice, which takes the shaking out; the ends of an open line stay. */
function smoothed(points: Point[], closed: boolean): Point[] {
  const n = points.length;
  const once = (line: Point[]) =>
    line.map((p, i) => {
      if (!closed && (i === 0 || i === n - 1)) return p;
      const [a, b] = [line[(i + n - 1) % n]!, line[(i + 1) % n]!];
      return { x: (a.x + 2 * p.x + b.x) / 4, y: (a.y + 2 * p.y + b.y) / 4 };
    });
  return once(once(points));
}

/** How many steps before and after a point a pen's direction is taken over. */
const PEN_REACH = 5;
/** A pen's line turning by this much over them has a corner (70°). */
const PEN_CORNER = (70 * Math.PI) / 180;

/** Where a pen's line, at even steps, turns sharply. */
function penCorners(points: Point[], closed: boolean): number[] {
  const n = points.length;
  const turns = points.map((p, i) => {
    if (!closed && (i < PEN_REACH || i >= n - PEN_REACH)) return 0;
    if (n < 4 * PEN_REACH) return 0;
    return Math.abs(turn(minus(p, points[(i + n - PEN_REACH) % n]!), minus(points[(i + PEN_REACH) % n]!, p)));
  });
  // Of the points around a corner, the one that turns most.
  const most = (i: number) => {
    for (let k = -PEN_REACH; k <= PEN_REACH; k++) {
      const other = turns[(i + k + n) % n]!;
      if (other > turns[i]! || (other === turns[i]! && k < 0)) return false;
    }
    return true;
  };
  return points.flatMap((_, i) => (turns[i]! >= PEN_CORNER && most(i) ? [i] : []));
}

// ---------------------------------------------------------------------------
// The points of a .DRW file

/** The hole's place: right after the last filled area around it, or without one after the last filled area. */
function holder(paths: Path[], hole: Path): number {
  const fills = paths.flatMap((path, i) => (path.ink === 'fill' ? [i] : []));
  const p = hole.nodes[0];
  return fills.filter((i) => p && inside(p, outline(paths[i]!))).at(-1) ?? fills.at(-1) ?? -1;
}

/** `paths` as score-web takes a drawing: x, y and pen of each point, for a file whose grid has steps of `grid`. A hole follows the filled area it is in; one without any is filled itself. */
export function encode(paths: Path[], grid: number): number[] {
  const holes = new Map<number, Path[]>();
  for (const hole of paths.filter((path) => path.ink === 'hole')) holes.set(holder(paths, hole), [...(holes.get(holder(paths, hole)) ?? []), hole]);
  const points = (path: Path, ink: Ink) => {
    const line = distinct(outline(path, grid), false);
    return line.length < 2 ? [] : line.flatMap((p, i) => [p.x, p.y, i === 0 ? PENS[ink] : 0]);
  };
  const lost = (holes.get(-1) ?? []).flatMap((path) => points(path, 'fill'));
  return [...paths.flatMap((path, i) => (path.ink === 'hole' ? [] : [...points(path, path.ink), ...(holes.get(i) ?? []).flatMap((hole) => points(hole, 'hole'))])), ...lost];
}

/** The paths of a drawing from its points, as `encode` writes them; each has nodes wherever it needs them to stay within `tolerance`, and keeps its points. */
export function decodePaths(numbers: ArrayLike<number>, tolerance: number): Path[] {
  const runs: { ink: Ink; points: Point[] }[] = [];
  for (let i = 0; i + 2 < numbers.length; i += 3) {
    const [x, y, pen] = [numbers[i]!, numbers[i + 1]!, numbers[i + 2]!];
    const ink = (Object.keys(PENS) as Ink[]).find((name) => PENS[name] === pen);
    if (ink || runs.length === 0) runs.push({ ink: ink ?? 'line', points: [] });
    runs.at(-1)!.points.push({ x, y });
  }
  return runs.filter(({ points }) => points.length > 1).map(({ ink, points }) => {
    const back = between(points[0]!, points.at(-1)!) < 1e-6;
    const ring = distinct(points, true);
    const closed = ring.length > 2 && (ink !== 'line' || back);
    const line = closed ? ring : distinct(points, false);
    const n = line.length;
    const corners = line.flatMap((p, i) => {
      if (!closed && (i === 0 || i === n - 1)) return [];
      return Math.abs(turn(minus(p, line[(i + n - 1) % n]!), minus(line[(i + 1) % n]!, p))) >= CORNER ? [i] : [];
    });
    return { ...fitted(line, corners, closed, ink, tolerance), points };
  });
}

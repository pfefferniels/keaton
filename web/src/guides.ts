// Smart guides: while items or a handle are dragged, lines appear to what
// the dragged thing lines up with, and the drag snaps onto them, as in a
// drawing program. The targets read the music rather than the page alone:
//
// - the staff's lines and spaces (named: "middle line", "1 ledger line above");
// - like items on the same staff at the same level (a row of dynamics), and
//   the same level as like items on other staves, which in SCORE's terms is
//   the same distance from their staff;
// - the columns of the music: notes, rests and barlines on nearby staves,
//   note heads by their middle;
// - the middle of a bar, for rests, numbers and text centred in it;
// - for an end of a line, slur or beam, the level of its other end;
// - for an end of a slur, the places SCORE would put it: clear of a note's
//   head and stem, before the first note, at the last barline (fitting.ts);
// - for a text, the start, middle and end of its staff, and for its right
//   end barlines; its middle leaves out a syllable's comma or hyphen;
// - for a staff's place, the spacing of the staves next to it;
// - and, as anywhere, the edges and middles of like items.
//
// Edges align with edges, middles with middles, and an item's reference
// point (where SCORE places it: P3, P4) with others' reference points, the
// staff's lines and levels. A handle's point aligns with all of them.
import type { Box } from './display';
import type { SlurEnd } from './fitting';
import { paintPill } from './handles';
import { staffPlace } from './item-fields';
import { BOTTOM_LINE, levelY, type Staff } from './staves';
import { toDevice, type Point, type Transform } from './view';

/** What a target is of: an item's edge, middle or reference point, a staff's line, a level on another staff, a note head's column, the middle of a bar, a barline for a text to end at, a place for a slur's end or its height there, the other end, or even spacing of the staves. */
export type TargetKind = 'edge' | 'centre' | 'ref' | 'line' | 'level' | 'column' | 'bar' | 'barline' | 'place' | 'clear' | 'end' | 'spacing';
/** What of the dragged thing meets a target: an edge, a text's right end, its middle, its reference point, or a handle's point. */
export type ProbeKind = 'edge' | 'right' | 'centre' | 'ref' | 'point';

/** A place the dragged thing may line up with, across one axis. */
interface Target {
  /** Where it is on its axis. */
  value: number;
  kind: TargetKind;
  /** Where the target lies along the other axis; from > to when only the dragged thing gives the guide its length. */
  from: number;
  to: number;
  /** What it is called beside its guide. */
  label?: string;
  /** The item it comes from, outlined while the guide shows. */
  box?: Box;
  /** That item, by file index. */
  item?: number;
  /** The height that belongs to this place across: a target for y once this one is met. */
  height?: Target;
}

/** A place of the dragged thing that may meet targets, where it was when the drag began. */
export interface Probe {
  value: number;
  kind: ProbeKind;
}

/** The probes of one drag, by the axis they move on. */
export interface Probes {
  x: Probe[];
  y: Probe[];
}

/** The targets of one drag, by the axis they fix. */
export interface Field {
  x: Target[];
  y: Target[];
}

/** A line shown while something is lined up: at `value` across `axis`, running from `from` to `to` along the other. */
export interface Guide {
  axis: 'x' | 'y';
  value: number;
  from: number;
  to: number;
  label?: string;
  /** Whether it says something of the music rather than of the drawing; it is dashed then. */
  music: boolean;
  /** The items it comes from, outlined. */
  boxes: Box[];
  /** Only the dragged thing gives it its length (a staff line, a level on another staff). */
  short: boolean;
}

/** What the guides read from the score: score-web's anchors, the staves, and the box of every item. */
export interface ScoreFacts {
  anchors: Float32Array;
  staves: Staff[];
  boxes: (Box | null)[];
}

/** Numbers per item in `ScoreFacts.anchors`. */
const ANCHOR_WORDS = 7;

/** An item's code, its staff, its reference point and level there, its middle (of a note its head's) and, of a text, its right end (else NaN). */
interface Anchor {
  code: number;
  staff: number;
  x: number;
  y: number;
  level: number;
  centre: number;
  right: number;
}

/** The anchor of item `i`. */
function anchorOf(f: ScoreFacts, i: number): Anchor {
  const [code = 0, staff = 0, x = 0, y = 0, level = 0, centre = 0, right = NaN] = f.anchors.subarray(i * ANCHOR_WORDS, (i + 1) * ANCHOR_WORDS);
  return { code, staff, x, y, level, centre, right };
}

/** Page y of a staff's bottom line, as exactly as score-web gives it. */
const bottomOf = (s: Staff) => levelY(s, s.lowest);
/** Page y of its top line. */
const topOf = (s: Staff) => levelY(s, s.lowest + 2 * (s.lines - 1));

/** Kinds of item that line up with each other. */
function family(code: number): string {
  if (code === 1 || code === 2) return 'notes';
  if (code === 4 || code === 5 || code === 6) return 'lines';
  if (code === 3 || code === 14 || code === 17 || code === 18) return 'signs';
  if (code === 8) return 'staves';
  return 'marks';
}

/** What a drag lines up with. */
export interface Wants {
  /** Notes, rests and barlines on nearby staves (x), or the barlines alone. */
  columns: boolean | 'barlines';
  /** The middle of the bar (x). */
  bars: boolean;
  /** The own staff's lines and spaces (y). */
  lines: boolean;
  /** Like items at the same level, on this staff and others (y). */
  levels: boolean;
  /** Like items' edges and middles. */
  likes: boolean;
  /** Other ends of the dragged item, to level with (y). */
  ends: Point[];
  /** Spacing of the staff as the page spaces its staves; `y` is the dragged point's page y. */
  spacing: { y: number } | null;
  /** Other staves' ends (x). */
  staffEnds: boolean;
  /** The start, middle and end of its own staff, and barlines for its right end (x), as texts have them. */
  text: boolean;
  /** Places for the end of a slur (x, and y there). */
  places: SlurEnd[];
}

/** Lines up with nothing. */
const NOTHING: Wants = { columns: false, bars: false, lines: false, levels: false, likes: false, ends: [], spacing: null, staffEnds: false, text: false, places: [] };

/** What moving whole items of code `code` lines up with. */
export function wantsForMove(code: number): Wants {
  switch (family(code)) {
    case 'notes':
      return { ...NOTHING, columns: true, lines: true };
    case 'lines':
      return { ...NOTHING, columns: true, lines: true, levels: true, likes: true };
    case 'signs':
      return { ...NOTHING, columns: true, likes: true };
    case 'staves':
      return { ...NOTHING, staffEnds: true };
    default:
      return { ...NOTHING, columns: true, bars: true, lines: code === 9 || code === 7, levels: true, likes: true, text: code === TEXT };
  }
}

/** What dragging a handle lines up with; `others` are the item's other end handles, `places` those a slur's end belongs at. */
export function wantsForHandle(code: number, kind: string, label: string, others: Point[], y: number, places: SlurEnd[] = []): Wants {
  if (code === 8) return label === 'Place' ? { ...NOTHING, spacing: { y } } : label.endsWith('end') ? { ...NOTHING, staffEnds: true } : NOTHING;
  if (kind === 'end') return { ...NOTHING, places, columns: places.length > 0 ? 'barlines' : true, lines: true, levels: true, likes: true, ends: code === 7 ? [] : others };
  if (kind === 'scale') return { ...NOTHING, likes: true, columns: true };
  if (kind === 'adjust') return { ...NOTHING, lines: label !== 'Spacing' && label !== 'Opening', likes: label === 'Spacing' };
  return NOTHING;
}

/** P1 of texts. */
const TEXT = 16;

/** Staves within this many units above or below the dragged thing give it columns. */
const COLUMN_REACH = 2.5 * 3150;
/** Like items within this many units across give it levels and edges. */
const ROW_REACH = 9000;
/** Barlines closer than this are one (a double barline). */
const BARLINE_MERGE = 300;

/** Whether two boxes meet. */
const overlaps = (a: Box, b: Box) => a.x1 >= b.x0 && a.x0 <= b.x1 && a.y1 >= b.y0 && a.y0 <= b.y1;
/** `v` to two decimals. */
const fmt = (v: number) => String(Math.round(v * 100) / 100);
/** Of a target that gives its guide no length. */
const UNBOUNDED = { from: Infinity, to: -Infinity };

/** The dragged item (or the code and staff of one still to be made), what moves with it and its extent when the drag began. */
export interface Dragged {
  item: number | { code: number; staff: number };
  moving: Set<number>;
  span: Box;
}

/** The targets of a drag of `dragged` that `wants` asks for, among the items in `view`. */
export function buildField(f: ScoreFacts, dragged: Dragged, wants: Wants, view: Box): Field {
  const own = typeof dragged.item === 'number' ? anchorOf(f, dragged.item) : dragged.item;
  const staff = f.staves.find((s) => s.number === own.staff) ?? null;
  const items = f.boxes.flatMap((box, i) => (box && !dragged.moving.has(i) && overlaps(box, view) ? [itemTargets(i, anchorOf(f, i), box, own, staff, dragged.span, wants)] : []));
  return {
    x: [
      ...items.flatMap((item) => item.x),
      ...(wants.bars && staff ? barCentres(f, staff, view) : []),
      ...(wants.staffEnds ? staffEnds(f.staves, own.staff) : []),
      ...(wants.text && staff ? ownStaff(staff) : []),
      ...wants.places.map((place) => placeTarget(f, place, staff)),
    ],
    y: [
      ...items.flatMap((item) => item.y),
      ...(wants.lines && staff ? staffLines(staff) : []),
      ...wants.ends.map((p): Target => ({ value: p.y, kind: 'end', from: p.x, to: p.x, label: 'level with the other end' })),
      ...(wants.spacing && staff ? evenSpacing(f.staves, staff, wants.spacing.y - bottomOf(staff)) : []),
    ],
  };
}

/** The targets item `item` at anchor `a`, drawn in `box`, gives a drag of the item `own` on staff `staff`, whose extent is `span`. */
function itemTargets(item: number, a: Anchor, box: Box, own: Pick<Anchor, 'code' | 'staff'>, staff: Staff | null, span: Box, wants: Wants): Field {
  if (a.code === 8) return { x: [], y: [] };
  const like = family(a.code) === family(own.code);
  const inColumn = box.y1 >= span.y0 - COLUMN_REACH && box.y0 <= span.y1 + COLUMN_REACH;
  const inRow = box.x1 >= span.x0 - ROW_REACH && box.x0 <= span.x1 + ROW_REACH;
  const across = (value: number, kind: TargetKind): Target => ({ value, kind, from: box.y0, to: box.y1, box, item });
  const along = (value: number, kind: TargetKind, label?: string): Target => ({ value, kind, from: box.x0, to: box.x1, label, box, item });
  const column = inColumn && (a.code === 14 ? wants.columns !== false : wants.columns === true && (a.code === 1 || a.code === 2));
  const centre = a.code === TEXT && !Number.isNaN(a.right) ? a.centre : (box.x0 + box.x1) / 2;
  const level = `level ${fmt(a.level)}`;
  return {
    x: [
      ...(column ? [across(a.x, 'ref')] : []),
      ...(column && a.code === 1 ? [across(a.centre, 'column')] : []),
      ...(wants.text && inColumn && a.code === 14 ? [{ ...across(a.x, 'barline'), label: 'ends at the barline' }] : []),
      ...(wants.likes && like && inColumn ? [across(box.x0, 'edge'), across(box.x1, 'edge'), across(centre, 'centre'), across(a.x, 'ref')] : []),
    ],
    y: [
      ...(wants.likes && like && inRow ? [along(box.y0, 'edge'), along(box.y1, 'edge'), along((box.y0 + box.y1) / 2, 'centre')] : []),
      ...(wants.levels && like && staff
        ? [a.staff === own.staff ? along(a.y, 'ref', level) : { value: levelY(staff, a.level), kind: 'level' as const, ...UNBOUNDED, label: `${level}, as on staff ${a.staff}`, box }]
        : []),
    ],
  };
}

/** The left and right ends of the staves other than number `own`. */
function staffEnds(staves: Staff[], own: number): Target[] {
  return staves
    .filter((s) => s.number !== own)
    .flatMap((s): Target[] => {
      const [from, to] = [bottomOf(s), topOf(s)];
      return [
        { value: s.left, kind: 'edge', from, to, label: `start of staff ${s.number}` },
        { value: s.right, kind: 'edge', from, to, label: `end of staff ${s.number}` },
      ];
    });
}

/** The start, middle and end of a text's own staff. */
function ownStaff(staff: Staff): Target[] {
  const [from, to] = [bottomOf(staff), topOf(staff)];
  return [
    { value: staff.left, kind: 'ref', from, to, label: 'start of the staff' },
    { value: (staff.left + staff.right) / 2, kind: 'bar', from, to, label: 'middle of the staff' },
    { value: staff.right, kind: 'edge', from, to, label: 'end of the staff' },
  ];
}

/** The target `place` gives the end of a slur on `staff`: across, and there its height. */
function placeTarget(f: ScoreFacts, place: SlurEnd, staff: Staff | null): Target {
  const { x, y, item, side } = place;
  const box = item === null ? null : (f.boxes[item] ?? null);
  const [bottom, top] = box ? [box.y0, box.y1] : staff ? [bottomOf(staff), topOf(staff)] : [Infinity, -Infinity];
  return {
    value: x,
    kind: 'place',
    from: Math.min(bottom, y ?? bottom),
    to: Math.max(top, y ?? top),
    ...(item === null ? { label: side === 'start' ? 'start of the line' : 'end of the line' } : { item }),
    ...(box ? { box } : {}),
    ...(y === null ? {} : { height: { value: y, kind: 'clear' as const, ...UNBOUNDED, label: 'clear of the note' } }),
  };
}

/** The guides that say an end of a slur goes to `place`, `level` with its height, on a page of `f`. */
export function placeGuides(f: ScoreFacts, place: SlurEnd, level: boolean, staff: Staff | null): Guide[] {
  const across = placeTarget(f, place, staff);
  const probe: Probe = { value: across.value, kind: 'point' };
  const { x } = place;
  const span: [number, number] = level && place.y !== null ? [place.y, place.y] : [across.from, across.to];
  return [...guidesOf('x', [{ probe, target: across }], span), ...(level && across.height ? guidesOf('y', [{ probe, target: across.height }], [x, x]) : [])];
}

/** Where a new text goes that is begun at a point near something it lines up with. */
export interface TextSnap {
  at: Point;
  /** Whether it is centred there rather than started. */
  centred: boolean;
  /** The note it is centred on, by file index. */
  note: number | null;
  /** Whether its height is that of something. */
  level: boolean;
  guides: Guide[];
}

/** Where a text begun at `at` on staff `staff` goes: started or centred at what is within `tolerance` there, at the height of its likes. */
export function snapText(f: ScoreFacts, staff: number, at: Point, tolerance: number, view: Box): TextSnap {
  const span = { x0: at.x, x1: at.x, y0: at.y, y1: at.y };
  const field = buildField(f, { item: { code: TEXT, staff }, moving: new Set(), span }, wantsForMove(TEXT), view);
  const probe = (value: number, kind: ProbeKind): Probe => ({ value, kind });
  const x = snapAxis(field.x, [probe(at.x, 'ref'), probe(at.x, 'centre')], 0, tolerance);
  const y = snapAxis(field.y, [probe(at.y, 'ref')], 0, tolerance);
  const [first] = [...x.hits].sort((a, b) => PRIORITY[a.target.kind] - PRIORITY[b.target.kind]);
  const centred = first?.probe.kind === 'centre';
  const to = { x: at.x + x.offset, y: at.y + y.offset };
  const name = centred && first?.target.kind === 'column' ? 'centred on the note' : undefined;
  const hits = x.hits.filter((hit) => hit.probe.kind === first?.probe.kind).map((hit) => (name && hit.target.kind === 'column' ? { ...hit, target: { ...hit.target, label: name } } : hit));
  return {
    at: to,
    centred,
    note: name ? (first?.target.item ?? null) : null,
    level: y.hits.length > 0,
    guides: [...guidesOf('x', hits, [to.y, to.y]), ...guidesOf('y', y.hits, [to.x, to.x])],
  };
}

/** Barlines this many units beside the view still bound the bars in it. */
const BAR_REACH = 20000;

/** The middles between the barlines that cross the staff's middle line. */
function barCentres(f: ScoreFacts, staff: Staff, view: Box): Target[] {
  const middle = (bottomOf(staff) + topOf(staff)) / 2;
  const xs = f.boxes
    .map((b, i) => ({ b, a: anchorOf(f, i) }))
    .filter(({ b, a }) => b && a.code === 14 && b.y0 <= middle && b.y1 >= middle && b.x1 >= view.x0 - BAR_REACH && b.x0 <= view.x1 + BAR_REACH)
    .map(({ a }) => a.x)
    .sort((p, q) => p - q)
    .filter((v, i, all) => i === 0 || v - all[i - 1]! > BARLINE_MERGE);
  const label = 'middle of the bar';
  return xs.slice(1).map((right, i) => ({ value: (xs[i]! + right) / 2, kind: 'bar', from: bottomOf(staff), to: topOf(staff), label }));
}

/** The lines and spaces of a staff and three ledger lines past it either way. */
function staffLines(staff: Staff): Target[] {
  const highest = 2 * (staff.lines - 1);
  return Array.from({ length: highest + 13 }, (_, i) => {
    const k = i - 6;
    const name = staff.lines === 5 ? staffPlace(BOTTOM_LINE + k) : k >= 0 && k <= highest ? (k % 2 === 0 ? 'staff line' : 'staff space') : 'beyond the staff';
    return { value: levelY(staff, staff.lowest + k), kind: 'line' as const, ...UNBOUNDED, label: name };
  });
}

/**
 * Where a staff's bottom line goes for its spacing to match the page's:
 * halfway between its neighbours, or as far from the staff below or above
 * as any two other neighbouring staves are apart (the staves of a grand
 * staff, the systems). `lift` is the dragged point's height above the
 * bottom line.
 */
function evenSpacing(staves: Staff[], own: Staff, lift: number): Target[] {
  const sorted = [...staves].sort((a, b) => bottomOf(b) - bottomOf(a));
  const at = sorted.indexOf(own);
  const [above, below] = [sorted[at - 1], sorted[at + 1]];
  const height = topOf(own) - bottomOf(own);
  const others = sorted.filter((s) => s !== own);
  const gaps: { gap: number; upper: Staff; lower: Staff }[] = [];
  others.slice(1).forEach((lower, i) => {
    const upper = others[i]!;
    const gap = bottomOf(upper) - topOf(lower);
    if (upper === above && lower === below) return;
    // Gaps within a scale step of each other are one spacing set by hand; the highest pair names it.
    if (gap > 0 && !gaps.some((g) => Math.abs(g.gap - gap) < own.step)) gaps.push({ gap, upper, lower });
  });
  const targets: Target[] = [];
  const put = (bottom: number, label: string) => targets.push({ value: bottom + lift, kind: 'spacing', ...UNBOUNDED, label });
  if (above && below) put((bottomOf(above) + topOf(below) - height) / 2, `halfway between staves ${above.number} and ${below.number}`);
  gaps.forEach(({ gap, upper, lower }) => {
    const as = `as between staves ${upper.number} and ${lower.number}`;
    if (below) put(topOf(below) + gap, as);
    if (above) put(bottomOf(above) - gap - height, as);
  });
  return targets;
}

/** Which targets a probe may snap to. */
const ACCEPTS: Record<TargetKind, ProbeKind[]> = {
  edge: ['edge', 'right', 'point'],
  centre: ['centre', 'point'],
  ref: ['ref', 'point'],
  line: ['ref', 'point'],
  level: ['ref', 'point'],
  column: ['centre', 'point'],
  bar: ['centre', 'point'],
  barline: ['right'],
  place: ['point'],
  clear: ['point'],
  end: ['point'],
  spacing: ['point'],
};

/** Musical targets win over plain geometry when about as near. */
const PRIORITY: Record<TargetKind, number> = { place: 0, clear: 0, end: 0, spacing: 0, line: 1, level: 1, bar: 1, barline: 2, column: 2, ref: 2, centre: 3, edge: 4 };
/** The targets of the music itself. */
const MUSIC = new Set<TargetKind>(['line', 'level', 'column', 'bar', 'barline', 'place', 'clear', 'end', 'spacing']);

/** The height that belongs to a place across pulls from this many times as far as others: the lines and spaces of the staff are never far. */
const HEIGHT_REACH = 1.5;


/** A probe on a target. */
interface Hit {
  probe: Probe;
  target: Target;
}

/** `offset` pulled so that a probe meets the target that is best by nearness and priority, within `tolerance`, with every hit there; as it was without one. */
function snapAxis(targets: Target[], probes: Probe[], offset: number, tolerance: number): { offset: number; hits: Hit[] } {
  let best: { d: number; score: number } | null = null;
  for (const probe of probes) {
    const at = probe.value + offset;
    for (const target of targets) {
      const d = target.value - at;
      if (Math.abs(d) > tolerance || !ACCEPTS[target.kind].includes(probe.kind)) continue;
      const score = Math.abs(d) + PRIORITY[target.kind] * tolerance * 0.15;
      if (!best || score < best.score) best = { d, score };
    }
  }
  if (!best) return { offset, hits: [] };
  const snapped = offset + best.d;
  const eps = Math.max(0.5, tolerance * 0.04);
  const hits: Hit[] = [];
  for (const probe of probes) {
    for (const target of targets) {
      if (ACCEPTS[target.kind].includes(probe.kind) && Math.abs(target.value - (probe.value + snapped)) <= eps) hits.push({ probe, target });
    }
  }
  return { offset: snapped, hits };
}

/** Guides closer than this (units) are drawn as one. */
const SAME_GUIDE = 2;

/** The guides through what the hits line up with, merged where they coincide. */
function guidesOf(axis: 'x' | 'y', hits: Hit[], span: [number, number]): Guide[] {
  const merged: (Guide & { rank: number })[] = [];
  for (const { target } of hits) {
    let guide = merged.find((g) => Math.abs(g.value - target.value) <= SAME_GUIDE);
    if (!guide) {
      guide = { axis, value: target.value, from: span[0], to: span[1], music: false, boxes: [], short: true, rank: 99 };
      merged.push(guide);
    }
    if (target.from <= target.to) {
      guide.from = Math.min(guide.from, target.from);
      guide.to = Math.max(guide.to, target.to);
      guide.short = false;
    }
    if (target.box && !guide.boxes.includes(target.box)) guide.boxes.push(target.box);
    guide.music ||= MUSIC.has(target.kind);
    if (target.label && PRIORITY[target.kind] < guide.rank) {
      guide.label = target.label;
      guide.rank = PRIORITY[target.kind];
    }
  }
  return merged.map(({ rank: _rank, ...guide }) => guide);
}

/**
 * Snaps the travel of a drag: each probe moved by `travel` that comes
 * within `tolerance` of a target it accepts pulls the travel onto it, along
 * the axes that are free. `span` is the dragged thing's extent before the
 * travel, for the guides' length.
 */
export function snap(field: Field, probes: Probes, travel: Point, tolerance: number, axes: { x: boolean; y: boolean }, span: Box): { travel: Point; guides: Guide[] } {
  const sx = axes.x ? snapAxis(field.x, probes.x, travel.x, tolerance) : { offset: travel.x, hits: [] };
  const heights = sx.hits.flatMap(({ target }) => target.height ?? []);
  const there = axes.y ? snapAxis(heights, probes.y, travel.y, HEIGHT_REACH * tolerance) : null;
  const sy = there?.hits.length ? there : axes.y ? snapAxis(field.y, probes.y, travel.y, tolerance) : { offset: travel.y, hits: [] };
  const moved = { x0: span.x0 + sx.offset, x1: span.x1 + sx.offset, y0: span.y0 + sy.offset, y1: span.y1 + sy.offset };
  return {
    travel: { x: sx.offset, y: sy.offset },
    guides: [...guidesOf('x', sx.hits, [moved.y0, moved.y1]), ...guidesOf('y', sy.hits, [moved.x0, moved.x1])],
  };
}

/** The probes of items being moved: the edges and middle of their box, the primary item's reference point and centre; of a text moved `alone` its right end as printed. */
export function moveProbes(f: ScoreFacts, item: number, span: Box, alone = true): Probes {
  const a = anchorOf(f, item);
  const text = alone && a.code === TEXT && !Number.isNaN(a.right);
  const centreX = a.code === 1 || text ? a.centre : (span.x0 + span.x1) / 2;
  return {
    x: [
      { value: span.x0, kind: 'edge' },
      { value: text ? a.right : span.x1, kind: text ? 'right' : 'edge' },
      { value: centreX, kind: 'centre' },
      { value: a.x, kind: 'ref' },
    ],
    y: [
      { value: span.y0, kind: 'edge' },
      { value: span.y1, kind: 'edge' },
      { value: (span.y0 + span.y1) / 2, kind: 'centre' },
      { value: a.y, kind: 'ref' },
    ],
  };
}

/** The code (P1) of item `item`. */
export function codeOf(f: ScoreFacts, item: number): number {
  return anchorOf(f, item).code;
}

const GUIDE = '#db2777';

/** How far a guide runs past what it joins, and past the dragged thing alone, in CSS pixels. */
const OVERSHOOT_PX = 12;
const SHORT_OVERSHOOT_PX = 56;

/** Paints the guides, the outlines of the items they come from and their labels. */
export function paintGuides(ctx: CanvasRenderingContext2D, t: Transform, guides: Guide[], dpr: number) {
  ctx.lineWidth = Math.max(1, dpr);
  ctx.strokeStyle = GUIDE;
  for (const g of guides) {
    ctx.setLineDash([3 * dpr, 3 * dpr]);
    g.boxes.forEach((b) => {
      const a = toDevice(t, b.x0, b.y1);
      const c = toDevice(t, b.x1, b.y0);
      ctx.strokeRect(Math.round(a.x - 2 * dpr) + 0.5, Math.round(a.y - 2 * dpr) + 0.5, Math.round(c.x - a.x + 4 * dpr), Math.round(c.y - a.y + 4 * dpr));
    });
    ctx.setLineDash(g.music ? [6 * dpr, 3 * dpr] : []);
    const pad = (g.short ? SHORT_OVERSHOOT_PX : OVERSHOOT_PX) * dpr;
    const [p, q] = g.axis === 'x' ? [toDevice(t, g.value, g.to), toDevice(t, g.value, g.from)] : [toDevice(t, g.from, g.value), toDevice(t, g.to, g.value)];
    const snapPx = (v: number) => Math.round(v - 0.5) + 0.5;
    ctx.beginPath();
    if (g.axis === 'x') {
      ctx.moveTo(snapPx(p.x), p.y - pad);
      ctx.lineTo(snapPx(q.x), q.y + pad);
    } else {
      ctx.moveTo(p.x - pad, snapPx(p.y));
      ctx.lineTo(q.x + pad, snapPx(q.y));
    }
    ctx.stroke();
  }
  ctx.setLineDash([]);
  // Labels sit at the start of a level guide (left of it) and the foot of an upright one,
  // away from the readout by the cursor.
  let stack = 0;
  for (const g of guides) {
    if (!g.label) continue;
    const pad = (g.short ? SHORT_OVERSHOOT_PX : OVERSHOOT_PX) * dpr;
    if (g.axis === 'x') {
      const foot = toDevice(t, g.value, g.from);
      paintPill(ctx, g.label, { x: foot.x + 4 * dpr, y: foot.y + pad + 12 * dpr + stack }, dpr, GUIDE);
    } else {
      const start = toDevice(t, g.from, g.value);
      paintPill(ctx, g.label, { x: start.x - pad - 4 * dpr, y: start.y - stack }, dpr, GUIDE, 'end');
    }
    stack += 22 * dpr;
  }
}

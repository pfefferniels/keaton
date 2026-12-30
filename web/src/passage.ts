// A passage of the page, staves by positions, as SCORE's group commands take
// it, and what is done to one: transposing it, copying it to other staves,
// picking the items of some kinds in it.
import { matching, type Summary } from './items';

/** Staves `bottom` to `top` from P3 `left` to `right`. */
export interface Region {
  bottom: number;
  top: number;
  left: number;
  right: number;
}

/** P3 of the right margin. */
const FULL_WIDTH = 200;
/** P1 of staves. */
const STAFF = 8;

/** The region as a group command takes it typed. */
export function regionLine({ bottom, top, left, right }: Region): string {
  return [bottom, left, right, top].join(' ');
}

/** The whole width of the staves from `one` to `other`, in either order. */
export function acrossStaves(one: number, other: number): Region {
  return { bottom: Math.min(one, other), top: Math.max(one, other), left: 0, right: FULL_WIDTH };
}

/** What the reference points of `items` span; null for none. */
export function regionOf(items: Summary[]): Region | null {
  if (items.length === 0) return null;
  const [staves, places] = [items.map((i) => i.staff), items.map((i) => i.p3)];
  return { bottom: Math.min(...staves), top: Math.max(...staves), left: Math.min(...places), right: Math.max(...places) };
}

/** The items of `items` that lie in `region`. */
export function within(items: Summary[], { bottom, top, left, right }: Region): Summary[] {
  return matching(items, { from: left, to: right }).filter((item) => item.staff >= bottom && item.staff <= top);
}

/** The numbers of the staves with any item on them, from the lowest. */
export function stavesOf(items: Summary[]): number[] {
  return [...new Set(items.map((item) => item.staff))].filter((staff) => staff > 0).sort((a, b) => a - b);
}

/**
 * The answer that names every staff to the group command's question
 * `question`: an area for the one that asks for staff and positions, the
 * lowest staff and how many for the one that asks for a system. Null for
 * other questions and on a page without staves.
 */
export function wholePageAnswer(question: string, staves: number[]): string | null {
  const [low, high] = [staves[0], staves.at(-1)];
  if (low === undefined || high === undefined) return null;
  if (question.startsWith('Enter staff, left position')) return regionLine(acrossStaves(low, high));
  if (question.startsWith('Enter Lowest Staff')) return `${low} ${high - low + 1}`;
  return null;
}

// ---------------------------------------------------------------------------
// Transposing

/** The names of the intervals to an octave, by half steps. */
const SIMPLE = [
  'None',
  'Minor second',
  'Major second',
  'Minor third',
  'Major third',
  'Perfect fourth',
  'Tritone',
  'Perfect fifth',
  'Minor sixth',
  'Major sixth',
  'Minor seventh',
  'Major seventh',
  'Octave',
];
/** SCORE transposes by this many half steps at most. */
const MOST_HALF_STEPS = 30;

/** The name of the interval of `half` half steps. */
export function intervalName(half: number): string {
  const octaves = Math.floor(half / 12);
  if (octaves === 0 || half === 12) return SIMPLE[half]!;
  const whole = octaves === 1 ? 'Octave' : `${octaves} octaves`;
  return half % 12 === 0 ? whole : `${whole} + ${SIMPLE[half % 12]!.toLowerCase()}`;
}

/** Every interval SCORE transposes by. */
export const INTERVALS = Array.from({ length: MOST_HALF_STEPS + 1 }, (_, half) => ({ half, label: intervalName(half) }));

/** The clefs a transposition can change to, by their P5. */
export const CLEFS = ['Treble', 'Bass', 'Alto', 'Tenor'];

/** How a passage is transposed. */
export interface Transposition {
  /** Half steps, below 0 for down. */
  half: number;
  /** The P5 of the clef for all of it; null keeps the clefs. */
  clef: number | null;
  /** Key signatures for staves that have none. */
  keys: boolean;
  /** Stems turned to where they normally point. */
  stems: boolean;
  /** Cue notes too. */
  cue: boolean;
}

/** The lines that make SCORE's TR do `how` to `region`; none when it would change nothing. */
export function transposeLines(region: Region, how: Transposition): string[] {
  if (how.half === 0 && how.clef === null && !how.stems) return [];
  const flag = (on: boolean) => (on ? 1 : 0);
  return ['TR', regionLine(region), `half=${how.half} clef=${how.clef ?? -1} key=${flag(how.keys)} stems=${flag(how.stems)} cue=${flag(how.cue)}`];
}

// ---------------------------------------------------------------------------
// Copying to other staves

/** One copy: items (file indices) whose lowest staff goes to `staff`, their left edge to `p3`. */
export interface Copy {
  items: number[];
  staff: number;
  p3: number;
}

/** The copies of `source` with its lowest staff on each of `targets`. A staff itself is copied only where the page, whose items are `all`, has none. */
export function copiesTo(source: Summary[], targets: number[], all: Summary[]): Copy[] {
  const from = regionOf(source);
  if (!from) return [];
  const lines = new Set(matching(all, { codes: [STAFF] }).map((staff) => staff.staff));
  return targets.flatMap((target) => {
    const up = target - from.bottom;
    const copied = source.filter((item) => item.code !== STAFF || !lines.has(item.staff + up));
    const region = regionOf(copied);
    return region && up !== 0 ? [{ items: copied.map((item) => item.index), staff: region.bottom + up, p3: region.left }] : [];
  });
}

// ---------------------------------------------------------------------------
// Kinds of items

/** Items of one kind. */
export interface Kind {
  code: number;
  items: number[];
}

/** The kinds of `items` by their code. */
export function kindsOf(items: Summary[]): Kind[] {
  const kinds = new Map<number, number[]>();
  for (const { code, index } of items) kinds.set(code, [...(kinds.get(code) ?? []), index]);
  return [...kinds].map(([code, of]) => ({ code, items: of })).sort((a, b) => a.code - b.code);
}

// Where slurs belong, as score-web finds it (its fitting.rs): the places for
// their ends, clear of the notes and at the ends of a line. A new slur goes
// to them from anywhere near a note (insertion.ts); an end that is dragged
// snaps onto them as onto any other guide (guides.ts).
import type { Point } from './view';

/** A place for an end of a slur. */
export interface SlurEnd {
  side: 'start' | 'end';
  /** The note or rest there, by file index; null for the start or end of the line. */
  item: number | null;
  /** P3 of a start, P6 of an end. */
  p3: number;
  /** P4 or P5; null where it may have any level. */
  level: number | null;
  /** Where the slur is then drawn from or to; the height is null with the level. */
  x: number;
  y: number | null;
  /** The middle of the note's head: of a chord the head farthest from the slur. */
  head: Point | null;
}

/** Numbers per place in score-web's encoding. */
const WORDS = 8;

/** The places in `words`, as `Score.slurEnds` gives them. */
export function readSlurEnds(words: Float32Array): SlurEnd[] {
  return Array.from({ length: Math.floor(words.length / WORDS) }, (_, i) => {
    const [side = 0, item = -1, p3 = 0, level = NaN, x = 0, y = NaN, headX = NaN, headY = NaN] = words.subarray(i * WORDS, (i + 1) * WORDS);
    const some = (v: number) => (Number.isNaN(v) ? null : v);
    return { side: side === 0 ? 'start' : 'end', item: item < 0 ? null : item, p3, level: some(level), x, y: some(y), head: Number.isNaN(headX) ? null : { x: headX, y: headY } };
  });
}

/** How far `v` is outside the stretch between `a` and `b`. */
const outside = (v: number, a: number, b: number) => Math.max(0, Math.min(a, b) - v, v - Math.max(a, b));

/** What a press means for an end of a slur: the place it goes to, and whether at that place's level too. */
export interface Landing {
  end: SlurEnd;
  /** The level of `end`; null when the press is too far from the note for it, or the place has none. */
  level: number | null;
}

/**
 * The place among `ends` that a press at `at` means: the one whose note or
 * end is nearest across, within `reach` page units, and for ties in a chord
 * the note nearest in height. A press anywhere from the note's head to
 * where the slur clears it, or `reach` beyond, takes the level too. Null
 * when nothing is near.
 */
export function landing(ends: SlurEnd[], at: Point, reach: number): Landing | null {
  const measured = ends.map((end) => ({
    end,
    across: outside(at.x, end.x, end.head?.x ?? end.x),
    up: end.y === null ? 0 : outside(at.y, end.y, end.head?.y ?? end.y),
  }));
  const [best] = measured.filter((m) => m.across <= reach).sort((a, b) => a.across - b.across || a.up - b.up);
  return best ? { end: best.end, level: best.up <= reach ? best.end.level : null } : null;
}

/** P3 of a slur's usual length. */
const USUAL_LENGTH = 20;

/**
 * Where a slur that was clicked at `start` ends: a tie at the next note if
 * that is the same one, a slur at the note nearest to its usual length, as
 * CV has it. Null when there is none.
 */
export function usualEnd(ends: SlurEnd[], start: SlurEnd, tie: boolean): SlurEnd | null {
  const later = ends.filter((e) => e.side === 'end' && e.level !== null && e.p3 > start.p3);
  if (tie) {
    const next = Math.min(...later.map((e) => e.p3));
    return later.find((e) => e.p3 === next && e.level === start.level) ?? null;
  }
  const off = (e: SlurEnd) => Math.abs(e.p3 - start.p3 - USUAL_LENGTH);
  return later.reduce<SlurEnd | null>((best, e) => (best && off(best) <= off(e) ? best : e), null);
}

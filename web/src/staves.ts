// The staves of a page as score-web gives them (Score.staffGeometry), and
// the levels on them: P4's scale steps, whose 3 is the bottom line of five, 7
// the middle one and 11 the top one. The lines of a staff lie two apart.
import { union, type Box } from './display';

/** A staff's place on the page, in page units. */
export interface Staff {
  number: number;
  left: number;
  right: number;
  /** Page y of level 0. */
  y0: number;
  /** One scale step. */
  step: number;
  /** The level of the lowest line, which rounding may leave a little off a whole number. */
  lowest: number;
  /** How many lines it has. */
  lines: number;
}

/** A normal staff's scale step. */
export const NORMAL_STEP = 175;
/** The levels of the bottom, middle and top line of a staff of five. */
export const BOTTOM_LINE = 3;
export const MIDDLE_LINE = 7;
export const TOP_LINE = 11;

/** Numbers per staff in score-web's encoding. */
const WORDS = 7;

/** The staves of `numbers`, seven to a staff: number, left, right, y of level 0, scale step, lowest line's level, lines. */
export function readStaves(numbers: Float32Array): Staff[] {
  return Array.from({ length: Math.floor(numbers.length / WORDS) }, (_, i) => {
    const [number = 0, left = 0, right = 0, y0 = 0, step = NORMAL_STEP, lowest = BOTTOM_LINE, lines = 5] = numbers.subarray(i * WORDS, (i + 1) * WORDS);
    return { number, left, right, y0, step, lowest, lines };
  });
}

/** Page y of `level` on `staff`. */
export function levelY(staff: Staff, level: number): number {
  return staff.y0 + level * staff.step;
}

/** The whole level nearest page height `y` on `staff`, which need not be the staff nearest to it. */
export function levelAt(staff: Staff, y: number): number {
  return Math.round((y - staff.y0) / staff.step);
}

/** The levels of the bottom and top lines of `staff`. */
export function outerLevels(staff: Staff): [bottom: number, top: number] {
  const bottom = Math.round(staff.lowest);
  return [bottom, bottom + 2 * (staff.lines - 1)];
}

/** The levels of the ledger lines a note at `level` needs on `staff`, from the staff outward. */
export function ledgerLevels(staff: Staff, level: number): number[] {
  const [bottom, top] = outerLevels(staff);
  const count = Math.max(0, Math.floor(Math.max(bottom - level, level - top) / 2));
  return Array.from({ length: count }, (_, i) => (level < bottom ? bottom - 2 * (i + 1) : top + 2 * (i + 1)));
}

/**
 * The levels of the lines a staff's P7 asks for, as score-render reads it: 0
 * the five lines, n fewer than 100 that many from the bottom line, XYZ the
 * YZ lines from line X of five.
 */
export function linesOf(p7: number): number[] {
  const n = Math.trunc(p7);
  const [first, count] = n <= 0 ? [0, 5] : n < 100 ? [0, n] : [Math.max(Math.trunc(n / 100) - 1, 0), n % 100];
  return Array.from({ length: count }, (_, i) => BOTTOM_LINE + 2 * (first + i));
}

/**
 * The part of `paper` that shows the staves of `staves` numbered between
 * `ends` (in either order), with `margin` above and below their outer lines;
 * null when there are none.
 */
export function stavesBox(paper: Box, staves: Staff[], ends: [number, number], margin: number): Box | null {
  const [low, high] = [Math.min(...ends), Math.max(...ends)];
  const lines = staves
    .filter((staff) => staff.number >= low && staff.number <= high)
    .map((staff) => {
      const [bottom, top] = outerLevels(staff);
      return { ...paper, y0: levelY(staff, bottom), y1: levelY(staff, top) };
    })
    .reduce<Box | null>(union, null);
  return lines && { ...paper, y0: Math.max(paper.y0, lines.y0 - margin), y1: Math.min(paper.y1, lines.y1 + margin) };
}

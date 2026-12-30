// The items of a page by their code, staff and position, as score-web lists
// them (Score.itemSummaries), and what is looked up among them.

/** The parameters an edit may set: P2 to this. */
export const LAST_PARAMETER = 45;

/** One item: its file index, P1, P2 and P3. */
export interface Summary {
  index: number;
  code: number;
  staff: number;
  p3: number;
}

/** Numbers per item in score-web's encoding. */
const WORDS = 3;

/** The items of `numbers`, three to an item in file order: P1, P2, P3. */
export function readSummaries(numbers: Float32Array): Summary[] {
  return Array.from({ length: Math.floor(numbers.length / WORDS) }, (_, index) => {
    const [code = 0, staff = 0, p3 = 0] = numbers.subarray(WORDS * index, WORDS * (index + 1));
    return { index, code, staff, p3 };
  });
}

/** What items are asked for; what is left out allows any. */
export interface Filter {
  staff?: number;
  codes?: number[];
  /** The least and the greatest P3. */
  from?: number;
  to?: number;
}

/** The items of `items` that `filter` asks for, in their order. */
export function matching(items: Summary[], { staff, codes, from = -Infinity, to = Infinity }: Filter): Summary[] {
  return items.filter((item) => (codes?.includes(item.code) ?? true) && (staff === undefined || item.staff === staff) && item.p3 >= from && item.p3 <= to);
}

/** P1 of clefs. */
const CLEF = 3;
/** A position right of the clef at the start of a line, which stands at P3 2 or so. */
export const LINE_START = 6;
/** A clef this far right of a position is in force there still: what stands at the clef is meant to follow it. */
const CLEF_SLACK = 0.5;

/** The file index of the clef in force at position `p3` of `staff`: the last one up to there, of several at one place the last in the file; null for none. */
export function clefInForce(items: Summary[], staff: number, p3: number): number | null {
  const before = matching(items, { staff, codes: [CLEF], to: p3 + CLEF_SLACK });
  return before.reduce<Summary | null>((last, clef) => (last && clef.p3 < last.p3 ? last : clef), null)?.index ?? null;
}

const CLEFS = ['treble', 'bass', 'alto', 'tenor', 'percussion'];

/** The name of a clef by its P5 ("treble" for none, null). */
export function clefName(clef: { p5: number } | null): string {
  return CLEFS[Math.trunc(Math.abs(clef?.p5 ?? 0))] ?? `type ${clef?.p5}`;
}

/** The number of a parameter an edit may set, named "5" or "P5"; null for any other name. */
export function settable(name: string): number | null {
  const n = Number(name.replace(/^p/i, ''));
  return Number.isInteger(n) && n >= 2 && n <= LAST_PARAMETER ? n : null;
}

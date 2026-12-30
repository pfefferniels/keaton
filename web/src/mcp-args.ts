// What an assistant writes, read: the arguments of the MCP tools and of
// run_script's functions. Nothing of them is taken on trust: each reader
// returns a value of its type or throws an error that names the argument and
// says what it should be, which the assistant gets to read.
import { ACCIDENTAL_NAMES, pitchLevel, sameValue, VALUES } from './item-fields';
import { LAST_PARAMETER, settable } from './items';
import type { Args } from './mcp-rpc';
import { noteParams, restParams, type Facts } from './tools';

/** `value`, a string that is not empty. */
export function text(value: unknown, name: string): string {
  if (typeof value !== 'string' || value === '') throw new Error(`${name} must be a non-empty string`);
  return value;
}

/** `value`, a number or one written out. */
export function num(value: unknown, name: string): number {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(`${name} must be a number`);
  return n;
}

/** `value` as `num` reads it; `fallback` where nothing is given. */
export function numOr<T>(fallback: T, value: unknown, name: string): number | T {
  return value === undefined || value === null ? fallback : num(value, name);
}

/** How many: `value` as a whole number, no less than `least` and no more than `most`; `fallback` where nothing is given. */
export function count(fallback: number, value: unknown, name: string, least = 0, most = Infinity): number {
  const n = Math.trunc(numOr(fallback, value, name));
  if (n > most) throw new Error(`${name} must be ${most} at most`);
  return Math.max(least, n);
}

/** `value`, an array. */
export function list(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${name} must be an array`);
  return value;
}

/** `value`, an object. */
export function record(value: unknown, name: string): Args {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Args;
}

/** `value`, one of `options`; the first where nothing is given. */
export function oneOf<T extends string>(options: readonly [T, ...T[]], value: unknown, name: string): T {
  if (value === undefined || value === null) return options[0];
  const found = options.find((option) => option === value);
  if (found === undefined) throw new Error(`${name} must be one of ${options.join(', ')}`);
  return found;
}

/** `text` for comparing names by their letters, digits and accidentals alone. */
export const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9♭♯♮#]+/g, ' ')
    .trim();

/** The changes in `value`, parameter number → value ({"5": 20} or {"P5": 20}). */
export function parametersFrom(value: unknown, name: string): [n: number, value: number][] {
  return Object.entries(record(value, name)).map(([key, v]) => {
    const n = settable(key);
    if (n === null) throw new Error(`${name}: "${key}" cannot be set, only parameters 2 to ${LAST_PARAMETER}`);
    return [n, num(v, `${name}.${key}`)];
  });
}

/** Note values by name, in quarters. */
const DURATIONS = new Map(
  Object.entries({
    breve: 8,
    whole: 4,
    semibreve: 4,
    half: 2,
    minim: 2,
    quarter: 1,
    crotchet: 1,
    eighth: 0.5,
    '8th': 0.5,
    quaver: 0.5,
    sixteenth: 0.25,
    '16th': 0.25,
    semiquaver: 0.25,
    thirtysecond: 0.125,
    '32nd': 0.125,
    '64th': 0.0625,
    '128th': 0.03125,
  }),
);

/** The index in VALUES of a note value given by name or as the denominator of its fraction (4 a quarter); a quarter's where nothing is given. */
export function valueIndex(value: unknown): number {
  const named = DURATIONS.get(plain(String(value ?? 'quarter')).replace(/ note$/, ''));
  const quarters = named ?? 4 / Number(value);
  const index = VALUES.findIndex((v) => sameValue(v.quarters, quarters));
  if (index < 0) throw new Error(`duration ${JSON.stringify(value)}: give whole, half, quarter, eighth, 16th, 32nd, 64th or breve (or 1, 2, 4, 8, 16, 32, 64)`);
  return index;
}

/** P1 … of the note or rest on `staff` that `entry` describes as add_notes takes it ({position, pitch, duration, dots, accidental, stem, size}); `name` names it in errors. */
export function noteFrom(facts: Facts, staff: number, entry: unknown, name: string): number[] {
  const note = record(entry, name);
  const position = num(note.position, `${name}.position`);
  const value = valueIndex(note.duration);
  const dots = numOr(0, note.dots, `${name}.dots`);
  if (![0, 1, 2, 3].includes(dots)) throw new Error(`${name}.dots must be 0 to 3`);
  const pitch = text(note.pitch, `${name}.pitch`);
  const place = { staff, p3: position, p4: 0 };
  let params: number[] | null;
  if (/^(r|rest)$/i.test(pitch.trim())) params = restParams(facts, place, value, dots);
  else {
    const read = pitchLevel(pitch, facts.clefAt(staff, position));
    if (!read) throw new Error(`${name}.pitch "${pitch}": give a letter, an accidental if any and the octave, e.g. "C4", "F#5", "Bb3"`);
    const accidental = (note.accidental ?? null) === null ? read.accidental : ACCIDENTAL_NAMES.indexOf(oneOf(ACCIDENTAL_NAMES, note.accidental, `${name}.accidental`));
    const [stem, size] = [oneOf(['auto', 'up', 'down'], note.stem, `${name}.stem`), oneOf(['normal', 'cue', 'grace'], note.size, `${name}.size`)];
    params = noteParams(facts, { ...place, p4: read.level }, { value, dots, accidental, stem, size });
  }
  if (!params) throw new Error(`${name}: the note cannot be made`);
  return params;
}

/** P1 … of the item that `entry` describes as insert_items takes it ({word or params, staff, position, level, set}), and the creation word if it gives one; `name` names it in errors. */
export function itemFrom(creation: Facts['creation'], entry: unknown, name: string): { params: number[]; word: string | null } {
  const item = record(entry, name);
  const word = item.params === undefined ? text(item.word, `${name}.word`).toUpperCase() : null;
  const params = word === null ? list(item.params, `${name}.params`).map((v) => num(v, `${name}.params`)) : creation(word)?.slice();
  if (!params) throw new Error(`${name}: "${word}" is not a SCORE creation word (list_words lists them)`);
  const set = (n: number, value: number) => {
    while (params.length < n) params.push(0);
    params[n - 1] = value;
  };
  if (word === null && params.length < 4) throw new Error(`${name}.params needs P1 to P4 at least`);
  if (word !== null) {
    set(2, num(item.staff, `${name}.staff`));
    set(3, numOr(params[2] ?? 0, item.position, `${name}.position`));
    set(4, numOr(params[3] ?? 0, item.level, `${name}.level`));
  }
  if (item.set !== undefined) parametersFrom(item.set, `${name}.set`).forEach(([n, value]) => set(n, value));
  return { params, word };
}

/** A page as the tools list it. */
export interface PageInfo {
  name: string;
  path: string | null;
  modified: boolean;
}

/** The index in `pages` of the one `args` name by `page` (from 1) or by `file`, its name or its path. */
export function pageIndex(pages: PageInfo[], args: Args): number {
  if (args.file !== undefined) {
    const name = text(args.file, 'file').toLowerCase();
    const index = pages.findIndex((p) => p.name.toLowerCase() === name || p.path?.toLowerCase() === name);
    if (index < 0) throw new Error(`No page is the file ${String(args.file)}: get_document lists the pages`);
    return index;
  }
  const page = Number(args.page);
  if (!Number.isInteger(page) || page < 1 || page > pages.length) throw new Error(`Give a page from 1 to ${pages.length}, or a file name`);
  return page - 1;
}

/** Throws while `pages`, about to be closed, have unsaved changes which `args` do not give up (discard_changes). */
export function mayClose(pages: PageInfo[], args: Args): void {
  const names = pages.filter((p) => p.modified).map((p) => p.name);
  if (names.length === 0 || args.discard_changes === true) return;
  throw new Error(`${names.join(', ')} ${names.length === 1 ? 'has' : 'have'} unsaved changes: save first (save with all_pages), or pass discard_changes`);
}

// The side panel's settings of an item (item-fields.ts) by their names, as
// assistants read and write them: packed parameters (a note's accidental and
// stem in P5, its tails and dots in P9) are written as the panel writes them.
import { choose, isSet, reader, sameValue, sectionsFor, setPair, type Change, type Context, type P, type Setting } from './item-fields';
import { plain } from './mcp-args';

/** `v` to four decimals, which is what a file's numbers hold. */
const rounded = (v: number) => Math.round(v * 10000) / 10000;

/** Parameters to four decimals, without the zeros at the end, P1 … P4 at least. */
export function trimmed(params: number[]): number[] {
  const shown = params.map(rounded);
  while (shown.length > 4 && shown.at(-1) === 0) shown.pop();
  return shown;
}

/** What setting `s` shows for the item `p`. */
function readSetting(s: Setting, p: P, ctx: Context): unknown {
  switch (s.kind) {
    case 'number':
      return rounded(s.get(p));
    case 'choice': {
      const v = s.get(p);
      return s.options.find((o) => sameValue(o.value, v))?.label ?? s.other?.(p) ?? v;
    }
    case 'toggle':
    case 'colour':
      return s.get(p);
    case 'text':
      return s.show(p, ctx);
    case 'pair':
      return s.fields.map((field) => field.get(p));
  }
}

/** The settings that apply to the item `p` of `code`, by their names: the panel's labels, a repeated one with its section's title. `folded` are those of the sections the panel keeps folded. */
function settingsOf(code: number, p: P): Map<string, { setting: Setting; folded: boolean }> {
  const named = new Map<string, { setting: Setting; folded: boolean }>();
  for (const section of sectionsFor(code)) {
    for (const setting of section.settings) {
      if (setting.when && !setting.when(p)) continue;
      const name = named.has(setting.label) ? `${section.title} ${setting.label}` : setting.label;
      named.set(name, { setting, folded: section.folded ?? false });
    }
  }
  return named;
}

/** An item as its settings read it: its code, what that is called and P1, P2, … */
export interface Item {
  code: number;
  kind: string;
  params: number[];
}

/** The settings of an item with their values, by name; without its staff and position, and without the seldom needed ones that are at their default. */
export function readSettings({ code, params }: Item, ctx: Context): Record<string, unknown> {
  const p = reader(params);
  const shown = [...settingsOf(code, p)].filter(([name, { setting, folded }]) => name !== 'Staff' && name !== 'Position' && (!folded || isSet(setting, p, ctx)));
  return Object.fromEntries(shown.map(([name, { setting }]) => [name, readSetting(setting, p, ctx)]));
}

/** The changes that give setting `s` of the item `p` the value `value`, as the panel would make them; throws, naming it `name`, for a value it cannot have. */
function writeSetting(name: string, s: Setting, value: unknown, p: P, ctx: Context): Change[] {
  const fail = (wanted: string): never => {
    throw new Error(`${name}: ${JSON.stringify(value)} is not ${wanted}`);
  };
  switch (s.kind) {
    case 'number': {
      const n = Number(value);
      return Number.isFinite(n) ? s.set(n, p) : fail('a number');
    }
    case 'choice': {
      const label = plain(String(value));
      const found =
        typeof value === 'number'
          ? s.options.find((o) => sameValue(o.value, value))
          : (s.options.find((o) => plain(o.label) === label) ?? (label ? s.options.find((o) => plain(o.label).startsWith(label)) : undefined));
      return found ? choose(s, found.value, p) : fail(`one of ${s.options.map((o) => `"${o.label}"`).join(', ')}`);
    }
    case 'toggle': {
      const on = value === true || value === 'true' || value === 'on' || value === 1;
      const off = value === false || value === 'false' || value === 'off' || value === 0;
      return on || off ? choose(s, on, p) : fail('true or false');
    }
    case 'text':
      return s.parse(String(value), p, ctx) ?? fail(`readable (e.g. ${s.placeholder ?? 'a value'})`);
    case 'colour': {
      const hex = String(value).toLowerCase();
      return /^#[0-9a-f]{6}$/.test(hex) ? s.set(hex, p) : fail('a colour such as "#cc0000"');
    }
    case 'pair': {
      const pair = Array.isArray(value) ? value.map(Number) : [];
      return pair.length === 2 && pair.every(Number.isFinite) ? setPair(s, [pair[0]!, pair[1]!], p) : fail('two numbers');
    }
  }
}

/** The parameter changes that give an item the settings `wanted` (name → value) one after another; throws for a name or a value it cannot have. */
export function settingChanges({ code, kind, params }: Item, ctx: Context, wanted: [name: string, value: unknown][]): Change[] {
  const p = reader(params);
  const named = settingsOf(code, p);
  const changed = new Map<number, number>();
  for (const [name, value] of wanted) {
    const found = [...named].find(([label]) => plain(label) === plain(name));
    if (!found) throw new Error(`A ${kind} has no setting "${name}" (it has ${[...named.keys()].join(', ')})`);
    const [label, { setting }] = found;
    for (const [n, v] of writeSetting(label, setting, value, (m) => changed.get(m) ?? p(m), ctx)) changed.set(n, v);
  }
  return [...changed];
}

/** The settings that say what an item is, by its code. */
const TELLING = new Map([
  [1, ['Pitch', 'Value']],
  [2, ['Rest']],
  [3, ['Clef']],
  [14, ['Type']],
  [17, ['Key']],
  [18, ['Meter', 'Shows']],
]);

/** One line of what an item of `code` is, for lists: "F#4 Quarter", the characters of a text; empty where its kind says it all. */
export function summary(code: number, settings: Record<string, unknown>, characters: string | null): string {
  if (characters !== null) return characters;
  const values = (TELLING.get(code) ?? []).map((name) => settings[name]);
  return values.filter((v) => v !== undefined && v !== '').join(' ');
}

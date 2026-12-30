// Checks the side panel's settings (src/item-fields.ts) without a browser:
//  - every parameter the WinScore help describes (score-web's param_names.rs)
//    can be set by some setting of its item code, since the panel offers no
//    other way to it;
//  - in every state it meets, the settings shown have ids and names of their
//    own, and giving one the value it shows changes nothing;
//  - the frets of a chord grid stay on their strings when it gets fewer or more.
// It walks from an empty item of each code by setting random values.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { runnerImport } = await import(require.resolve('vite').replace(/index\.cjs$/, 'dist/node/index.js'));
/** The path of a file beside this script. */
const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const { module: fields } = await runnerImport(path('../src/item-fields.ts'));

/** Described parameters without a setting: the item's code, what the engine works out itself, what nothing reads. */
const EXEMPT = {
  10: [9],
  15: [7, 8, 9, 10, 11, 13],
  16: [12, 13],
  17: [17, 18],
};
/** Settings that write what the engine reads alike in one way of several, or make sense of a value nobody sets. */
const REWRITES = new Set([
  '1 f-pitch', // levels octaves off the staff
  '2 f-centring-line', // P6 below 5 has none
  '4 f-mark-size-11',
  '4 f-mark-size-12',
  '7 f-mark-size-11',
  '7 f-mark-size-12', // 200 + n and -n are the same bracket
  '6 f-beams', // a beam of none
  '8 p7',
  '8 f-first-line', // one line is 1 or 101
  '12 f-fret-number',
  '12 Barre', // from string 0 is from string 1
  '14 p18', // a fraction or per cent
  '14 Dot levels',
  '17 f-irregular', // what stands after the first 0
  '18 f-meter-symbol',
]);
const STEPS = 6000;
const NUMBERS = [-101, -99, -20, -7, -5, -3, -2, -1, -0.5, 0, 0.3, 0.5, 1, 1.5, 2, 3, 4, 5, 6, 7, 9, 12, 25, 40, 60, 99, 101, 130, 1001];
const TEXTS = {
  'f-pitch': ['F#4', 'Bb3', 'c'],
  'f-tab-fret': ['X', '3', 'a', 'B', 'Tie'],
  'f-ending-number': ['2', '2a', '12B', '1'],
  p5: ['12', '3.5', '12a', 'A', 'b', 'B2', 'AB', 'Abc', '1234', '-5', '.25'],
  'f-file': ['LOGO.EPS', 'A', 'folder/a longer name.eps', ''],
  'f-extension': ['7', 'b9', '+5', '^7', ''],
  'f-addition': ['sus4', 'add9', '(add9)', '#11', ''],
  'f-bass': ['E', 'Bb', '9', 'b9', ''],
  'f-frets': ['x32010', '-1-', 'x3201', '0123', ''],
  'f-fingers': ['-32-1-', 't12340', '-32-', ''],
  'f-irregular': ['Bb4 F#5', 'eb', 'F# C# G# D# A# E# B#', ''],
};

let seed = 1;
/** The next random number from 0 to 1, from a small generator of its own, so that a failure comes back (mulberry32). */
function random() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
/** One of `list`. */
const any = (list) => list[Math.floor(random() * list.length)];

/** What failed, the first example of each. */
const failures = new Map();
const fail = (what, example = '') => failures.has(what) || failures.set(what, example);

/** The settings that `s` is made of. */
const simple = (s) => (s.kind === 'pair' ? s.fields : [s]);

/** The changes that some value of setting `s` makes to the item `p`. */
function randomChanges(s, p, ctx) {
  switch (s.kind) {
    case 'number':
      return s.set(any(NUMBERS), p);
    case 'choice':
      return fields.choose(s, any(s.options).value, p);
    case 'toggle':
      return fields.choose(s, random() < 0.5, p);
    case 'colour':
      return s.set(any(['#000000', '#ff0000', '#808080', '#123456', '#ffffff']), p);
    case 'text':
      if (!TEXTS[s.id]) fail(`no sample text for ${s.id}`);
      return s.parse(any(TEXTS[s.id] ?? ['']), p, ctx) ?? [];
    case 'pair':
      return fields.setPair(s, [any(NUMBERS), any(NUMBERS)], p);
  }
}

/** The changes that give a setting the value it shows, as the panel and the MCP server make them. */
function sameChanges(s, p, ctx) {
  if (s.kind === 'pair') return fields.setPair(s, s.fields.map((f) => f.get(p)), p);
  if (s.kind === 'number') return s.set(s.get(p), p);
  if (s.kind === 'colour') return s.set(s.get(p), p);
  if (s.kind !== 'text') return [];
  const shown = s.show(p, ctx);
  return s.parse(shown, p, ctx) ?? (shown === '' ? [] : null);
}

/** Sets an item of `code` at random STEPS times, checking what the settings read at each, and returns the parameters that were set. */
function walk(code) {
  const set = new Set();
  let params = new Float32Array(45);
  for (let i = 0; i < STEPS; i++) {
    if (i % 60 === 0) {
      params = new Float32Array(45);
      params[0] = code;
    }
    const p = fields.reader(params);
    const ctx = { clef: null, symbolName: () => null, exact: (n) => params[n - 1] ?? 0 };
    const shown = fields.sectionsFor(code).flatMap((section) => section.settings.filter((s) => s.when?.(p) ?? true).map((s) => ({ s, section })));
    const state = () => `P ${[...params].map((_, n) => p(n + 1)).join(' ').replace(/( 0)+$/, '')}`;
    const ids = shown.flatMap(({ s }) => simple(s).map((one) => one.id));
    const names = new Set();
    for (const { s, section } of shown) {
      const name = names.has(s.label) ? `${section.title} ${s.label}` : s.label;
      if (names.has(name)) fail(`code ${code}: two settings "${name}"`);
      names.add(name);
    }
    for (const id of ids) if (ids.indexOf(id) !== ids.lastIndexOf(id)) fail(`code ${code}: two settings with id ${id}`);
    for (const { s } of shown) {
      const again = sameChanges(s, p, ctx);
      const moved = again === null ? 'cannot be read back' : again.filter(([n, v]) => Math.fround(v) !== Math.fround(p(n))).map(([n, v]) => `P${n} ${p(n)} → ${v}`).join(', ');
      if (moved && !REWRITES.has(`${code} ${s.id ?? s.label}`)) fail(`code ${code} "${s.label}" (${s.id ?? 'pair'}) set to what it shows changes something`, `${moved} in ${state()}`);
    }
    const { s } = any(shown);
    for (const [n, v] of randomChanges(s, p, ctx)) {
      if (!Number.isInteger(n) || n < 2 || n > 45 || !Number.isFinite(v)) fail(`code ${code} "${s.label}" sets P${n} to ${v}`, state());
      else {
        params[n - 1] = v;
        // A file name goes over whatever is left of an item; two words of it are described.
        if (s.id !== 'f-file' || n <= 15) set.add(n);
      }
    }
  }
  return set;
}

const described = new Map();
for (const [, code, n] of readFileSync(path('../../rust/crates/score-web/src/param_names.rs'), 'utf8').matchAll(/^\s*\((\d+), (\d+)\) =>/gm)) {
  described.set(Number(code), [...(described.get(Number(code)) ?? []), Number(n)]);
}
// The help has no page on user symbols: what the renderer reads of them (codes/user_symbol.rs).
described.set(11, [2, 3, 4, 5, 6, 7, 8, 9, 10, 13, 14, 25, 26]);
for (const [code, parameters] of described) {
  const set = walk(code);
  const missing = parameters.filter((n) => n > 1 && !set.has(n) && !EXEMPT[code]?.includes(n));
  if (missing.length > 0) fail(`code ${code}: no setting for ${missing.map((n) => `P${n}`).join(', ')}`);
}

// P13 has a digit for each string of the grid, up to six, from the lowest (codes/boxes/guitar.rs).
const gridSettings = fields.sectionsFor(12).flatMap((section) => section.settings);
const [frets, strings] = ['f-frets', 'f-grid-strings'].map((id) => gridSettings.find((s) => s.id === id));
for (const [from, typed, to, shown, p13] of [
  [6, 'x32013', 4, 'x320', 9328],
  [6, '-32013', 5, '-3201', 3281],
  [4, 'x320', 6, 'x320--', 932800],
  [6, 'x32013', 8, 'x32013', 932813],
  [6, '', 4, '', 0],
]) {
  const params = new Float32Array(45);
  [params[0], params[4], params[6], params[13]] = [12, -1, 10, from * 10 + 5];
  const p = fields.reader(params);
  const change = (changes) => changes.forEach(([n, v]) => (params[n - 1] = v));
  change(frets.parse(typed, p));
  change(strings.set(to, p));
  if (frets.show(p) !== shown || p(13) !== p13) fail(`code 12: frets "${typed}" of ${from} strings on ${to}`, `"${frets.show(p)}", P13 ${p(13)}`);
}

if (failures.size > 0) {
  console.error([...failures].map(([what, example]) => (example ? `${what}: ${example}` : what)).join('\n'));
  console.error(`check-fields: ${failures.size} failures`);
  process.exit(1);
}
console.log(`check-fields: ok, ${[...described.values()].flat().length} parameters of ${described.size} kinds of item`);

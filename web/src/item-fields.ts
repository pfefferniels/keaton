// What the side panel offers for each kind of item: its parameters as named
// settings in groups, each with a control that fits what it holds (a list of
// clef types, stem up or down, a pitch, a colour), read from and written back
// into SCORE's packed numbers as the WinScore help and the renderer
// (rust/crates/score-render/src/codes) read them.
// These settings are the panel's only way to a parameter, so each one an item
// has must be reached by some setting (scripts/check-fields.mjs sees to it);
// what is seldom needed sits in groups that start folded.
import { fontCodes } from './commands';
import { BOTTOM_LINE, MIDDLE_LINE, TOP_LINE } from './staves';

/** Parameter n (1-based) of the item; unset parameters read as 0. */
export type P = (n: number) => number;

/** A float parameter as SCORE shows it: up to seven significant digits. */
export function formatParam(value: number): string {
  return String(Number.parseFloat(value.toPrecision(7)));
}

/**
 * An item's parameters as SCORE shows them, to seven significant digits, so
 * that what settings derive from them (201.31 less its hundreds) has no
 * single-precision noise; unset ones are 0.
 */
export function reader(params: ArrayLike<number>): P {
  return (n) => Number(formatParam(params[n - 1] ?? 0));
}

/** Parameter n and its new value. */
export type Change = [n: number, value: number];

/** What a setting needs from the rest of the score. */
export interface Context {
  /** P4 and P5 of the clef in force at a note, null for none (treble). */
  clef: { p4: number; p5: number } | null;
  /** Name of library symbol `n`, if it has one. */
  symbolName(n: number): string | null;
  /** Parameter `n` to its last bit, for those that hold characters. */
  exact(n: number): number;
}

/** What every setting has. */
interface Base {
  /** Element id, kept across re-renders so the keyboard stays in the control. */
  id: string;
  label: string;
  /** Explanation for the tooltip. */
  help?: string;
  /** Shown only when this holds. */
  when?: (p: P) => boolean;
}

/** A number, typed or stepped. */
export interface NumberSetting extends Base {
  kind: 'number';
  get(p: P): number;
  set(value: number, p: P): Change[];
  /** What ↑/↓ add (Shift: ten times as much). */
  step: number;
  /** A slider next to the field, from the first value to the second. */
  slider?: [min: number, max: number];
  /** A reading of the value or its unit, shown under the field. */
  note?(value: number, p: P, ctx: Context): string | null;
  /** A button next to the field that picks the value in a dialog. */
  pick?: 'symbol';
}

/** One of several named values. */
export interface ChoiceSetting extends Base {
  kind: 'choice';
  options: { value: number; label: string }[];
  get(p: P): number;
  /** The changes to a value other than the present one (see `choose`). */
  set(value: number, p: P): Change[];
  /** Buttons side by side instead of a list. */
  buttons?: boolean;
  /** How a value that is not among the options reads. */
  other?(p: P): string;
}

/** Something an item has or has not. */
export interface ToggleSetting extends Base {
  kind: 'toggle';
  get(p: P): boolean;
  set(on: boolean, p: P): Change[];
}

/** Typed text such as a pitch. */
export interface TextSetting extends Base {
  kind: 'text';
  show(p: P, ctx: Context): string;
  /** The changes for typed text, null when it cannot be read. */
  parse(text: string, p: P, ctx: Context): Change[] | null;
  /** What ↑/↓ do, where they do anything. */
  step?(delta: number, p: P, ctx: Context): Change[];
  note?(p: P, ctx: Context): string | null;
  placeholder?: string;
}

/** A colour, as `#rrggbb`. */
export interface ColourSetting extends Base {
  kind: 'colour';
  get(p: P): string;
  set(hex: string, p: P): Change[];
}

/** Two numbers on one row, such as the position and level of a line's end. */
export interface PairSetting extends Omit<Base, 'id'> {
  kind: 'pair';
  fields: [NumberSetting, NumberSetting];
}

/** A setting of an item, by the control it gets. */
export type Setting = NumberSetting | ChoiceSetting | ToggleSetting | TextSetting | ColourSetting | PairSetting;

/** Settings that belong together, under a title. */
export interface Section {
  title: string;
  settings: Setting[];
  /** Seldom needed: the panel shows only the title until it is opened. */
  folded?: boolean;
}

/** The changes that set both halves of a pair, the second one knowing what the first has set (they may share a parameter). */
export function setPair(s: PairSetting, values: [number, number], p: P): Change[] {
  const first = s.fields[0].set(values[0], p);
  const then = new Map(first);
  return [...first, ...s.fields[1].set(values[1], (n) => then.get(n) ?? p(n))];
}

// ---------------------------------------------------------------------------
// Building blocks

/** Whether `a` is `b` but for the rounding of a duration written with a few decimals. */
const near = (a: number, b: number) => Math.abs(a - b) <= 1e-4 + Math.abs(b) * 3e-3;

/** The decimal digit of |v| at `unit` (1, 10, 100 …). */
function digit(v: number, unit: number): number {
  return Math.floor(Math.abs(v) / unit + 1e-6) % 10;
}

/** `v` with that digit replaced; its sign and the other digits stay. */
function withDigit(v: number, unit: number, d: number): number {
  return v + (v < 0 ? -1 : 1) * (d - digit(v, unit)) * unit;
}

/** Rounds away the binary noise of arithmetic with decimals. */
const tidy = (v: number) => Math.round(v * 1e5) / 1e5;

/** |v| without its decimals. */
const whole = (v: number) => Math.floor(Math.abs(v) + 1e-5);

/** The decimals of |v|. */
const decimals = (v: number) => Math.max(0, tidy(Math.abs(v) - whole(v)));

/** `v`, no less than `low` and no more than `high`. */
const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));

/** Parameters back to 0, their default. */
const cleared = (...ns: number[]): Change[] => ns.map((n) => [n, 0]);

/** Notes, rests, clefs and beams are cue size, or mini, with |P4| ≥ 100. */
const isSmall = (p4: number) => Math.abs(p4) >= 100;

/** P4 without the hundred of cue size. */
export const level = (p4: number) => (isSmall(p4) ? tidy(p4 - 100 * Math.sign(p4)) : p4);

/** A level as P4, cue size or not ("add 100, or -100 if P4 is negative"). */
const atLevel = (lvl: number, small: boolean) => (small ? lvl + (lvl < 0 ? -100 : 100) : lvl);

/** Parameter `n` as it is, stepped by 1. */
function number(n: number, label: string, more: Partial<NumberSetting> = {}): NumberSetting {
  return { kind: 'number', id: `p${n}`, label, step: 1, get: (p) => p(n), set: (v) => [[n, v]], ...more };
}

/** A number whose 0 stands for a default, said under the field. */
function defaulted(n: number, label: string, zero: string, more: Partial<NumberSetting> = {}): NumberSetting {
  return number(n, label, { step: 0.1, note: (v) => (v === 0 ? zero : null), ...more });
}

/** A fraction, 0 for a default, in per cent. */
function percent(n: number, label: string, zero: string, more: Partial<NumberSetting> = {}): NumberSetting {
  return number(n, label, {
    step: 5,
    get: (p) => tidy(p(n) * 100),
    set: (v) => [[n, v / 100]],
    note: (v) => (v === 0 ? zero : '%'),
    ...more,
  });
}

/** Extra width of a line or an outline in print pixels. */
function pixels(n: number, label: string, zero = 'normal', more: Partial<NumberSetting> = {}): NumberSetting {
  return number(n, label, { help: 'Print pixels (1/600 inch) wider than normal.', note: (v) => (v === 0 ? zero : 'pixels'), ...more });
}

/** Degrees as a note. */
const degrees = () => 'degrees';
/** Scale steps as a note. */
const steps = () => 'steps';

/** `settings`, shown only where `when` holds too. */
function only(when: (p: P) => boolean, ...settings: Setting[]): Setting[] {
  return settings.map((s): Setting => ({ ...s, when: s.when ? (p: P) => when(p) && s.when!(p) : when }));
}

/** Two numbers under one label. */
function pair(label: string, first: NumberSetting, second: NumberSetting, more: Partial<PairSetting> = {}): PairSetting {
  return { kind: 'pair', label, fields: [first, second], ...more };
}

/**
 * A shift kept in the decimals of parameter n, tenths of it as units: up to
 * .9 to one side (`plain` 1: right, -1: left), what lies beyond to the other.
 */
function decimalShift(n: number, label: string, plain: 1 | -1, more: Partial<NumberSetting> = {}): NumberSetting {
  return number(n, label, {
    step: 0.5,
    get: (p) => {
      const d = decimals(p(n));
      return tidy(plain * (d > 0.9 ? 0.9 - d : d) * 10) + 0;
    },
    set: (v, p) => {
      const along = v * plain;
      const d = along >= 0 ? Math.min(9, along) / 10 : 0.9 + Math.min(0.99, -along) / 10;
      return [[n, tidy((p(n) < 0 ? -1 : 1) * (whole(p(n)) + d))]];
    },
    ...more,
  });
}

/** WinScore's fonts by number, as `_NN` in a text names them; 94 is the music font. */
const FONTS = fontCodes().map(({ code, name }) => ({ value: code, label: name.replace(/\s*_\d+$/, '') }));
const MUSIC_FONT = 94;
/** No font chosen: whatever the item uses by itself. */
const DEFAULT_FONT = -1;

/** A font menu; `byDefault` says what stands in when none is chosen (DEFAULT_FONT). */
function fontSetting(
  id: string,
  label: string,
  byDefault: string,
  get: (p: P) => number,
  set: (font: number, p: P) => Change[],
  more: Partial<ChoiceSetting> & { without?: number[] } = {},
): ChoiceSetting {
  const { without = [], ...rest } = more;
  const fonts = FONTS.filter((f) => !without.includes(f.value));
  return { kind: 'choice', id, label, options: [{ value: DEFAULT_FONT, label: byDefault }, ...fonts], get, set, other: (p) => `Font ${get(p)}`, ...rest };
}

/** The fonts of numbers by their short codes 0–10; 1000 + n is font n. */
const NUMBER_FONTS = [0, 2, 4, 24, 26, 6, MUSIC_FONT, 25, 27, 1, 3];
/** The font that a number's short code, or 1000 + n, stands for. */
const numberFont = (v: number) => (v >= 1000 ? v - 1000 : (NUMBER_FONTS[v] ?? v));

/** The font of a number that is in the music font by itself (P = 0). */
function digitFont(n: number, more: Partial<ChoiceSetting> = {}): ChoiceSetting {
  return fontSetting(
    'f-font',
    'Font',
    'Music font',
    (p) => (p(n) === 0 || numberFont(p(n)) === MUSIC_FONT ? DEFAULT_FONT : numberFont(p(n))),
    (font) => [[n, font === DEFAULT_FONT ? 0 : 1000 + font]],
    { without: [MUSIC_FONT], ...more },
  );
}

/** The font, 1 to 33, of a number at a slur or bracket (P14): 34 stands for font 0, a fraction is part of a slur. */
function slurFont(byDefault: string): ChoiceSetting {
  return fontSetting(
    'f-font',
    'Font',
    byDefault,
    (p) => (whole(p(14)) === 0 ? DEFAULT_FONT : whole(p(14)) === 34 ? 0 : whole(p(14))),
    (font) => [[14, font === DEFAULT_FONT ? 0 : font === 0 ? 34 : font]],
    { without: [34, MUSIC_FONT] },
  );
}

/** Parameter `n` as one of `options`. */
function choice(id: string, n: number, label: string, options: [number, string][], more: Partial<ChoiceSetting> = {}): ChoiceSetting {
  return {
    kind: 'choice',
    id,
    label,
    options: options.map(([value, label]) => ({ value, label })),
    get: (p) => p(n),
    set: (v) => [[n, v]],
    ...more,
  };
}

/** Parameter `n` as a box to tick: `on`, or 0. */
function toggle(id: string, n: number, label: string, on: number, more: Partial<ToggleSetting> = {}): ToggleSetting {
  return { kind: 'toggle', id, label, get: (p) => p(n) === on, set: (yes) => [[n, yes ? on : 0]], ...more };
}

/** The staff above or below the own one, in the units of P12 (notes) or P17 (rests). */
function onStaff(n: number): ChoiceSetting {
  return choice(`f-on-staff`, n, 'Shown on', [[0, 'Own'], [1, 'Above'], [2, 'Below']], {
    buttons: true,
    help: 'Draws the item on the staff above or below the one it belongs to.',
    get: (p) => digit(p(n), 1),
    set: (v, p) => [[n, withDigit(p(n), 1, v)]],
  });
}

/** One digit of parameter n as a box to tick. */
function digitToggle(id: string, n: number, unit: number, label: string, more: Partial<ToggleSetting> = {}): ToggleSetting {
  return {
    kind: 'toggle',
    id,
    label,
    get: (p) => digit(p(n), unit) !== 0,
    set: (on, p) => [[n, withDigit(p(n), unit, on ? 1 : 0)]],
    ...more,
  };
}

/** Cue or mini size: P4 ± 100. */
function smallSize(label: string, help: string): ToggleSetting {
  return {
    kind: 'toggle',
    id: 'f-small',
    label,
    help,
    get: (p) => isSmall(p(4)),
    set: (on, p) => [[4, atLevel(level(p(4)), on)]],
  };
}

/** P4 as a level on the staff, without the hundred of cue size. */
function levelSetting(label: string, more: Partial<NumberSetting> = {}): NumberSetting {
  return number(4, label, {
    help: 'Scale steps up from the staff’s reference level.',
    get: (p) => level(p(4)),
    set: (v, p) => [[4, atLevel(v, isSmall(p(4)))]],
    ...more,
  });
}

const STAFF = number(2, 'Staff', { help: 'The number of the staff the item belongs to.' });
const POSITION = number(3, 'Position', {
  help: 'Horizontal position: 0 at the left edge, 200 at the right edge of the staff.',
  step: 0.5,
});
const OFFSET = number(15, 'Offset', { help: 'Shifts the item horizontally without changing its position for Lineup and Justify.', step: 0.5 });

/** P1 of texts, whose characters leave no room for P25 and P26: their layer and colour are P15 and P16, read when P14 is -1. */
const TEXT = 16;
/** Whether the item is a text. */
const isTextItem = (p: P) => p(1) === TEXT;
/** Whether P15 and P16 of a text hold its layer and colour. */
const textColoured = (p: P) => p(14) === -1;

/** Blanks as a number: a file name's characters (P14 on) may be padded with them up to P25 and P26. */
const BLANK = 1e-6;
/** `v`, 0 where it is a blank of a file name. */
const unlessBlank = (v: number) => (Math.abs(v) < BLANK ? 0 : v);
/** Whether P25 and P26 are free of a file name of user symbols and pictures. */
const hasShortName = (p: P) => unlessBlank(p(24)) === 0;
const USER_SYMBOL = 11;
/** Whether the item has room for a colour. */
const hasColour = (p: P) => p(1) !== USER_SYMBOL || hasShortName(p);

/** The colour as stored: P26, a text's P16. */
const colourOf = (p: P) => (!isTextItem(p) ? unlessBlank(p(26)) : textColoured(p) ? p(16) : 0);
/** The layer number as stored, with the opacity in its decimals. */
const storedLayer = (p: P) => (!isTextItem(p) ? unlessBlank(p(25)) : textColoured(p) ? p(15) : 0);
/** The layer, never -0. */
const layerOf = (p: P) => Math.trunc(storedLayer(p)) + 0;

/** The opacity in per cent, as score-render's colour::opacity reads it; no decimals are opaque. */
function opacityOf(p: P): number {
  const percent = Math.round(Math.abs(storedLayer(p) % 1) * 100);
  return percent >= 1 && percent <= 99 ? percent : 100;
}

/** Layer and opacity as one number: layer 2 at 40 % is 2.4. */
function layerWith(layer: number, percent: number): number {
  const number = Math.trunc(layer);
  return percent === 100 ? number : (number * 100 + (number < 0 ? -percent : percent)) / 100;
}

/** The changes that give an item this colour and stored layer. */
function setLook(p: P, colour: number, layer: number): Change[] {
  if (isTextItem(p)) return setOfText(colour, layer);
  return [
    // A file name padded with blanks ends before them, or it would run on into these.
    ...(p(1) === USER_SYMBOL && p(24) !== 0 ? cleared(24) : []),
    [25, layer],
    [26, colour],
  ];
}

/** The colour and layer of a text, both 0 again where they are the defaults. */
function setOfText(colour: number, layer: number): Change[] {
  return colour === 0 && layer === 0
    ? cleared(14, 15, 16)
    : [
        [14, -1],
        [15, layer],
        [16, colour],
      ];
}

/** SCORE's colours: 0 black, up to 1 a grey (1 white), above `rrggbb` in per cent, 99 for all of it. */
function hexOf(colour: number): string {
  const hex = (channel: number) => Math.round(channel * 255).toString(16).padStart(2, '0');
  if (colour <= 0) return '#000000';
  if (colour <= 1) return `#${hex(colour).repeat(3)}`;
  const v = Math.trunc(colour);
  return `#${[Math.trunc(v / 10000), Math.trunc(v / 100), v].map((c) => hex(c % 100 === 99 ? 1 : (c % 100) / 100)).join('')}`;
}

/** P26 for the colour `#rrggbb` `hex`: a grey as a fraction from black 0 to white 1, any other as RRGGBB in hundredths, the brightest 99. */
function colourFrom(hex: string): number {
  const channels = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r = 0, g = 0, b = 0] = channels;
  if (r === g && g === b) return Math.round(r * 1000) / 1000;
  const [rr = 0, gg = 0, bb = 0] = channels.map((c) => Math.min(99, Math.round(c * 100)));
  const v = rr * 10000 + gg * 100 + bb;
  // 1 would be white.
  return v === 1 ? 2 : v;
}

const COLOUR: ColourSetting = {
  kind: 'colour',
  id: 'f-colour',
  label: 'Colour',
  help: 'The colour it is printed in. White shows as light grey on the screen, so that it can be found.',
  when: (p) => hasColour(p) && colourOf(p) >= 0,
  get: (p) => hexOf(colourOf(p)),
  set: (hex, p) => setLook(p, colourFrom(hex), storedLayer(p)),
};

const LAYER: NumberSetting = {
  kind: 'number',
  id: 'f-layer',
  label: 'Layer',
  help: 'A number for SCORE’s colour and grey layers.',
  step: 1,
  get: layerOf,
  when: hasColour,
  set: (layer, p) => setLook(p, colourOf(p), layerWith(layer, opacityOf(p))),
  note: (v) => (v === 0 ? 'none' : null),
};

const OPACITY: NumberSetting = {
  kind: 'number',
  id: 'f-opacity',
  label: 'Opacity',
  help: 'In per cent, 1 to 100. SCORE itself has none and prints the item opaque.',
  step: 1,
  slider: [1, 100],
  get: opacityOf,
  when: hasColour,
  set: (v, p) => setLook(p, colourOf(p), layerWith(layerOf(p), clamp(Math.round(v), 1, 100))),
};

const COLOURS: Section = { title: 'Colour and opacity', settings: [COLOUR, OPACITY, LAYER], folded: true };

const ROTATION_HELP = 'Clockwise, in degrees.';

/** Where part extraction puts an item: the hundreds of P6 of symbols, numbers and texts. */
const partsOf = (p6: number) => Math.floor(Math.abs(p6) / 100 + 1e-6) * 100;

/** A size in P6 below its part-extraction hundreds; negative mirrors a symbol. */
function partSize(more: Partial<NumberSetting> = {}): NumberSetting {
  return defaulted(6, 'Size', 'normal (1)', {
    get: (p) => tidy(p(6) - Math.sign(p(6)) * partsOf(p(6))),
    set: (v, p) => [[6, (v < 0 ? -1 : 1) * (partsOf(p(6)) + Math.abs(v))]],
    ...more,
  });
}

const PARTS: ChoiceSetting = {
  kind: 'choice',
  id: 'f-parts',
  label: 'In parts',
  help: 'Which parts the part extractor puts it in, as for titles and tempo marks.',
  options: [
    { value: 0, label: 'Its staff’s part' },
    { value: 100, label: 'Every part' },
    { value: 200, label: 'No part' },
    { value: 300, label: 'Every part, size 1' },
  ],
  get: (p) => partsOf(p(6)),
  set: (parts, p) => [[6, (p(6) < 0 ? -1 : 1) * (Math.abs(p(6)) - partsOf(p(6)) + parts)]],
};

/** The first group of most items: staff, position and `more`. */
function placement(...more: Setting[]): Section {
  return { title: 'Placement', settings: [STAFF, POSITION, ...more] };
}

/** The ends of a line, slur or beam: position (P3, P6) and level (P4, P5). */
function ends(start: NumberSetting = number(4, 'level')): Setting[] {
  return [
    pair('Start', number(3, 'position', { step: 0.5 }), start, { help: 'Horizontal position and level of the left end.' }),
    pair('End', number(6, 'position', { step: 0.5 }), number(5, 'level'), { help: 'Horizontal position and level of the right end.' }),
  ];
}

/** Whether P17 and P18 move the ends of a line or slur (P16 = 1). */
const endsShifted = (p: P) => p(16) === 1;

/** Moves both ends sideways: P17 and P18, switched on by P16 = 1. */
function endShifts(when: (p: P) => boolean): PairSetting {
  const end = (n: number, other: number, label: string) =>
    number(n, label, {
      id: `f-end-shift-${n}`,
      step: 0.5,
      get: (p) => (endsShifted(p) ? p(n) : 0),
      set: (v, p) => {
        const kept = endsShifted(p) ? p(other) : 0;
        // P17 may hold something else (an ending's letter) while nothing is shifted.
        if (v === 0 && !endsShifted(p)) return [];
        return v === 0 && kept === 0
          ? cleared(16, 17, 18)
          : [
              [16, 1],
              [n, v],
              [other, kept],
            ];
      },
    });
  return pair('Ends moved', end(17, 18, 'left end'), end(18, 17, 'right end'), {
    when,
    help: 'Moves the drawn ends sideways without changing their positions for Lineup and Justify.',
  });
}

// ---------------------------------------------------------------------------
// Notes (code 1)

const ACCIDENTALS: [number, string][] = [
  [0, 'None'],
  [1, '♭ Flat'],
  [2, '♯ Sharp'],
  [3, '♮ Natural'],
  [4, '♭♭ Double flat'],
  [5, '♯♯ Double sharp'],
  [6, '¼ tone flat'],
  [7, '¾ tone flat'],
  [8, '¼ tone sharp'],
  [9, '¾ tone sharp'],
];
const ACCIDENTAL_SIGNS = ['', '♭', '♯', '♮', '♭♭', '♯♯', '¼♭', '¾♭', '¼♯', '¾♯'];

/** Steps from treble levels to the clef's, by clef type (as score-web's preview counts them). */
const CLEF_SHIFT = [0, 12, 6, 8, 0];

/** How far a clef moves note levels: its type's shift and its own level (P4 -2 makes a baritone clef). */
function clefShift(ctx: Context): number {
  if (!ctx.clef) return 0;
  const type = Math.trunc(Math.abs(ctx.clef.p5));
  return (CLEF_SHIFT[type] ?? 0) + Math.round(level(ctx.clef.p4));
}

const LETTERS = 'CDEFGAB';

/** Diatonic steps from C0 of a note level; C4 is level 1 in the treble clef. */
const stepOf = (lvl: number, ctx: Context) => Math.round(lvl) - clefShift(ctx) + 27;

/** The name of the note `p` in the clef in force, an accidental in parentheses as it is drawn. */
function pitchName(p: P, ctx: Context): string {
  const step = stepOf(level(p(4)), ctx);
  const letter = LETTERS[((step % 7) + 7) % 7];
  const sign = ACCIDENTAL_SIGNS[digit(p(5), 1)] ?? '';
  const shown = sign && digit(p(5), 100) === 1 ? `(${sign})` : sign;
  return `${letter}${shown}${Math.floor(step / 7)}`;
}

/** The name of a note at level `lvl` with accidental `accidental` (P5's units digit) in clef `clef`, e.g. "F♯4". */
export function noteName(lvl: number, accidental: number, clef: Context['clef']): string {
  return pitchName((n) => (n === 4 ? lvl : n === 5 ? accidental : 0), { clef, symbolName: () => null, exact: () => 0 });
}

/** The accidentals of P5's units digit as SCORE's music input writes them. */
const INPUT_SIGNS = ['', 'F', 'S', 'N', 'FF', 'SS'];

/** A note's pitch as SCORE's music input writes it (FS4, BF3, read in the clef in force), its accidental as shown; quarter tones aside. */
export function inputName(p: P, ctx: Context): string {
  const step = stepOf(level(p(4)), ctx);
  return `${LETTERS[((step % 7) + 7) % 7]}${INPUT_SIGNS[digit(p(5), 1)] ?? ''}${Math.floor(step / 7)}`;
}

/** The accidentals of P5's units digit, by name. */
export const ACCIDENTAL_NAMES = ['none', 'flat', 'sharp', 'natural', 'double flat', 'double sharp'] as const;

/** The accidentals of P5's units digit as they are typed. */
const ACCIDENTAL_WORDS: Record<string, number> = { '': 0, b: 1, '♭': 1, '#': 2, '♯': 2, s: 2, n: 3, '♮': 3, bb: 4, '♭♭': 4, '##': 5, x: 5, '♯♯': 5, ss: 5 };

/** What a pitch name says: its letter (0 C … 6 B), the accidental as P5's units digit, and the octave, if it has one; null for any other text. */
function readPitch(text: string): { letter: number; accidental: number; octave: number | null } | null {
  const match = /^\s*([a-g])\s*(bb|b|♭♭|♭|##|#|♯♯|♯|x|ss|s|n|♮)?\s*(-?\d)?\s*$/i.exec(text);
  if (!match) return null;
  const [, letter = '', accidental = '', octave] = match;
  return {
    letter: LETTERS.indexOf(letter.toUpperCase()),
    accidental: ACCIDENTAL_WORDS[accidental.toLowerCase()] ?? 0,
    octave: octave === undefined ? null : Number(octave),
  };
}

/** The level of diatonic step `step` (7 to an octave, C0 at 0) in the clef in force. */
const levelOf = (step: number, ctx: Context) => step - 27 + clefShift(ctx);

/** "F#4", "Bb3", "c5", or a letter alone for the nearest one: P4 and the accidental in P5. */
function parsePitch(text: string, p: P, ctx: Context): Change[] | null {
  const pitch = readPitch(text);
  if (!pitch) return null;
  const { letter, accidental, octave } = pitch;
  const current = stepOf(level(p(4)), ctx);
  const below = current - (((current - letter) % 7) + 7) % 7;
  const nearest = current - below <= 3 ? below : below + 7;
  const step = octave === null ? nearest : 7 * octave + letter;
  return [
    [4, atLevel(levelOf(step, ctx), isSmall(p(4)))],
    [5, withDigit(p(5), 1, accidental)],
  ];
}

/** The level and accidental (P5's units digit) of a pitch named with its octave, "F#4", "Bb3", "C5", in clef `clef`; null when it cannot be read. */
export function pitchLevel(text: string, clef: Context['clef']): { level: number; accidental: number } | null {
  const pitch = readPitch(text);
  if (!pitch || pitch.octave === null) return null;
  const { letter, accidental, octave } = pitch;
  return { level: levelOf(7 * octave + letter, { clef, symbolName: () => null, exact: () => 0 }), accidental };
}

const ORDINALS = ['', '1st', '2nd', '3rd', '4th'];

/** Where a level lies on a five-line staff, e.g. "middle line", "2 ledger lines below". */
export function staffPlace(lvl: number): string {
  const l = Math.round(lvl);
  if (l === BOTTOM_LINE) return 'bottom line';
  if (l === MIDDLE_LINE) return 'middle line';
  if (l === TOP_LINE) return 'top line';
  if (l > BOTTOM_LINE && l < TOP_LINE) return (l - BOTTOM_LINE) % 2 === 0 ? `${ORDINALS[(l - BOTTOM_LINE) / 2 + 1]} line` : `${ORDINALS[(l - BOTTOM_LINE + 1) / 2]} space`;
  const beyond = l < BOTTOM_LINE ? BOTTOM_LINE - l : l - TOP_LINE;
  const side = l < BOTTOM_LINE ? 'below' : 'above';
  const lines = Math.floor(beyond / 2);
  const plural = lines === 1 ? '' : 's';
  if (beyond % 2 === 0) return `${lines} ledger line${plural} ${side}`;
  return lines === 0 ? `just ${side} the staff` : `${side} ${lines} ledger line${plural}`;
}

const PITCH: TextSetting = {
  kind: 'text',
  id: 'f-pitch',
  label: 'Pitch',
  placeholder: 'e.g. F#4',
  help: 'Type a note name such as F#4, Bb3 or C5 (a letter alone picks the nearest one); ↑/↓ move the note a step. Read in the clef in force.',
  show: pitchName,
  parse: parsePitch,
  step: (delta, p) => [[4, atLevel(level(p(4)) + delta, isSmall(p(4)))]],
  note: (p) => `${staffPlace(level(p(4)))} · level ${level(p(4))}`,
};

/** Note and rest values in quarters (P7), with what notes draw for them. */
export const VALUES = [
  { quarters: 8, name: 'Breve', head: 3, tails: 0, rest: -3 },
  { quarters: 4, name: 'Whole', head: 2, tails: 0, rest: -2 },
  { quarters: 2, name: 'Half', head: 1, tails: 0, rest: -1 },
  { quarters: 1, name: 'Quarter', head: 0, tails: 0, rest: 0 },
  { quarters: 0.5, name: 'Eighth', head: 0, tails: 1, rest: 1 },
  { quarters: 0.25, name: '16th', head: 0, tails: 2, rest: 2 },
  { quarters: 0.125, name: '32nd', head: 0, tails: 3, rest: 3 },
  { quarters: 0.0625, name: '64th', head: 0, tails: 4, rest: 4 },
  { quarters: 0.03125, name: '128th', head: 0, tails: 5, rest: 5 },
];
export const DOT_FACTOR = [1, 1.5, 1.75, 1.875];
const TUPLETS: [number, string][] = [
  [1, 'None'],
  [2 / 3, 'Triplet (3 in 2)'],
  [4 / 5, 'Quintuplet (5 in 4)'],
  [4 / 7, 'Septuplet (7 in 4)'],
  [3 / 2, 'Duplet (2 in 3)'],
];

/** P7 of 64 and more: a grace note (RHG writes 65). */
const GRACE = 64;
const GRACE_VALUE = -1;
/** P7 -1: the note counts for nothing in Justify. */
const NO_VALUE = -2;

/** A note value, an index of VALUES, and the factor of its tuplet. */
interface Rhythm {
  value: number;
  tuplet: number;
}

/** The value and tuplet that make `quarters` with `dots` dots, if any do. */
function rhythmOf(quarters: number, dots: number): Rhythm | null {
  for (const [tuplet] of TUPLETS) {
    const value = VALUES.findIndex((v) => near(quarters, v.quarters * (DOT_FACTOR[dots] ?? 1) * tuplet));
    if (value >= 0) return { value, tuplet };
  }
  return null;
}

/** What P6 makes of a note's head. */
const SHAPE = 0;
/** ±20 … ±25: a round head with the note's name in it. */
const NAMED = 1;
/** -(10·tuning + strings): a fret number on a string instead of a head. */
const TABLATURE = 2;
const SYMBOL = 3;

/** What P6 makes of the head: SHAPE, NAMED, TABLATURE or SYMBOL. */
function headKind(p: P): number {
  const h = Math.trunc(p(6));
  if (Math.abs(h) >= 20 && Math.abs(h) <= 25) return NAMED;
  if (h <= -4 && Math.trunc(h / 20) !== -1) return TABLATURE;
  return h > 25 ? SYMBOL : SHAPE;
}
/** Whether the note is a fret number. */
const isTablature = (p: P) => headKind(p) === TABLATURE;
/** P5, P8, P9, P11 … hold what notes with a head have. */
const hasHead = (p: P) => !isTablature(p);

/** How many dots the note has; a tablature number has none. */
const noteDots = (p: P) => (isTablature(p) ? 0 : digit(p(9), 10));
/** What the note's duration is made of, with its dots or, where that makes none, without them. */
const noteRhythm = (p: P) => rhythmOf(p(7), noteDots(p)) ?? rhythmOf(p(7), 0);

/** Duration in words, e.g. "dotted eighth", "triplet 16th". */
function durationWords(quarters: number, dots: number): string | null {
  const rhythm = rhythmOf(quarters, dots);
  if (!rhythm) return null;
  const tuplet = TUPLETS.find(([f]) => f === rhythm.tuplet)![1].split(' ')[0]!.toLowerCase();
  const dotted = ['', 'dotted ', 'double-dotted ', 'triple-dotted '][dots] ?? '';
  return `${dotted}${rhythm.tuplet === 1 ? '' : `${tuplet} `}${VALUES[rhythm.value]!.name.toLowerCase()}`;
}

/** P6 holds a plain head of a value (0–3, +10 in parentheses). */
const plainHead = (p6: number) => p6 >= 0 && p6 < 20 && p6 % 10 <= 3;

/**
 * A new value for a note: P7 keeps its dots and tuplet; a plain head follows
 * the value; tails follow it too, unless the note has none where its value
 * would (it is beamed).
 */
function setNoteValue(index: number, p: P): Change[] {
  if (index === NO_VALUE) return [[7, -1]];
  if (index === GRACE_VALUE) {
    const small: Change[] = [
      [4, atLevel(level(p(4)), true)],
      [7, 65],
    ];
    return isTablature(p) ? small : [...small, [8, 101], [9, 1]];
  }
  const value = VALUES[index]!;
  const wasGrace = p(7) >= GRACE;
  const rhythm = wasGrace ? null : noteRhythm(p);
  const dots = wasGrace ? 0 : noteDots(p);
  const changes: Change[] = [[7, value.quarters * DOT_FACTOR[dots]! * (rhythm?.tuplet ?? 1)]];
  if (isTablature(p)) return wasGrace ? [...changes, [4, level(p(4))]] : changes;
  if (plainHead(p(6))) changes.push([6, (p(6) >= 10 ? 10 : 0) + value.head]);
  const beamed = rhythm !== null && VALUES[rhythm.value]!.tails > 0 && digit(p(9), 1) === 0;
  if (!beamed) changes.push([9, withDigit(wasGrace ? 0 : p(9), 1, value.tails)]);
  if (wasGrace) changes.push([4, level(p(4))], [8, 0]);
  return changes;
}

const NOTE_VALUE: ChoiceSetting = {
  kind: 'choice',
  id: 'f-value',
  label: 'Value',
  help: 'Sets the duration, the head and the tails together, as the RH commands do; dots and tuplet stay. Beamed notes get no tails.',
  options: [...VALUES.map((v, i) => ({ value: i, label: v.name })), { value: GRACE_VALUE, label: 'Grace note' }, { value: NO_VALUE, label: 'None (left out of Justify)' }],
  get: (p) => (p(7) >= GRACE ? GRACE_VALUE : p(7) === -1 ? NO_VALUE : (noteRhythm(p)?.value ?? NaN)),
  set: setNoteValue,
  other: (p) => `Other (${p(7)} quarters)`,
};

const DOTS = [0, 1, 2, 3].map((value) => ({ value, label: value === 0 ? 'None' : String(value) }));

const NOTE_DOTS: ChoiceSetting = {
  kind: 'choice',
  id: 'f-dots',
  label: 'Dots',
  buttons: true,
  help: 'Augmentation dots; the duration changes with them.',
  when: (p) => p(7) > 0 && p(7) < GRACE && hasHead(p),
  options: DOTS,
  get: noteDots,
  set: (dots, p) => [
    [7, (p(7) / DOT_FACTOR[noteDots(p)]!) * DOT_FACTOR[dots]!],
    [9, withDigit(p(9), 10, dots)],
  ],
};

/** The tuplet of an item with `dotsOf` dots, for a duration that is a note value. */
function tupletSetting(dotsOf: (p: P) => number): ChoiceSetting {
  return {
    kind: 'choice',
    id: 'f-tuplet',
    label: 'Tuplet',
    help: 'Shortens or lengthens the duration as in a tuplet. The bracket or number is a slur or beam item of its own.',
    when: (p) => p(7) > 0 && p(7) < GRACE && rhythmOf(p(7), dotsOf(p)) !== null,
    options: TUPLETS.map(([value, label]) => ({ value, label })),
    get: (p) => rhythmOf(p(7), dotsOf(p))?.tuplet ?? NaN,
    set: (tuplet, p) => {
      const rhythm = rhythmOf(p(7), dotsOf(p))!;
      return [[7, VALUES[rhythm.value]!.quarters * DOT_FACTOR[dotsOf(p)]! * tuplet]];
    },
  };
}

/** P7 of an item with `dotsOf` dots, in quarters. */
function durationSetting(dotsOf: (p: P) => number): NumberSetting {
  return number(7, 'Duration', {
    step: 0.25,
    help: 'Rhythmic value in quarter notes (1 = quarter, 0.5 = eighth), used for spacing, Lineup and Justify. -1 leaves the item out of Justify.',
    note: (v, p) => {
      if (v >= GRACE) return 'quarters · grace note';
      if (v === -1) return 'ignored by Justify';
      if (v === -2) return 'no ledger lines';
      if (v === -3) return 'ignored by Justify, no ledger lines';
      const words = durationWords(v, dotsOf(p));
      return words ? `quarters · ${words}` : 'quarters';
    },
  });
}

const STEM_LENGTH = number(8, 'Stem length', {
  step: 0.5,
  help: 'Scale steps longer (+) or shorter (−) than the normal octave. “Fit stems” makes it reach its beam.',
  get: (p) => (Math.abs(p(8)) >= 100 ? p(8) - 100 * Math.sign(p(8)) : p(8)),
  set: (v, p) => [[8, Math.abs(p(8)) >= 100 ? v + (v < 0 ? -100 : 100) : v]],
  note: (v) => (v === 0 ? 'normal' : 'steps'),
});

const SLASHED: ToggleSetting = {
  kind: 'toggle',
  id: 'f-slash',
  label: 'Slashed',
  help: 'A slash through the tail of a grace note.',
  when: (p) => isSmall(p(4)) && hasHead(p),
  get: (p) => Math.abs(p(8)) >= 100,
  set: (on, p) => {
    const length = Math.abs(p(8)) >= 100 ? p(8) - 100 * Math.sign(p(8)) : p(8);
    return [[8, on ? length + (length < 0 ? -100 : 100) : length]];
  },
};

const HEADS: [number, string][] = [
  [0, 'Black'],
  [1, 'Half (white)'],
  [2, 'Whole'],
  [3, 'Breve'],
  [4, 'White diamond'],
  [5, 'Black diamond'],
  [6, 'X'],
  [7, 'None (headless)'],
  [8, 'Diamond / X'],
  [9, 'Oval / X'],
];

/** What the head's list puts in P6 for the kinds that are no plain shape; 89 is a round symbol to start from. */
const NAMED_HEAD = 20;
const SIX_STRINGS = -6;
const ROUND_SYMBOL = 89;

/** The parameters that say one thing of a head and its stem and another of a tablature number. */
const READ_OTHERWISE = [8, 9, 11, 12, 13, 14, 16, 17, 18, 19, 20];

/** The option of the Head setting that the note has. */
function headShape(p: P): number {
  switch (headKind(p)) {
    case NAMED:
      return NAMED_HEAD;
    case TABLATURE:
      return SIX_STRINGS;
    case SYMBOL:
      return ROUND_SYMBOL;
    default: {
      const h = Math.trunc(p(6));
      return h >= 0 ? h % 10 : h === -3 ? 3 : h >= -2 ? 7 : NaN;
    }
  }
}

const NOTE_HEAD: ChoiceSetting = {
  kind: 'choice',
  id: 'f-head',
  label: 'Head',
  help: 'The note head’s shape, the note’s name in a round head, any symbol of the libraries, or a fret number of a tablature.',
  options: [
    ...HEADS.map(([value, label]) => ({ value, label })),
    { value: NAMED_HEAD, label: 'Note name' },
    { value: ROUND_SYMBOL, label: 'Library symbol' },
    { value: SIX_STRINGS, label: 'Tablature' },
  ],
  get: headShape,
  set: (head, p) => {
    const p6 = head >= 0 && head < 10 && p(6) >= 10 && p(6) < 20 ? 10 + head : head;
    return [[6, p6], ...(isTablature(p) !== (head === SIX_STRINGS) ? cleared(...READ_OTHERWISE) : [])];
  },
  other: (p) => `Head ${p(6)}`,
};

const MARKS: [number, string][] = [
  [0, 'None'],
  [5, 'Accent'],
  [6, 'Tenuto'],
  [7, 'Staccato'],
  [4, 'Wedge'],
  [19, 'Heavy wedge'],
  [8, 'Wedge + staccato'],
  [9, 'Accent + staccato'],
  [10, 'Tenuto + staccato'],
  [26, '2 staccato dots'],
  [27, '3 staccato dots'],
  [28, '4 staccato dots'],
  [25, 'Accent + tenuto'],
  [14, 'Fermata'],
  [11, 'Down bow'],
  [12, 'Up bow'],
  [13, 'Harmonic'],
  [17, 'Mordent'],
  [18, 'Inverted mordent'],
  [20, 'Trill'],
  [21, 'Trill with flat'],
  [22, 'Trill with sharp'],
  [23, 'Trill with natural'],
  [24, 'Plus'],
  [15, 'Arsis'],
  [16, 'Thesis'],
  [1, 'Ficta flat'],
  [2, 'Ficta sharp'],
  [3, 'Ficta natural'],
  ...Array.from({ length: 6 }, (_, i): [number, string] => [30 + i, `Fingering ${i}`]),
  ...Array.from({ length: 4 }, (_, i): [number, string] => [41 + i, `Tremolo, ${i + 1} stroke${i ? 's' : ''}`]),
  [99, 'Heavy line to the right'],
];

/** The mark number of P11, without the side (sign) and the shift (decimals). */
const markOf = (p: P) => Math.trunc(Math.abs(p(11)) + 1e-6);

const MARK: ChoiceSetting = {
  kind: 'choice',
  id: 'f-mark',
  label: 'Mark',
  help: 'A mark at the note: accent, staccato, fermata, fingering …',
  options: MARKS.map(([value, label]) => ({ value, label })),
  get: markOf,
  set: (mark, p) => {
    const rest = Math.abs(p(11)) - markOf(p);
    return [[11, mark === 0 ? 0 : (p(11) < 0 ? -1 : 1) * (mark + rest)]];
  },
  other: (p) => `Mark ${markOf(p)}`,
};
const HEAVY_LINE = 99;
/** Whether there is a mark (P11) at the note. */
const hasMark = (p: P) => hasHead(p) && markOf(p) !== 0;
/** Whether that mark is a sign, which has a place, rather than the heavy line. */
const hasPlacedMark = (p: P) => hasMark(p) && markOf(p) !== HEAVY_LINE;

/** The marks whose shift in P11's decimals (when P14 is 0) points down at a note with its stem up: those at the head. */
const AT_HEAD = [4, 5, 6, 7, 8, 9, 10, 19];
/** How far the mark is shifted up, in scale steps: P14, or else the decimals of P11. */
const markLift = (p: P) => {
  if (p(14) !== 0) return p(14);
  const d = tidy(decimals(p(11)) * 10);
  return digit(p(5), 10) === 1 && (AT_HEAD.includes(markOf(p)) || markOf(p) >= 25) ? 0 - d : d;
};

/** Whether an accidental is drawn. */
const hasAccidental = (p: P) => hasHead(p) && digit(p(5), 1) !== 0;
/** Whether a stem is drawn. */
const hasStem = (p: P) => hasHead(p) && digit(p(5), 10) !== 0;
/** Whether the note is dotted. */
const hasDots = (p: P) => noteDots(p) > 0;
/** Whether the head has the note's name in it. */
const isNamed = (p: P) => headKind(p) === NAMED;

/** ±24 and ±25: the round head without a letter. */
const NO_LETTER = 24;

/** P17 of a note: where the stem starts, below the hundreds of its thickness. */
const stemStart = (p: P) => tidy(p(17) - Math.trunc(p(17) / 100) * 100);
/** The stem's thickness, the hundreds of P17. */
const stemWidth = (p: P) => Math.abs(Math.trunc(p(17) / 100));
/** P17 for a stem that starts `start` steps off its note and is `width` thick. */
const stemSource = (start: number, width: number): Change[] => [[17, (start < 0 ? -1 : 1) * (width * 100 + Math.abs(start))]];

/** P30 of a note, xy: y ledger lines, by x from the note up, from the step above up, from the step below down or from the note down. */
const LEDGER_UP = 1;
const LEDGER_NONE = -1;
/** Where the ledger lines of P30 start: LEDGER_NONE, 0 for the usual ones, or its x. */
const ledgerFrom = (p: P) => {
  const v = Math.trunc(p(30));
  if (v < 0) return LEDGER_NONE;
  if (v <= 3) return v;
  return v < 10 ? 3 : Math.min(4, Math.trunc(v / 10));
};
/** How many ledger lines P30 asks for. */
const ledgerCount = (p: P) => (p(30) <= 3 ? 1 : Math.trunc(p(30)) % 10);

// A tablature number: P6 = -(10 · tuning + strings).

/** Tunings whose strings and frets are typed rather than worked out from the pitch. */
const BY_HAND = 4;
const TUNINGS: [number, string][] = [
  [0, 'Guitar'],
  [8, 'Guitar, an octave higher'],
  [9, 'Guitar, an octave lower'],
  [15, 'Guitar, two octaves higher'],
  [1, 'Lute'],
  [BY_HAND, 'None, frets typed'],
];
/** The tuning of a tablature number, BY_HAND for one that is not listed. */
const tuningOf = (p: P) => {
  const t = Math.trunc(-p(6) / 10);
  return TUNINGS.some(([v]) => v === t) ? t : BY_HAND;
};
/** How many strings it has. */
const stringsOf = (p: P) => Math.trunc(-p(6)) % 10;
/** P6 for a tuning and a count of strings: 4 at least on a guitar, 9 at most. */
const strings = (tuning: number, count: number): Change[] => [[6, -(10 * tuning + clamp(Math.round(count), tuning === 0 ? 4 : 1, 9))]];
/** Whether the fret is worked out from the pitch. */
const isTuned = (p: P) => isTablature(p) && tuningOf(p) !== BY_HAND;
/** Whether string and fret are typed. */
const isByHand = (p: P) => isTablature(p) && tuningOf(p) === BY_HAND;

/** Whether a tablature number is in parentheses. */
const tabParenthesised = (p: P) => whole(p(12)) >= 100;

/** What P9 writes on the string: a number, X for -1, a letter from 1001 (A) and 2001 (a), "Tie" for 99 in parentheses. */
function fretText(p: P): string {
  const v = Math.trunc(p(9));
  if (v === -1) return 'X';
  if (v > 2000) return String.fromCharCode(96 + (v % 1000));
  if (v > 1000) return String.fromCharCode(64 + (v % 1000));
  return v === 99 && tabParenthesised(p) ? 'Tie' : String(v);
}

/** The changes for a fret as typed: a number below 100, a letter, "x" or "tie"; null for anything else. */
function parseFret(text: string, p: P): Change[] | null {
  const t = text.trim();
  if (/^x$/i.test(t)) return [[9, -1]];
  if (/^tie$/i.test(t)) {
    return [
      [9, 99],
      [12, 100 + (whole(p(12)) % 100)],
    ];
  }
  if (/^[A-Z]$/.test(t)) return [[9, 1000 + t.charCodeAt(0) - 64]];
  if (/^[a-z]$/.test(t)) return [[9, 2000 + t.charCodeAt(0) - 96]];
  return /^\d{1,2}$/.test(t) ? [[9, Number(t)]] : null;
}

/** How a string is retuned, from its two digits in P16–P18: 1–20 half steps up, 21–32 down, from 33 a pitch. */
function retuned(string: number): NumberSetting {
  const n = 16 + Math.floor((string - 1) / 2);
  const unit = string % 2 === 1 ? 100 : 1;
  const code = (p: P) => Math.trunc(Math.floor(p(n)) / unit) % 100;
  return number(n, `string ${string}`, {
    id: `f-string-${string}`,
    get: (p) => (code(p) > 20 && code(p) <= 32 ? 20 - code(p) : code(p)),
    set: (v, p) => {
      const r = Math.round(v);
      const c = r > 32 ? Math.min(99, r) : r < 0 ? 20 + Math.min(12, -r) : Math.min(20, r);
      return [[n, Math.floor(p(n)) + (c - code(p)) * unit]];
    },
    note: (v) => (v > 32 ? 'as a pitch, 60 = C4' : 'half steps'),
  });
}

const NOTE_SECTIONS: Section[] = [
  {
    title: 'Note',
    settings: [
      PITCH,
      {
        kind: 'choice',
        id: 'f-accidental',
        label: 'Accidental',
        options: ACCIDENTALS.map(([value, label]) => ({ value, label })),
        get: (p) => digit(p(5), 1),
        set: (d, p) => [[5, withDigit(p(5), 1, d)]],
      },
      digitToggle('f-accidental-paren', 5, 100, 'Parenthesised', { help: 'Parentheses around the accidental.', when: hasAccidental }),
      {
        kind: 'choice',
        id: 'f-stem',
        label: 'Stem',
        buttons: true,
        help: 'In a chord only the note at the stem’s end has a stem: the top note when it points down, the bottom one when up.',
        when: hasHead,
        options: [
          { value: 0, label: 'None' },
          { value: 1, label: 'Up' },
          { value: 2, label: 'Down' },
        ],
        get: (p) => digit(p(5), 10),
        set: (d, p) => [[5, withDigit(p(5), 10, d)]],
      },
      { ...STEM_LENGTH, when: hasStem },
      NOTE_HEAD,
      number(6, 'Symbol', {
        id: 'f-head-symbol',
        help: 'The library symbol drawn as the head, by its number; Choose shows them all.',
        pick: 'symbol',
        when: (p) => headKind(p) === SYMBOL,
        set: (v) => [[6, Math.max(26, Math.round(v))]],
        note: (v, _p, ctx) => ctx.symbolName(v),
      }),
      {
        kind: 'toggle',
        id: 'f-head-paren',
        label: 'Head in ( )',
        help: 'Parentheses around the note head.',
        when: (p) => headKind(p) === SHAPE && p(6) >= 0,
        get: (p) => p(6) >= 10,
        set: (on, p) => [[6, (p(6) % 10) + (on ? 10 : 0)]],
      },
      {
        kind: 'choice',
        id: 'f-name-clef',
        label: 'Named in',
        help: 'The clef in which the letter in the head names the note.',
        when: isNamed,
        options: [
          { value: 20, label: 'Treble clef' },
          { value: 21, label: 'Bass clef' },
          { value: 22, label: 'Alto clef' },
          { value: 23, label: 'Tenor clef' },
          { value: NO_LETTER, label: 'No letter' },
        ],
        get: (p) => Math.min(NO_LETTER, whole(p(6))),
        set: (v, p) => [[6, p(6) < 0 ? -v : v]],
      },
      {
        kind: 'toggle',
        id: 'f-name-hollow',
        label: 'Hollow',
        help: 'A white head with a black letter, for half and whole notes.',
        when: isNamed,
        get: (p) => p(6) < 0,
        set: (on, p) => [[6, on ? -Math.abs(p(6)) : Math.abs(p(6))]],
      },
      ...only(
        (p) => isNamed(p) && whole(p(6)) < NO_LETTER,
        fontSetting('f-name-font', 'Letter font', 'Helvetica-Bold', (p) => (p(21) === 0 ? DEFAULT_FONT : p(21)), (font) => [[21, font === DEFAULT_FONT ? 0 : font]], {
          without: [0, MUSIC_FONT],
        }),
        defaulted(24, 'Letter size', 'normal (1)'),
        pair('Letter moved', number(22, 'right', { step: 0.1 }), number(23, 'up', { step: 0.1 })),
      ),
    ],
  },
  {
    title: 'Tablature',
    settings: [
      {
        kind: 'choice',
        id: 'f-tab-tuning',
        label: 'Tuning',
        help: 'The strings on which the fret number is worked out from the pitch, or none to type string and fret.',
        when: isTablature,
        options: TUNINGS.map(([value, label]) => ({ value, label })),
        get: tuningOf,
        set: (tuning, p) => [...strings(tuning, stringsOf(p)), ...((tuning === BY_HAND) === isByHand(p) ? [] : ([[8, tuning === BY_HAND ? 1 : 0], [9, 0]] as Change[]))],
      },
      number(6, 'Strings', { id: 'f-tab-strings', help: 'How many strings, the lines of the staff.', when: isTablature, get: stringsOf, set: (v, p) => strings(Math.trunc(-p(6) / 10), v) }),
      number(8, 'String', { id: 'f-tab-string', when: isByHand, note: (v) => (v === 0 ? 'none: nothing is drawn' : '1 is the top one') }),
      {
        kind: 'text',
        id: 'f-tab-fret',
        label: 'Fret',
        placeholder: 'e.g. 3, X, a',
        help: 'The fret number, X for a muted string, a letter for lute tablature, or Tie.',
        when: isByHand,
        show: fretText,
        parse: parseFret,
        step: (delta, p) => (p(9) + delta >= 0 && p(9) + delta < 99 ? [[9, p(9) + delta]] : []),
      },
      toggle('f-tab-muted', 9, 'Muted (X)', -1, { help: 'An X in place of the fret number.', when: isTuned }),
      number(8, 'From string', {
        id: 'f-tab-from',
        help: 'Puts the note on this string or a lower one, where it could be played higher up.',
        when: isTuned,
        note: (v) => (v === 0 ? 'the highest that has it' : '1 is the top one'),
      }),
      ...only(
        isTablature,
        {
          kind: 'toggle',
          id: 'f-tab-paren',
          label: 'In ( )',
          get: tabParenthesised,
          set: (on, p) => [[12, (whole(p(12)) % 100) + (on ? 100 : 0)]],
        },
        toggle('f-tab-clear', 20, 'Covers the line', 1, { help: 'Leaves the string’s line out behind the number.' }),
        fontSetting(
          'f-tab-font',
          'Font',
          'Helvetica-Bold',
          (p) => (whole(p(12)) % 100 === 0 ? DEFAULT_FONT : whole(p(12)) % 100),
          (font, p) => [[12, (tabParenthesised(p) ? 100 : 0) + (font === DEFAULT_FONT ? 0 : font)]],
          { without: [0, MUSIC_FONT] },
        ),
        number(14, 'Moved up', { id: 'f-tab-up', step: 0.1, note: steps }),
        number(13, 'Rotation', { id: 'f-tab-rotation', help: ROTATION_HELP, note: degrees }),
      ),
    ],
  },
  {
    title: 'Strings retuned',
    folded: true,
    settings: only(
      isTuned,
      pair('Tuned', retuned(1), retuned(2)),
      pair('Then', retuned(3), retuned(4)),
      pair('And', retuned(5), retuned(6)),
      number(19, 'All strings', { id: 'f-tab-all', when: (p) => p(19) < 100, set: (v) => [[19, Math.min(99, v)]], note: () => 'half steps' }),
      {
        kind: 'toggle',
        id: 'f-tab-low',
        label: 'Strings 7 and 8',
        help: 'Retunes strings 7 and 8 as strings 5 and 6.',
        get: (p) => p(19) >= 100,
        set: (on) => [[19, on ? 100 : 0]],
      },
    ),
  },
  {
    title: 'Rhythm',
    settings: [
      NOTE_VALUE,
      NOTE_DOTS,
      tupletSetting(noteDots),
      durationSetting(noteDots),
      number(9, 'Tails', {
        id: 'f-tails',
        help: 'The tails on the stem; none for beamed notes.',
        when: hasHead,
        get: (p) => digit(p(9), 1),
        set: (v, p) => [[9, withDigit(p(9), 1, clamp(Math.round(v), 0, 9))]],
        note: (v) => (v === 0 ? 'none' : null),
      }),
      smallSize('Cue size', 'Draws the note smaller; grace notes are cue size too.'),
      SLASHED,
    ],
  },
  {
    title: 'Mark',
    settings: [
      { ...MARK, when: hasHead },
      {
        kind: 'toggle',
        id: 'f-mark-side',
        label: 'On stem side',
        help: 'Puts the mark at the end of the stem instead of at the head.',
        when: hasPlacedMark,
        get: (p) => p(11) < 0,
        set: (on, p) => [[11, on ? -Math.abs(p(11)) : Math.abs(p(11))]],
      },
      pair(
        'Shift',
        number(13, 'right', { step: 0.5 }),
        number(14, 'up', {
          step: 0.5,
          get: markLift,
          set: (v, p) => [
            [14, v],
            [11, (p(11) < 0 ? -1 : 1) * markOf(p)],
          ],
        }),
        { help: 'Moves the mark from its default place, in steps; right 99 centres it on the stem.', when: hasPlacedMark },
      ),
      pair(
        'Line',
        number(13, 'from', { id: 'f-heavy-from', step: 0.5, note: (v) => (v === 0 ? 'at the head' : null) }),
        number(14, 'to', { id: 'f-heavy-to', step: 0.5, note: (v) => (v === 0 ? '10' : null) }),
        { help: 'Where the heavy line starts and ends, as far right of the note.', when: (p) => hasMark(p) && markOf(p) === HEAVY_LINE },
      ),
      defaulted(18, 'Mark size', 'default', { when: hasPlacedMark }),
    ],
  },
  placement(
    number(10, 'Offset', {
      step: 0.5,
      help: 'Moves the head sideways without changing its position for Lineup and Justify, for seconds in chords and for voices: 10 one head width right, 20 left; −9.9 to 9.9 in steps.',
      note: (v) => (v === 10 ? 'one head width right' : v === 20 ? 'one head width left' : v === 110 ? 'right, with the accidental' : null),
    }),
    { ...onStaff(12), when: hasHead },
    defaulted(15, 'Size', 'normal (1)'),
    defaulted(20, 'Width', 'normal (1)', { when: hasHead }),
  ),
  {
    title: 'Accidental, dots and stem',
    folded: true,
    settings: [
      ...only(
        hasAccidental,
        decimalShift(5, 'Accidental moved', -1, { id: 'f-accidental-shift', help: 'Moves the accidental right, or left for less than 0.', note: steps }),
        defaulted(29, 'Accidental size', 'normal (1)'),
        pixels(28, 'Accidental width'),
      ),
      ...only(
        hasDots,
        digitToggle('f-dot-below', 9, 100, 'Dots below line', { help: 'At a note on a line, dots in the space below it instead of above, for the lower voice.' }),
        digitToggle('f-dot-far', 9, 1000, 'Dots clear of a second', { help: 'Moves the dots right by a head width, past a head on the other side of the stem.' }),
        decimalShift(9, 'Dots moved right', 1, { id: 'f-dot-right', note: steps }),
        number(19, 'Dots moved up', { step: 0.5, note: steps }),
        defaulted(31, 'Dot size', 'normal (1)'),
      ),
      ...only(
        (p) => hasStem(p) && !isNamed(p),
        number(17, 'Stem starts', {
          id: 'f-stem-start',
          step: 0.1,
          help: 'How far from the head’s middle the stem starts, in scale steps.',
          get: stemStart,
          set: (v, p) => stemSource(v, stemWidth(p)),
          note: (v) => (v === 0 ? 'at the head' : 'steps'),
        }),
        pixels(17, 'Stem width', 'normal', { id: 'f-stem-width', get: stemWidth, set: (v, p) => stemSource(stemStart(p), Math.max(0, Math.round(v))) }),
      ),
    ],
  },
  {
    title: 'Ledger lines',
    folded: true,
    settings: only(
      hasHead,
      {
        kind: 'choice',
        id: 'f-ledger',
        label: 'Lines',
        options: [
          { value: 0, label: 'As the note needs' },
          { value: LEDGER_NONE, label: 'None' },
          { value: LEDGER_UP, label: 'From the note up' },
          { value: 4, label: 'From the note down' },
          { value: 2, label: 'From the step above, up' },
          { value: 3, label: 'From the step below, down' },
        ],
        get: ledgerFrom,
        set: (from, p) => [[30, from > 0 ? from * 10 + (p(30) > 0 ? ledgerCount(p) : 1) : from]],
      },
      number(30, 'How many', { id: 'f-ledger-count', when: (p) => p(30) > 0, get: ledgerCount, set: (v, p) => [[30, ledgerFrom(p) * 10 + clamp(Math.round(v), 0, 9)]] }),
      number(16, 'Line width', { help: 'Print pixels (1/600 inch) wider than normal; 99 for the width of the staff lines.', note: (v) => (v === 0 ? 'normal' : v === 99 ? 'as the staff lines' : 'pixels') }),
      toggle('f-ledger-colour', 27, 'In the note’s colour', 1, { get: (p) => p(27) !== 0 }),
      number(12, 'Staff lines', {
        id: 'f-ledger-staff',
        help: 'How many lines the staff has, for notes above a staff of more or fewer than five.',
        get: (p) => Math.trunc(whole(p(12)) / 100),
        set: (v, p) => [[12, Math.max(0, Math.round(v)) * 100 + (whole(p(12)) % 100)]],
        note: (v) => (v === 0 ? 'five' : null),
      }),
    ),
  },
  COLOURS,
];

// ---------------------------------------------------------------------------
// Rests (code 2)

const REST_TYPES: [number, string][] = [
  ...VALUES.slice(0, 3).map((v): [number, string] => [v.rest, v.name]),
  ...VALUES.slice(3).map((v): [number, string] => [v.rest, v.name]),
  [6, '256th'],
  [-4, 'Repeat-bar sign'],
  [-44, 'Two-bar repeat'],
  [-5, 'Bar rest (stretched)'],
  [-6, 'Two-bar rest'],
  [-7, 'Four-bar rest'],
  ...Array.from({ length: 9 }, (_, i): [number, string] => [-11 - i, `Bar rest, ${i + 1} bar${i ? 's' : ''} (European)`]),
];

/** The rest type of P5, without the hundred of parentheses. */
const restType = (p: P) => (Math.abs(p(5)) >= 100 ? Math.trunc(p(5)) % 100 : Math.trunc(p(5)));
/** How many dots the rest has. */
const restDots = (p: P) => (p(6) > 0 && p(6) < 4 ? whole(p(6)) : 0);
/** The note value whose rest it is; null for the other types. */
const restValue = (p: P) => VALUES.find((v) => v.rest === restType(p)) ?? null;
/** The European bar rests, made of several symbols. */
const isBuiltRest = (p: P) => restType(p) <= -11 && restType(p) >= -19;
/** Whether the rest is there but not drawn. */
const isInvisibleRest = (p: P) => p(6) === -1;
const STRETCHED = -5;
/** The screen's centring line, from P6 = 5 on. */
const FIRST_CENTRING_LINE = 5;

const REST_SECTIONS: Section[] = [
  {
    title: 'Rest',
    settings: [
      {
        kind: 'choice',
        id: 'f-rest',
        label: 'Rest',
        help: 'The rest symbol. For note values the duration follows, keeping dots and tuplet; a whole rest for a full bar may need the bar’s length as its duration.',
        options: REST_TYPES.map(([value, label]) => ({ value, label })),
        get: restType,
        set: (type, p) => {
          const parens = Math.abs(p(5)) >= 100 ? (type < 0 ? -100 : 100) : 0;
          const changes: Change[] = [[5, type + parens]];
          const value = VALUES.find((v) => v.rest === type);
          if (value) {
            const tuplet = rhythmOf(p(7), restDots(p))?.tuplet ?? 1;
            changes.push([7, value.quarters * DOT_FACTOR[restDots(p)]! * tuplet]);
          }
          return changes;
        },
        other: (p) => `Type ${restType(p)}`,
      },
      {
        kind: 'choice',
        id: 'f-dots',
        label: 'Dots',
        buttons: true,
        when: (p) => p(6) >= 0 && p(6) < 4 && restValue(p) !== null,
        options: DOTS,
        get: restDots,
        set: (dots, p) => [
          [6, dots === 0 ? 0 : tidy(dots + decimals(p(6)))],
          [7, (p(7) / DOT_FACTOR[restDots(p)]!) * DOT_FACTOR[dots]!],
        ],
      },
      { ...tupletSetting(restDots), when: (p) => restValue(p) !== null && p(7) > 0 && rhythmOf(p(7), restDots(p)) !== null },
      durationSetting(restDots),
      toggle('f-invisible', 6, 'Invisible', -1, {
        help: 'Takes up its space but is not printed; grey on the screen.',
      }),
      {
        kind: 'toggle',
        id: 'f-rest-paren',
        label: 'Parenthesised',
        get: (p) => Math.abs(p(5)) >= 100,
        set: (on, p) => [[5, on ? restType(p) + (restType(p) < 0 ? -100 : 100) : restType(p)]],
      },
      {
        kind: 'toggle',
        id: 'f-centred',
        label: 'Centred in bar',
        help: 'Centres a whole rest or longer between its barlines (CW).',
        when: (p) => restType(p) <= -2 && restType(p) !== STRETCHED,
        get: (p) => p(9) !== 0,
        set: (on) => [[9, on ? -1 : 0]],
      },
      number(9, 'Drawn at', {
        id: 'f-drawn-at',
        step: 0.5,
        help: 'The horizontal position the rest is drawn at, whatever its own; −1 for the middle of its bar.',
        when: (p) => restType(p) <= -2 && restType(p) !== STRETCHED && p(9) !== 0,
        note: (v) => (v === -1 ? 'the middle of the bar' : null),
      }),
      number(9, 'Right end', { step: 0.5, help: 'Where the stretched bar rest ends.', when: (p) => restType(p) === STRETCHED }),
      defaulted(6, 'Spacing', 'normal (1)', {
        id: 'f-rest-spacing',
        help: 'Space between the signs the rest is made of.',
        when: (p) => isBuiltRest(p) && !isInvisibleRest(p),
      }),
    ],
  },
  {
    title: 'Above the rest',
    settings: [
      {
        kind: 'choice',
        id: 'f-over',
        label: 'Shows',
        options: [
          { value: 0, label: 'Nothing' },
          { value: -1, label: 'Fermata' },
          { value: -2, label: 'Fermata below' },
          { value: -3, label: 'G.P.' },
          { value: 1, label: 'Number' },
        ],
        get: (p) => (p(8) > 0 ? 1 : p(8)),
        set: (v, p) => [[8, v === 1 ? Math.max(1, p(8)) : v]],
        other: (p) => `Other (${p(8)})`,
      },
      number(8, 'Number', { help: 'The number over a multi-bar rest.', when: (p) => p(8) > 0 }),
      number(11, 'Height', { step: 0.5, when: (p) => p(8) !== 0 }),
      defaulted(12, 'Size', 'default', { when: (p) => p(8) !== 0 }),
      number(16, 'Moved right', { step: 0.5, when: (p) => p(8) !== 0 }),
      { ...digitFont(14), when: (p) => p(8) > 0 },
      defaulted(20, 'Digit spacing', 'normal (1)', { when: (p) => p(8) > 0 }),
    ],
  },
  placement(
    levelSetting('Level', { note: (v) => (v === 0 ? 'default' : null) }),
    number(10, 'Offset', { step: 0.5, help: 'Moves the rest sideways without changing its position for Lineup and Justify, for several voices on a staff.' }),
    onStaff(17),
    smallSize('Cue size', 'Draws the rest smaller.'),
    defaulted(15, 'Size', 'normal (1)'),
  ),
  {
    title: 'More',
    folded: true,
    settings: [
      number(6, 'Dots moved right', {
        id: 'f-dot-right',
        step: 0.5,
        when: (p) => restDots(p) > 0,
        get: (p) => tidy(decimals(p(6)) * 10),
        set: (v, p) => [[6, tidy(whole(p(6)) + clamp(v, 0, 9.9) / 10)]],
        note: steps,
      }),
      toggle('f-no-ledger', 30, 'No ledger line', -1, {
        help: 'Leaves out the ledger line of a whole or half rest off the staff.',
        when: (p) => restType(p) === -2 || restType(p) === -1,
        get: (p) => p(30) < 0,
      }),
      number(6, 'Centring line', {
        id: 'f-centring-line',
        step: 5,
        help: 'A line above the rest, on the screen only, that reaches this far to either side, to see whether it is centred.',
        when: (p) => restDots(p) === 0 && !isInvisibleRest(p) && !isBuiltRest(p),
        get: (p) => (p(6) >= FIRST_CENTRING_LINE ? p(6) : 0),
        set: (v) => [[6, v <= 0 ? 0 : Math.max(FIRST_CENTRING_LINE, v)]],
        note: (v) => (v === 0 ? 'none' : null),
      }),
      number(13, 'Cue from', { help: 'The ID of the instrument whose notes the part extractor puts here as cues.', note: (v) => (v === 0 ? 'none' : 'instrument') }),
    ],
  },
  COLOURS,
];

// ---------------------------------------------------------------------------
// Clefs (code 3)

const CLEF_TYPES: [number, string][] = [
  [0, 'Treble'],
  [1, 'Bass'],
  [2, 'Alto'],
  [3, 'Tenor'],
  [4, 'Percussion'],
  [0.8, 'Treble, 8 below'],
  [0.88, 'Treble, 8 above'],
  [0.15, 'Treble, 15 above'],
  [1.8, 'Bass, 8 below'],
  [44, 'Tablature, 4 lines'],
  [55, 'Tablature, 5 lines'],
  [66, 'Tablature, 6 lines'],
];
/** Whether P5 is a library symbol rather than one of the clefs. */
const isClefSymbol = (p: P) => p(5) >= 5 && !CLEF_TYPES.some(([v]) => v === p(5));

const CLEF_SECTIONS: Section[] = [
  {
    title: 'Clef',
    settings: [
      choice('f-clef', 5, 'Clef', [...CLEF_TYPES, [ROUND_SYMBOL, 'Library symbol']], {
        get: (p) => (isClefSymbol(p) ? ROUND_SYMBOL : p(5)),
        other: (p) => `Type ${p(5)}`,
      }),
      number(5, 'Symbol', {
        help: 'The library symbol drawn as the clef, by its number; Choose shows them all.',
        pick: 'symbol',
        when: isClefSymbol,
        note: (v, _p, ctx) => ctx.symbolName(v),
      }),
      smallSize('Small', 'A smaller clef, as for a clef change within the line.'),
      levelSetting('Level', {
        help: 'Moves the clef up or down in scale steps: a bass clef at -2 is a baritone clef, an alto clef at -4 a soprano clef.',
        note: (v) => (v === 0 ? 'normal' : null),
      }),
      defaulted(6, 'Size', 'normal (1)'),
      defaulted(7, 'Height', 'as size'),
      pixels(10, 'Thickness'),
    ],
  },
  placement(OFFSET),
  COLOURS,
];

// ---------------------------------------------------------------------------
// Lines and hairpins (code 4)

const HAIRPIN = 999;
const CRESCENDO = 1000;
const DECRESCENDO = 1001;
const DOTTED = -4;
const VERTICAL = -5;
const SAWTOOTH = -3;
const MULTIPOINT = 100;
/** Whether the item is a hairpin. */
const isHairpin = (p: P) => p(5) === HAIRPIN;
/** Whether a line is dashed or dotted. */
const isDashed = (p: P) => !isHairpin(p) && ((p(7) >= 1 && p(7) < MULTIPOINT) || p(7) === DOTTED);
/** Whether a line is wavy or a sawtooth. */
const isWavy = (p: P) => !isHairpin(p) && p(7) < 0 && p(7) !== DOTTED && p(7) !== VERTICAL;
/** Whether a line goes through points of its own. */
const isMultipoint = (p: P) => !isHairpin(p) && p(7) >= MULTIPOINT;
/** Whether a line is one plain stroke. */
const isStraight = (p: P) => !isHairpin(p) && (p(7) === 0 || p(7) === VERTICAL);
/** Whether a hairpin is dashed. */
const isDashedHairpin = (p: P) => isHairpin(p) && p(11) === 1;
/** Wavy lines and dashes run up from P4 to P5 when they have no right end of their own. */
const isUpright = (p: P) => p(6) === 0 || p(6) === p(3);

const LINE_TYPES: [number, string][] = [
  [0, 'Line'],
  [1, 'Dashed'],
  [DOTTED, 'Dotted'],
  [-1, 'Wavy, heavy'],
  [-2, 'Wavy, thin'],
  [SAWTOOTH, 'Sawtooth'],
  [VERTICAL, 'Vertical'],
  [MULTIPOINT, 'Through points'],
  [CRESCENDO, 'Crescendo hairpin'],
  [DECRESCENDO, 'Decrescendo hairpin'],
];

/** The type of LINE_TYPES that a line or hairpin has. */
function lineType(p: P): number {
  if (isHairpin(p)) return p(7) >= 0 ? CRESCENDO : DECRESCENDO;
  if (isMultipoint(p)) return MULTIPOINT;
  return isDashed(p) && p(7) !== DOTTED ? 1 : p(7);
}

/** Straight lines and solid hairpins turn by P9 where it is set, by P13 otherwise. */
const turnsByP9 = (p: P) => (isStraight(p) || (isHairpin(p) && p(11) !== 1)) && Math.trunc(p(9)) !== 0;
/** The rotation in force, in degrees. */
const lineRotation = (p: P) => (turnsByP9(p) ? p(9) : p(13));

/** A new type of line; what P8 to P21 say of the old one and would misread for the new one is cleared, the rotation kept. */
function setLineType(type: number, p: P): Change[] {
  const old = lineType(p);
  if (type === old) return [];
  const hairpin = type === CRESCENDO || type === DECRESCENDO;
  const changes: Change[] = [];
  if (hairpin) {
    const open = isHairpin(p) && p(7) !== 0 && p(7) !== -1 ? Math.abs(p(7)) : 0;
    const p7 = open === 0 ? (type === CRESCENDO ? 0 : -1) : type === CRESCENDO ? open : -open;
    changes.push([5, HAIRPIN], [7, p7]);
    if (isHairpin(p)) return changes;
  } else {
    if (isHairpin(p)) changes.push([5, p(4)]);
    changes.push([7, type]);
  }
  if (isMultipoint(p) || type === MULTIPOINT) {
    const rotation = isMultipoint(p) ? p(20) : lineRotation(p);
    return [...changes, ...cleared(8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21), [type === MULTIPOINT ? 20 : 13, rotation]];
  }
  const dashes = (t: number) => t === 1 || t === DOTTED;
  const marked = (t: number) => dashes(t) || t === 0 || t === VERTICAL;
  const waves = (t: number) => t === -1 || t === -2 || t === SAWTOOTH;
  if (!(dashes(type) && dashes(old)) && !(waves(type) && waves(old))) changes.push(...cleared(8, 9), [13, lineRotation(p)]);
  if (!(marked(type) && marked(old)) && !(waves(type) && waves(old))) changes.push(...cleared(11, 12, 14, 15));
  return changes;
}

/** The default opening of a hairpin, in scale steps (P7 = 0 or -1). */
const OPENING = 2.3;

/** Bracket (up to 100 steps, negative downward; from 200 downward) or arrow (100 + spread) at a line's end. */
const NO_MARK = 0;
const BRACKET_UP = 1;
const BRACKET_DOWN = 2;
const ARROW = 3;

/** The mark that P11 or P12 of a line puts at an end. */
function endMark(v: number): number {
  if (v === 0) return NO_MARK;
  if (v > 0 && v <= 100) return BRACKET_UP;
  if (v > 100 && v < 200) return ARROW;
  return BRACKET_DOWN;
}

/** The size in that number, without what its mark adds to it. */
function endMarkSize(v: number): number {
  switch (endMark(v)) {
    case BRACKET_UP:
      return v;
    case ARROW:
      return tidy(v - 100);
    case BRACKET_DOWN:
      return v < 0 ? -v : tidy(v - 200);
    default:
      return 0;
  }
}

/** The number for a mark of size `size`, 2 where that is 0. */
function endMarkValue(mark: number, size: number): number {
  const s = Math.abs(size) || 2;
  return mark === BRACKET_UP ? s : mark === ARROW ? 100 + s : mark === BRACKET_DOWN ? -s : 0;
}

/** What stands at an end of a line, and how large it is. */
function endMarkSettings(n: number, label: string, when: (p: P) => boolean): Setting[] {
  return [
    {
      kind: 'choice',
      id: `f-mark-${n}`,
      label,
      when,
      options: [
        { value: NO_MARK, label: 'Nothing' },
        { value: BRACKET_UP, label: 'Bracket up' },
        { value: BRACKET_DOWN, label: 'Bracket down' },
        { value: ARROW, label: 'Arrow' },
      ],
      get: (p) => endMark(p(n)),
      set: (mark, p) => [[n, endMarkValue(mark, endMarkSize(p(n)))]],
    },
    number(n, `${label}, length`, {
      id: `f-mark-size-${n}`,
      step: 0.5,
      when: (p) => when(p) && p(n) !== 0,
      get: (p) => endMarkSize(p(n)),
      set: (s, p) => [[n, endMarkValue(endMark(p(n)), s)]],
      note: steps,
    }),
  ];
}

/** The inner points of a line through points: P8 and P9 … P16 and P17, up to the first without a position. */
const POINTS: PairSetting[] = Array.from({ length: 5 }, (_, i) => {
  const n = 8 + 2 * i;
  return pair(`Point ${i + 1}`, number(n, 'position', { step: 0.5, note: (v) => (v === 0 ? 'none' : null) }), number(n + 1, 'level'), {
    help: 'Horizontal position and level of a point the line runs through; position 0 ends them.',
    when: (p) => isMultipoint(p) && Array.from({ length: i }, (_, k) => p(8 + 2 * k)).every((x) => x !== 0),
  });
});

const LINE_SECTIONS: Section[] = [
  {
    title: 'Line',
    settings: [
      {
        kind: 'choice',
        id: 'f-line',
        label: 'Type',
        options: LINE_TYPES.map(([value, label]) => ({ value, label })),
        get: lineType,
        set: setLineType,
        other: (p) => `Type ${p(7)}`,
      },
      number(7, 'Opening', {
        id: 'f-opening',
        step: 0.1,
        help: 'How far the hairpin opens, in scale steps.',
        when: isHairpin,
        get: (p) => (p(7) === 0 || p(7) === -1 ? OPENING : Math.abs(p(7))),
        set: (v, p) => {
          const crescendo = p(7) >= 0;
          if (near(v, OPENING)) return [[7, crescendo ? 0 : -1]];
          return [[7, crescendo ? v : -v]];
        },
        note: steps,
      }),
      toggle('f-hairpin-dashed', 11, 'Dashed', 1, { when: isHairpin, set: (on, p) => [[11, on ? 1 : 0], ...cleared(8, 9), [13, lineRotation(p)]] }),
      pair('Dashes', defaulted(8, 'length', 'default'), defaulted(9, 'space', 'default'), {
        help: 'Length of each dash (or dot size) and the space between them.',
        when: (p) => isDashed(p) || isDashedHairpin(p),
      }),
      pair('Waves', defaulted(8, 'length', 'normal (1)', { id: 'f-wave-length' }), defaulted(9, 'height', 'as length', { id: 'f-wave-height' }), {
        help: 'Size of each wave or tooth.',
        when: isWavy,
      }),
      defaulted(11, 'Tooth width', 'a thin line', { id: 'f-tooth-width', help: 'Fills every second side of the teeth as a band this wide.', when: (p) => isWavy(p) && p(7) === SAWTOOTH }),
      defaulted(10, 'Thickness', 'normal', { when: (p) => !isMultipoint(p) }),
      pixels(21, 'Thickness', 'normal', { when: isMultipoint }),
      number(13, 'Rotation', {
        help: 'Turns the line, in degrees clockwise (-90 makes a horizontal line vertical).',
        when: (p) => !isMultipoint(p) && !(isWavy(p) && isUpright(p)),
        get: lineRotation,
        set: (v, p) => [[13, v], ...(turnsByP9(p) ? cleared(9) : [])],
        note: degrees,
      }),
      number(20, 'Rotation', { help: ROTATION_HELP, when: isMultipoint, note: degrees }),
      pair('Scale', defaulted(18, 'across', '1'), defaulted(19, 'up', 'as across'), { help: 'Stretches the line from its start.', when: isMultipoint }),
    ],
  },
  {
    title: 'Ends',
    settings: [
      pair('Start', number(3, 'position', { step: 0.5 }), number(4, 'level'), { help: 'Horizontal position and level of the left end.' }),
      ...POINTS,
      pair('End', number(6, 'position', { step: 0.5 }), number(5, 'level'), { help: 'Horizontal position and level of the right end.', when: (p) => !isHairpin(p) }),
      number(6, 'End', { step: 0.5, help: 'Horizontal position of the right end.', when: isHairpin }),
      ...endMarkSettings(11, 'At start', isStraight),
      ...endMarkSettings(12, 'At end', (p) => isStraight(p) || (isDashed(p) && p(7) !== DOTTED)),
      choice('f-wave-arrow', 12, 'Arrow', [[0, 'None'], [1, 'At the end'], [-1, 'At the bottom']], {
        help: 'An arrow on the wavy line; an upright one can have it at the bottom.',
        when: (p) => isWavy(p) && p(7) !== SAWTOOTH,
        get: (p) => (isUpright(p) ? Math.sign(Math.trunc(p(12))) : Math.trunc(p(12)) !== 0 ? 1 : 0),
      }),
      pair('Visible part', percent(14, 'from', 'the start'), percent(15, 'to', 'the end'), {
        help: 'Draws only part of the hairpin, as where it is broken between two systems.',
        when: (p) => isHairpin(p) && !isDashedHairpin(p),
      }),
      endShifts((p) => !isMultipoint(p)),
    ],
  },
  { title: 'Placement', settings: [STAFF, number(15, 'Offset', { id: 'f-line-offset', step: 0.5, when: (p) => !isHairpin(p) && (p(7) === VERTICAL || (isWavy(p) && isUpright(p))) })] },
  COLOURS,
];

// ---------------------------------------------------------------------------
// Slurs, ties, tuplet brackets and endings (code 5)

const SLUR = 0;
const TUPLET_BRACKET = 3;
const LATER_ENDING = 4;
/** What P8 makes of the item: SLUR, 1 or 2 a 1st or 2nd ending, TUPLET_BRACKET, or LATER_ENDING. */
const slurKind = (p: P) => {
  const p8 = Math.trunc(p(8));
  return p8 >= 1 && p8 <= 9 ? Math.min(p8, LATER_ENDING) : SLUR;
};
/** Whether it is a slur or tie. */
const isSlur = (p: P) => slurKind(p) === SLUR;
/** Whether it is a tuplet bracket. */
const isBracket = (p: P) => slurKind(p) === TUPLET_BRACKET;
/** Whether it is an ending. */
const isEnding = (p: P) => !isSlur(p) && !isBracket(p);
/** Slurs, brackets and endings read P9 to P19 each in their own way. */
const slurFamily = (kind: number) => (kind === SLUR || kind === TUPLET_BRACKET ? kind : LATER_ENDING);

/** Where a slur's ends sit at their notes, by P8 from 0 to -9 (10 to 19 are the same), 98 and 99. */
const SLUR_ENDS: [number, string][] = [
  [0, 'Left edge of both heads'],
  [-1, 'Middle of both heads'],
  [-2, 'Tie, between the heads'],
  [-3, 'Tie, from after a dot'],
  [98, 'Tie, close to the heads'],
  [99, 'Tie, closer to the heads'],
  [-4, 'Right of the first, right of the second'],
  [-5, 'Middle of the first, right of the second'],
  [-6, 'Right of the first, middle of the second'],
  [-7, 'Middle of the first, left of the second'],
  [-8, 'Left of the first, middle of the second'],
  [-9, 'Left of the first, right of the second'],
];
/** A fraction in P8 moves both ends towards each other, by this many head widths a unit. */
const ENDS_TYPED = 1;
const HEADS_PER_P8 = 2;
/** Whether a slur's ends are moved by a fraction in P8. */
const slurEndsTyped = (p: P) => isSlur(p) && Math.trunc(p(8)) === 0 && p(8) !== 0;
/** Where a slur's ends sit, a value of SLUR_ENDS or ENDS_TYPED. */
const slurEnds = (p: P) => (slurEndsTyped(p) ? ENDS_TYPED : p(8) >= 10 && p(8) < 20 ? 0 - (Math.trunc(p(8)) - 10) : Math.trunc(p(8)));

const TRIANGLE = 99;
/** Whether the item is drawn as a triangle. */
const isTriangle = (p: P) => Math.trunc(p(9)) === TRIANGLE;

/** The number in a slur (P16); 1 there means shifted ends, a negative one leaves the curve whole. */
const slurNumber = (p: P) => (isSlur(p) && !endsShifted(p) && Math.abs(p(16)) < 1000 ? Math.trunc(p(16)) : 0);

/** The number of a bracket whose P9 gives none. */
const TRIPLET = 3;

/** P11 of a bracket: where its number is; P9 ≤ -2 leaves a gap of that size without one. */
const IN_THE_GAP = 0;
const NO_NUMBER = 3;
const EMPTY_GAP = 4;
/** Where a bracket's number is: IN_THE_GAP up to NO_NUMBER, or EMPTY_GAP. */
const bracketNumber = (p: P) => (Math.trunc(p(9)) <= -2 ? EMPTY_GAP : Math.min(NO_NUMBER, whole(p(11))));

/** Which hooks P13 leaves out (1 left, 2 right, 3 both; P9 = -1 the left one too); its decimals move an ending's full stop. */
const LEFT_HOOK = 1;
const RIGHT_HOOK = 2;
/** The hooks left out, LEFT_HOOK and RIGHT_HOOK together 3. */
const hooksOut = (p: P) => (whole(p(13)) & 3) | (Math.trunc(p(9)) === -1 && p(8) !== 2 ? LEFT_HOOK : 0);
/** The hook at `side` of a bracket or ending, shown where `when` holds. */
function hook(side: number, id: string, label: string, when: (p: P) => boolean): ToggleSetting {
  return {
    kind: 'toggle',
    id,
    label,
    when,
    get: (p) => (hooksOut(p) & side) === 0,
    set: (on, p) => [[13, (on ? hooksOut(p) & ~side : hooksOut(p) | side) + decimals(p(13))], ...(Math.trunc(p(9)) === -1 ? cleared(9) : [])],
  };
}

/** A letter as numbers keep it beside their digits: 1–26 A–Z, 101–126 a–z. */
const letterOf = (v: number) => (v <= 0 ? '' : v > 100 ? String.fromCharCode(v - 4) : String.fromCharCode(v + 64));
/** The number that `letterOf` reads as `letter`, 0 for none. */
const letterCode = (letter: string) => (letter === '' ? 0 : letter >= 'a' ? letter.charCodeAt(0) + 4 : letter.charCodeAt(0) - 64);

/** Whether an ending draws its number. */
const endingShowsNumber = (p: P) => isEnding(p) && Math.trunc(p(9)) >= 0 && Math.trunc(p(12)) >= 0;
/** The number of an ending: P9, or else its kind. */
const endingNumber = (p: P) => (p(9) > 0 ? Math.trunc(p(9)) : Math.trunc(p(8)));
/** Whether a tuplet bracket draws its number. */
const hasBracketNumber = (p: P) => isBracket(p) && bracketNumber(p) < NO_NUMBER;
/** Whether the item draws a number at all. */
const hasSlurNumber = (p: P) => slurNumber(p) !== 0 || hasBracketNumber(p) || endingShowsNumber(p);

const SLUR_SECTIONS: Section[] = [
  {
    title: 'Curve',
    settings: [
      {
        kind: 'choice',
        id: 'f-slur',
        label: 'Type',
        options: [
          { value: SLUR, label: 'Slur or tie' },
          { value: TUPLET_BRACKET, label: 'Tuplet bracket' },
          { value: 1, label: '1st ending' },
          { value: 2, label: '2nd ending' },
          { value: LATER_ENDING, label: 'Later ending' },
        ],
        get: slurKind,
        set: (kind, p) => {
          return [[8, kind], ...(slurFamily(kind) === slurFamily(slurKind(p)) ? cleared(9) : cleared(9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19))];
        },
      },
      number(7, 'Curvature', {
        step: 0.5,
        help: 'How high the curve rises, in scale steps; negative curves down. Flip turns it over.',
        when: isSlur,
        note: (v) => (v === 0 ? 'default' : v < 0 ? 'steps, curving down' : 'steps, curving up'),
      }),
      number(7, 'Height', { id: 'f-bracket-height', step: 0.5, help: 'Height of the bracket’s ends, in scale steps.', when: (p) => !isSlur(p) }),
      number(9, 'Number', {
        id: 'f-tuplet-number',
        when: hasBracketNumber,
        help: 'The tuplet number.',
        get: (p) => (p(9) > 0 ? p(9) : TRIPLET),
        // -1 is a triplet too, one without its left hook.
        set: (v, p) => [[9, v <= 0 || v === TRIPLET ? 0 : v], ...(p(9) === -1 ? ([[13, hooksOut(p)]] as Change[]) : [])],
      }),
      {
        kind: 'choice',
        id: 'f-bracket-number',
        label: 'Number is',
        help: 'Where the number stands: in a gap of the line, inside the bracket, outside, or nowhere, the line closed or with a gap.',
        when: isBracket,
        options: [
          { value: IN_THE_GAP, label: 'In the line' },
          { value: 1, label: 'Inside' },
          { value: 2, label: 'Outside' },
          { value: NO_NUMBER, label: 'Not shown' },
          { value: EMPTY_GAP, label: 'Not shown, with a gap' },
        ],
        get: bracketNumber,
        set: (where, p) =>
          where === EMPTY_GAP
            ? [
                [9, -4],
                [11, 0],
              ]
            : [[11, where], ...(bracketNumber(p) === EMPTY_GAP ? cleared(9) : [])],
      },
      number(9, 'Gap', {
        id: 'f-gap',
        help: 'Size of the gap in the bracket’s line.',
        when: (p) => isBracket(p) && bracketNumber(p) === EMPTY_GAP,
        get: (p) => -p(9),
        set: (v) => [[9, -Math.max(2, Math.abs(v))]],
      }),
      {
        kind: 'text',
        id: 'f-ending-number',
        label: 'Number',
        placeholder: 'e.g. 2 or 2a',
        help: 'The ending’s number, with a letter after it if need be.',
        when: endingShowsNumber,
        show: (p) => `${endingNumber(p)}${endsShifted(p) ? '' : letterOf(Math.trunc(p(17)))}`,
        parse: (text, p) => {
          const match = /^\s*(\d{1,3})\s*([A-Za-z]?)\s*\.?\s*$/.exec(text);
          if (!match || (endsShifted(p) && match[2])) return null;
          const n = Number(match[1]);
          return [[9, n === Math.trunc(p(8)) ? 0 : n], ...(endsShifted(p) ? [] : ([[17, letterCode(match[2]!)]] as Change[]))];
        },
        step: (delta, p) => [[9, Math.max(1, endingNumber(p) + delta)]],
      },
      {
        kind: 'toggle',
        id: 'f-ending-shown',
        label: 'Number shown',
        when: isEnding,
        get: endingShowsNumber,
        set: (on, p) => (on ? [[9, Math.max(0, p(9))], [12, Math.max(0, p(12))], [13, Math.max(p(13), hooksOut(p))]] : [[12, -1]]),
      },
      {
        kind: 'choice',
        id: 'f-slur-line',
        label: 'Line',
        buttons: true,
        when: isSlur,
        options: [
          { value: 0, label: 'Solid' },
          { value: 1, label: 'Dashed' },
          { value: -1, label: 'Dotted' },
        ],
        get: (p) => Math.sign(p(11)),
        set: (v, p) => [[11, v * (Math.abs(p(11)) || 1)]],
      },
      number(11, 'Dashes', {
        id: 'f-slur-dashes',
        help: 'How many dashes or dots; 1 picks a number to suit the length.',
        when: (p) => isSlur(p) && p(11) !== 0,
        get: (p) => Math.abs(p(11)),
        set: (v, p) => [[11, Math.sign(p(11)) * Math.max(1, Math.abs(v))]],
        note: (v) => (v === 1 ? 'to suit the length' : null),
      }),
      {
        kind: 'choice',
        id: 'f-slur-shape',
        label: 'Shape',
        help: 'All of the slur, one half of it, as at the end of a system, or a slur that turns over in the middle.',
        when: (p) => isSlur(p) && !isTriangle(p),
        options: [
          { value: 0, label: 'Whole' },
          { value: 1, label: 'Left half' },
          { value: 2, label: 'Right half' },
          { value: -1, label: 'S-shaped' },
        ],
        get: (p) => Math.sign(Math.trunc(p(12))) * Math.min(2, whole(p(12))) || 0,
        set: (v) => [[12, v]],
      },
      defaulted(13, 'Thickness', 'default (0.75)', { when: isSlur }),
      hook(LEFT_HOOK, 'f-hook-left', 'Left hook', (p) => !isSlur(p)),
      hook(RIGHT_HOOK, 'f-hook-right', 'Right hook', (p) => isBracket(p) || Math.trunc(p(8)) === 1),
      number(12, 'Right hook longer', { id: 'f-hook-longer', step: 0.5, when: isBracket, note: steps }),
    ],
  },
  {
    title: 'Ends',
    settings: [
      ...ends(),
      {
        kind: 'choice',
        id: 'f-slur-ends',
        label: 'At the notes',
        help: 'Where on their notes the slur begins and ends.',
        when: (p) => isSlur(p) && !endsShifted(p),
        options: [...SLUR_ENDS.map(([value, label]) => ({ value, label })), { value: ENDS_TYPED, label: 'Moved in by …' }],
        get: slurEnds,
        set: (v) => [[8, v === ENDS_TYPED ? 0.25 : v]],
        other: () => 'Left edge of both heads',
      },
      number(8, 'Moved in by', {
        id: 'f-slur-in',
        step: 0.1,
        help: 'How far the ends lie in from the left edge of the first head and from the right edge of the second.',
        when: (p) => slurEndsTyped(p) && !endsShifted(p),
        get: (p) => tidy(p(8) * HEADS_PER_P8),
        set: (v) => [[8, clamp(v, -1.99, 1.99) / HEADS_PER_P8]],
        note: () => 'head widths',
      }),
      endShifts((p) => isSlur(p) ? slurNumber(p) === 0 : true),
      defaulted(20, 'Note width', 'normal (1)', { help: 'The width of the notes at the ends, where they are wider or narrower than normal.', when: (p) => !isEnding(p) }),
    ],
  },
  {
    title: 'Number',
    folded: true,
    settings: [
      number(16, 'Number in slur', {
        id: 'f-slur-number',
        help: 'A tuplet number in the slur, 2 or more.',
        when: isSlur,
        get: (p) => Math.abs(slurNumber(p)),
        set: (v, p) => {
          const n = Math.abs(Math.round(v));
          if (n < 2 && slurNumber(p) === 0) return [];
          return [[16, n < 2 ? 0 : (slurNumber(p) < 0 ? -1 : 1) * n], ...(endsShifted(p) ? cleared(17, 18) : [])];
        },
        note: (v) => (v === 0 ? 'none' : null),
      }),
      {
        kind: 'toggle',
        id: 'f-slur-gap',
        label: 'Gap in slur',
        help: 'Interrupts the curve at the number.',
        when: (p) => slurNumber(p) !== 0,
        get: (p) => slurNumber(p) > 0,
        set: (on, p) => [[16, (on ? 1 : -1) * Math.abs(p(16))]],
      },
      ...only(
        hasSlurNumber,
        percent(10, 'Number at', '50 %: the middle', { id: 'f-number-at', help: 'How far along the bracket the number stands.', when: isBracket }),
        pair(
          'Number moved',
          number(17, 'right', { id: 'f-number-right', step: 0.5 }),
          number(18, 'up', { id: 'f-number-up', step: 0.5 }),
          { when: (p) => !isEnding(p) && !endsShifted(p) },
        ),
        slurFont('Default'),
        defaulted(21, 'Number size', 'normal (0.875)', { when: (p) => !isEnding(p) }),
        number(19, 'Number turned', { id: 'f-number-turned', when: (p) => !isSlur(p), help: ROTATION_HELP, note: degrees }),
        defaulted(23, 'Wider gap', 'normal', { id: 'f-wider-gap', step: 0.5, when: (p) => isBracket(p) && bracketNumber(p) === IN_THE_GAP }),
        defaulted(12, 'Full stop size', 'normal (1)', { id: 'f-stop-size', when: isEnding, set: (v) => [[12, Math.max(0, v)]] }),
        number(13, 'Full stop right', {
          id: 'f-stop-right',
          step: 0.1,
          when: (p) => isEnding(p) && whole(p(13)) === 0,
          get: (p) => decimals(p(13)),
          set: (v) => [[13, clamp(v, 0, 0.99)]],
        }),
      ),
    ],
  },
  {
    title: 'Curve details',
    folded: true,
    settings: only(
      isSlur,
      defaulted(9, 'Flattening', 'none', { id: 'f-flatten', help: 'Flattens long slurs; 99 makes a triangle.' }),
      percent(10, 'Highest at', '50 %: the middle', { id: 'f-peak', help: 'How far along the slur is highest.' }),
      percent(19, 'Thickest at', 'default (85 %)', { id: 'f-thickest', help: 'Where the slur reaches its full thickness.' }),
      pair(
        'Visible part',
        percent(14, 'from', 'the start', { id: 'f-part-from', get: (p) => (p(14) < 1 ? tidy(p(14) * 100) : 0), set: (v, p) => (v === 0 && p(14) >= 1 ? [] : [[14, clamp(v, 0, 99) / 100]]) }),
        percent(15, 'to', 'the end', { id: 'f-part-to' }),
        { help: 'Draws only part of the slur.', when: (p) => p(12) <= 0 && !isTriangle(p) },
      ),
      defaulted(27, 'Slash', 'none', { step: 0.5, help: 'A stroke across the slur, this many scale steps high.', note: (v) => (v === 0 ? 'none' : 'steps high') }),
      percent(29, 'Slash at', '50 %: the middle', { when: (p) => p(27) !== 0 }),
      number(28, 'Slash moved up', { step: 0.5, when: (p) => p(27) !== 0, note: steps }),
    ),
  },
  { title: 'Placement', settings: [STAFF] },
  COLOURS,
];

// ---------------------------------------------------------------------------
// Beams (code 6)

const BEAM = 0;
const FLOATING = 1;
const TREMOLO = 2;
/** P7: XY stems and full beams; X0 with P10 beams between the stems; negative: P10 beams across a stem or between two. */
const beamKind = (p: P) => (p(7) < 0 ? TREMOLO : p(7) > 0 && digit(p(7), 1) === 0 && p(10) !== 0 ? FLOATING : BEAM);
/** Whether it is a beam with stems. */
const isBeam = (p: P) => beamKind(p) === BEAM;
/** Whether it is a tremolo. */
const isTremolo = (p: P) => beamKind(p) === TREMOLO;
/** Whether its beams stand between the stems. */
const isFloating = (p: P) => beamKind(p) === FLOATING;

/** P8: a tuplet number, plus its font's thousands. */
const beamNumber = (p: P) => Math.max(0, Math.trunc(p(8))) % 1000;
/** The font of the tuplet number as P8 holds it. */
const beamFont = (p: P) => Math.trunc(Math.max(0, p(8)) / 1000);
/** Font 34 there stands for font 0, which has no thousands. */
const FONT_00 = 34;

/** Beams of a group, counted in the units of P10 or P13. */
function beamCount(n: number, label: string, more: Partial<NumberSetting>): NumberSetting {
  return number(n, label, {
    get: (p) => digit(p(n), 1),
    set: (v, p) => {
      const count = clamp(Math.round(v), 0, 9);
      // A new group follows the full beams.
      return [[n, count === 0 ? 0 : (p(n) === 0 && isBeam(p) ? digit(p(7), 1) : Math.trunc(p(n) / 10)) * 10 + count]];
    },
    note: (v) => (v === 0 ? 'none' : null),
    ...more,
  });
}

/** An end of partial beams: a short stub, the beam's own end or a position. */
const STUB = 0;
const BEAM_END = -1;
const TYPED = 1;
/** The left or right end of partial beams, in parameter `n`: what it is and, where typed, its position. */
function partialEnd(n: number, side: 'left' | 'right', when: (p: P) => boolean): Setting[] {
  const kind = (p: P) => (Math.trunc(p(n)) === 0 ? STUB : Math.trunc(p(n)) === -1 ? BEAM_END : TYPED);
  const label = side === 'left' ? 'Left end' : 'Right end';
  return [
    {
      kind: 'choice',
      id: `f-partial-${n}`,
      label,
      when,
      options: [
        { value: STUB, label: 'A stub' },
        { value: BEAM_END, label: side === 'left' ? 'Where the beam starts' : 'Where the beam ends' },
        { value: TYPED, label: 'At a position' },
      ],
      get: kind,
      set: (v, p) => [[n, v === TYPED ? Math.round((p(3) + p(6)) * 5) / 10 : v]],
    },
    number(n, `${label} at`, { id: `f-partial-at-${n}`, step: 0.5, when: (p) => when(p) && kind(p) === TYPED }),
  ];
}

/** Which ends stand on the other side of their stems: a digit of P9. */
function otherSide(id: string, unit: number, when?: (p: P) => boolean): ChoiceSetting {
  return {
    kind: 'choice',
    id,
    label: 'Ends moved across',
    help: 'Moves an end to the other side of its note, where the stem there points the other way.',
    when,
    options: [
      { value: 0, label: 'None' },
      { value: 1, label: 'Left' },
      { value: 2, label: 'Right' },
      { value: 3, label: 'Both' },
    ],
    buttons: true,
    get: (p) => digit(p(9), unit),
    set: (v, p) => [[9, withDigit(p(9), unit, v)]],
  };
}

/** One of the two groups of partial beams: P10 and P11, P12, or P13 and P14, P15. */
function partialBeams(title: string, n: number, unit: number, applies: (p: P) => boolean): Section {
  const present = (p: P) => applies(p) && digit(p(n), 1) !== 0;
  return {
    title,
    folded: true,
    settings: [
      beamCount(n, 'Beams here', { id: `f-partial-count-${n}`, help: 'Extra beams over part of the beam’s length.', when: applies }),
      number(n, 'After', {
        id: `f-partial-after-${n}`,
        help: 'How many beams lie between these and the ends of the stems.',
        when: present,
        get: (p) => Math.trunc(whole(p(n)) / 10),
        set: (v, p) => [[n, clamp(Math.round(v), 0, 99) * 10 + digit(p(n), 1)]],
        note: () => 'beams',
      }),
      ...partialEnd(n + 1, 'left', present),
      ...partialEnd(n + 2, 'right', present),
      otherSide(`f-partial-side-${n}`, unit, present),
    ],
  };
}

const BEAM_SECTIONS: Section[] = [
  {
    title: 'Beam',
    settings: [
      {
        kind: 'choice',
        id: 'f-beam',
        label: 'Type',
        help: 'A beam joined to its stems, or the beams of a tremolo between two notes or across one stem.',
        options: [
          { value: BEAM, label: 'Beam' },
          { value: FLOATING, label: 'Tremolo between notes' },
          { value: TREMOLO, label: 'Tremolo at a stem' },
        ],
        get: beamKind,
        set: (kind, p) => {
          const stems = (digit(p(7), 10) || 1) * 10;
          const beams = isBeam(p) ? Math.max(1, digit(p(7), 1)) : digit(p(10), 1) || 1;
          return [[7, kind === BEAM ? stems + beams : kind === FLOATING ? stems : -stems], [10, kind === BEAM ? 0 : beams], ...cleared(11, 12)];
        },
      },
      {
        kind: 'choice',
        id: 'f-stem',
        label: 'Stems',
        buttons: true,
        options: [
          { value: 1, label: 'Up' },
          { value: 2, label: 'Down' },
        ],
        get: (p) => digit(p(7), 10),
        set: (d, p) => [[7, withDigit(p(7), 10, d)]],
        other: () => 'Down',
      },
      number(7, 'Beams', {
        id: 'f-beams',
        help: 'Number of full beams: 1 for eighths, 2 for 16ths …',
        when: isBeam,
        get: (p) => digit(p(7), 1),
        set: (v, p) => [[7, withDigit(p(7), 1, clamp(Math.round(v), 1, 9))]],
      }),
      number(10, 'Beams', {
        id: 'f-tremolo-beams',
        when: (p) => !isBeam(p),
        get: (p) => digit(p(10), 1),
        set: (v, p) => [[10, Math.trunc(whole(p(10)) / 10) * 10 + clamp(Math.round(v), 1, 9)]],
      }),
      number(8, 'Number', {
        id: 'f-beam-number',
        help: 'A tuplet number over the beam; 0 for none.',
        get: beamNumber,
        set: (v, p) => [[8, v <= 0 ? 0 : beamFont(p) * 1000 + clamp(Math.round(v), 1, 999)]],
        note: (v) => (v === 0 ? 'none' : null),
      }),
      ...only(
        isTremolo,
        {
          kind: 'choice',
          id: 'f-tremolo-at',
          label: 'Beams are',
          options: [
            { value: STUB, label: 'Across the stem' },
            { value: BEAM_END, label: 'From the left end' },
            { value: TYPED, label: 'Around a position' },
          ],
          get: (p) => (Math.trunc(p(11)) === 0 ? STUB : Math.trunc(p(11)) === -1 ? BEAM_END : TYPED),
          set: (v, p) => [[11, v === TYPED ? Math.round((p(3) + p(6)) * 5) / 10 : v]],
        },
        number(11, 'Around', { id: 'f-tremolo-around', step: 0.5, when: (p) => Math.trunc(p(11)) !== 0 && Math.trunc(p(11)) !== -1 }),
        defaulted(12, 'Beam width', 'default (4)', { id: 'f-tremolo-width', step: 0.5 }),
      ),
      pair('Clear of stems', defaulted(11, 'left', 'default (3.5)', { id: 'f-clear-left', step: 0.5 }), defaulted(12, 'right', 'default (−3.5)', { id: 'f-clear-right', step: 0.5 }), {
        help: 'How far the beams begin after the left stem and, below 0, end before the right one.',
        when: isFloating,
      }),
      defaulted(17, 'Thickness', 'normal'),
    ],
  },
  { title: 'Ends', settings: ends(levelSetting('level')) },
  partialBeams('Partial beams', 10, 10, isBeam),
  partialBeams('More partial beams', 13, 1, () => true),
  {
    title: 'Number',
    folded: true,
    settings: only(
      (p) => beamNumber(p) > 0,
      percent(16, 'Number at', '50 %: the middle', { id: 'f-number-at', help: 'How far along the beam the number stands.' }),
      number(19, 'Number moved up', { step: 0.5, note: steps }),
      fontSetting(
        'f-font',
        'Font',
        'Times-Italic',
        (p) => (beamFont(p) === 0 ? DEFAULT_FONT : beamFont(p) === FONT_00 ? 0 : beamFont(p)),
        (font, p) => [[8, (font === DEFAULT_FONT ? 0 : font === 0 ? FONT_00 : font) * 1000 + beamNumber(p)]],
        { without: [FONT_00, MUSIC_FONT] },
      ),
    ),
  },
  {
    title: 'Beam details',
    folded: true,
    settings: [
      smallSize('Cue size', 'A smaller beam, for grace and cue notes.'),
      defaulted(18, 'Size', 'normal (1)', { help: 'The size of the notes the beam joins, where they have one of their own.' }),
      defaulted(20, 'Note width', 'normal (1)', { help: 'The width of the notes the beam joins, where they have one of their own.' }),
      defaulted(21, 'Space between', 'normal (1)', { help: 'Space between the beams.' }),
      otherSide('f-beam-side', 100),
      pair('Note offsets', number(14, 'left', { id: 'f-offset-left', step: 0.5 }), number(15, 'right', { id: 'f-offset-right', step: 0.5 }), {
        help: 'The offsets of the notes at the ends, so that the beam still meets their stems: 10 one head width right, 20 left.',
        when: (p) => Math.trunc(p(13)) === 0,
      }),
    ],
  },
  { title: 'Placement', settings: [STAFF] },
  COLOURS,
];

// ---------------------------------------------------------------------------
// Trills, ottavas and pedal marks (code 7)

const TRILL = 0;
const HARP = 1;
const PIANO = 20;
const OTTAVAS = [8, -8, 15, 88, -88, 155];
const PEDAL_LINES = [21, 22];
const PEDAL_SIGNS = [23, 24, 25];

const CODE7_TYPES: [number, string][] = [
  [TRILL, 'Trill'],
  [8, '8va'],
  [-8, '8vb'],
  [15, '15ma'],
  [88, '8va with line'],
  [-88, '8vb with line'],
  [155, '15ma with line'],
  [21, 'Pedal line'],
  [22, 'Pedal line without dip'],
  [23, 'Ped.'],
  [24, 'Pedal release (✱)'],
  [25, 'Pedal (P)'],
  [HARP, 'Harp pedals'],
  [PIANO, 'Piano pedals'],
];

/** Any other type draws the piano pedals. */
const code7Type = (p: P) => (CODE7_TYPES.some(([v]) => v === p(7)) ? p(7) : PIANO);
/** The types that read P5 and P8 to P12 alike. */
const code7Family = (type: number) => [[TRILL], OTTAVAS, PEDAL_LINES, PEDAL_SIGNS, [HARP]].findIndex((types) => types.includes(type));
/** Whether it is a trill. */
const isTrill = (p: P) => code7Type(p) === TRILL;
/** Whether it is an ottava sign. */
const isOttava = (p: P) => OTTAVAS.includes(p(7));
/** Whether it is a pedal line. */
const isPedalLine = (p: P) => PEDAL_LINES.includes(p(7));
/** Whether it is a pedal sign. */
const isPedalSign = (p: P) => PEDAL_SIGNS.includes(p(7));
/** Whether it is a harp pedal diagram. */
const isHarp = (p: P) => p(7) === HARP;
/** Whether it is a piano pedal diagram. */
const isPiano = (p: P) => code7Type(p) === PIANO;
/** Whether a line runs on to P6. */
const hasExtension = (p: P) => (isTrill(p) || isOttava(p) || isPiano(p)) && Math.trunc(p(6)) !== 0;

/** What a sign starts with when it replaces one of another sort: all harp pedals on natural, the right piano pedal down. */
const NEW_MARK: Record<number, Change[]> = {
  [HARP]: [
    [8, 222],
    [9, 2222],
  ],
  [PIANO]: [[5, 1]],
};

/** A harp pedal: a digit of P8 (D, C, B) or P9 (E, F, G, A), 1 below the line, 2 on it, 3 above. */
function harpPedal(name: string, n: number, unit: number): ChoiceSetting {
  return {
    kind: 'choice',
    id: `f-harp-${name}`,
    label: name,
    buttons: true,
    options: [
      { value: 3, label: '♭' },
      { value: 2, label: '♮' },
      { value: 1, label: '♯' },
    ],
    get: (p) => digit(p(n), unit),
    set: (v, p) => [[n, withDigit(p(n), unit, v)]],
  };
}

const CODE7_SECTIONS: Section[] = [
  {
    title: 'Mark',
    settings: [
      choice('f-code7', 7, 'Type', CODE7_TYPES, {
        get: code7Type,
        set: (type, p) => {
          if (code7Family(type) === code7Family(code7Type(p))) return [[7, type]];
          return [[7, type], ...cleared(...(type === PIANO || isPiano(p) ? [5] : []), 8, 9, 10, 11, 12), ...(NEW_MARK[type] ?? [])];
        },
      }),
      choice('f-trill-accidental', 8, 'Accidental', ACCIDENTALS.slice(0, 6), {
        when: isTrill,
        help: 'An accidental above the trill.',
      }),
      defaulted(5, 'Size', 'normal (1)', { when: (p) => isTrill(p) || isOttava(p) || isHarp(p) }),
      defaulted(9, 'Size', 'normal (1)', { id: 'f-sign-size', when: (p) => isPedalSign(p) || isPiano(p) }),
      ...only(
        isPiano,
        digitToggle('f-pedal-left', 5, 100, 'Left pedal down'),
        digitToggle('f-pedal-middle', 5, 10, 'Middle pedal down'),
        digitToggle('f-pedal-right', 5, 1, 'Right pedal down'),
      ),
      defaulted(6, 'Line to', 'no line', {
        step: 0.5,
        help: 'Where the wavy, dashed or pedal line after the sign ends.',
        when: (p) => !isHarp(p) && !isPedalSign(p),
      }),
      ...only(
        isPedalLine,
        defaulted(8, 'Notch at', 'the start', { id: 'f-notch-at', step: 0.5, help: 'The position where the pedal is changed.' }),
        defaulted(9, 'Notch height', 'default (2)', { id: 'f-notch-height', step: 0.5, note: (v) => (v === 0 ? 'default (2)' : 'steps') }),
      ),
      ...endMarkSettings(11, 'At start', isPedalLine),
      ...endMarkSettings(12, 'At end', (p) => isPedalLine(p) || (isOttava(p) && hasExtension(p))),
    ],
  },
  {
    title: 'Harp pedals',
    settings: only(
      isHarp,
      harpPedal('D', 8, 100),
      harpPedal('C', 8, 10),
      harpPedal('B', 8, 1),
      harpPedal('E', 9, 1000),
      harpPedal('F', 9, 100),
      harpPedal('G', 9, 10),
      harpPedal('A', 9, 1),
      number(10, 'Slant', { id: 'f-harp-slant', step: 0.1, help: 'Slants the tops of the pedals, in scale steps.' }),
    ),
  },
  placement(levelSetting('Level'), OFFSET),
  {
    title: 'Line and sign details',
    folded: true,
    settings: [
      pixels(28, 'Sign thickness', 'normal', { when: isTrill }),
      number(11, 'Sign shift', { id: 'f-sign-shift', step: 0.5, when: (p) => isOttava(p) && Math.abs(p(7)) < 88 }),
      ...only(
        hasExtension,
        defaulted(9, 'Wave size', 'normal (1)', { id: 'f-wave-size', when: isTrill }),
        number(11, 'Wave moved up', { id: 'f-wave-up', step: 0.1, when: isTrill, note: steps }),
        toggle('f-trill-arrow', 12, 'Arrow at end', 1, { when: isTrill, get: (p) => Math.trunc(p(12)) !== 0 }),
        pair('Dashes', defaulted(8, 'length', 'default', { id: 'f-dash-length' }), defaulted(9, 'space', 'as long', { id: 'f-dash-space' }), { when: isOttava }),
        defaulted(8, 'Line from', 'the pedals', { id: 'f-line-from', step: 0.5, when: isPiano }),
        defaulted(10, 'Line thickness', 'normal', { when: (p) => !isTrill(p) }),
        number(13, 'Line rotation', { help: ROTATION_HELP, note: degrees }),
        endShifts(() => true),
      ),
    ],
  },
  COLOURS,
];

// ---------------------------------------------------------------------------
// Staves (code 8)

/** P7: YZ lines, or XYZ for YZ lines from the Xth line of a normal staff; negative draws none. */
const staffHidden = (p: P) => p(7) < 0;
/** How many lines the staff has. */
const lineCount = (p: P) => (p(7) <= 0 ? 5 : Math.trunc(p(7)) % 100);
/** Which line of a normal staff is its lowest, from 1. */
const firstLine = (p: P) => (p(7) >= 100 ? Math.trunc(p(7) / 100) : 1);
/** P7 for `count` lines from line `first`, 0 for a normal staff. */
const staffLines = (first: number, count: number): Change[] => [[7, first > 1 || count === 0 ? first * 100 + count : count === 5 ? 0 : count]];

/** P10: 100 · a staff's number + the height above it. */
const aboveStaff = (p: P) => (p(10) === 0 ? 0 : Math.max(1, Math.trunc(p(10) / 100)));
/** How far above the staff that P10 names this one stands. */
const aboveBy = (p: P) => tidy(p(10) - Math.trunc(p(10) / 100) * 100);

const STAFF_SECTIONS: Section[] = [
  {
    title: 'Staff',
    settings: [
      number(2, 'Number', { help: 'The staff’s number; items name their staff by it.' }),
      number(7, 'Lines', { when: (p) => !staffHidden(p), get: lineCount, set: (v, p) => staffLines(firstLine(p), clamp(Math.round(v), 0, 99)) }),
      number(7, 'From line', {
        id: 'f-first-line',
        help: 'The lowest line drawn, counted from the bottom line of a normal staff: one line from the third is the middle one.',
        when: (p) => !staffHidden(p) && lineCount(p) !== 5,
        get: firstLine,
        set: (v, p) => staffLines(clamp(Math.round(v), 1, 99), lineCount(p)),
      }),
      {
        kind: 'toggle',
        id: 'f-invisible',
        label: 'Invisible',
        help: 'Not printed; grey on the screen.',
        get: staffHidden,
        // -1 hides a normal staff; 101 is one line, as 1 is.
        set: (on, p) => {
          const lines = Math.abs(p(7));
          return [[7, on ? (lines === 1 ? -101 : -(lines || 1)) : lines === 1 || lines === 5 ? 0 : lines]];
        },
      },
      defaulted(5, 'Size', 'normal (1)', { help: 'Staff size; 1 is the normal size.', when: (p) => p(14) === 0 }),
      number(4, 'Vertical', { help: 'Moves the staff up or down, in scale steps.' }),
      toggle('f-staff-number', 12, 'Hide number', 1, { help: 'Hides the staff number shown on the screen next to the staff.' }),
    ],
  },
  {
    title: 'Extent',
    settings: [
      number(3, 'Left end', { step: 0.5 }),
      defaulted(6, 'Right end', 'full width (200)', { step: 0.5 }),
    ],
  },
  {
    title: 'Instrument',
    settings: [
      number(9, 'Instrument', { help: 'An ID used by part extraction and cueing.' }),
      number(13, 'Transposes', { help: 'Half steps the sound lies from the notes (for playback).', note: () => 'half steps' }),
    ],
  },
  {
    title: 'Exact measures',
    folded: true,
    settings: [
      defaulted(14, 'Height', 'by the size', { help: 'The height of the staff, in place of its size.', note: (v) => (v === 0 ? 'by the size' : 'cm') }),
      pair(
        'Placed above',
        number(10, 'staff', {
          id: 'f-above-staff',
          get: aboveStaff,
          set: (v, p) => [[10, v <= 0 ? 0 : Math.round(v) * 100 + aboveBy(p)]],
          note: (v) => (v === 0 ? 'none' : null),
        }),
        number(10, 'by', {
          id: 'f-above-by',
          step: 0.1,
          get: aboveBy,
          set: (v, p) => [[10, v === 0 && p(10) < 100 ? 0 : (aboveStaff(p) || 1) * 100 + clamp(v, 0, 99.99)]],
          note: () => 'inches or cm',
        }),
        { help: 'Places the staff a distance above another one, in inches, or in centimetres on a metric page, instead of by scale steps.' },
      ),
      number(11, 'Line width', { help: 'Print pixels (1/600 inch) wider than normal.', note: (v) => (v === 0 || v === 99 ? 'normal' : 'pixels') }),
      defaulted(8, 'Extra line', 'none', { help: 'One more line, this far above the bottom line.', note: (v) => (v === 0 ? 'none' : 'inches above the bottom line') }),
    ],
  },
  COLOURS,
];

// ---------------------------------------------------------------------------
// Library symbols (code 9)

/** Symbols 3000 to 3099 are words, drawn as text. */
const isTerm = (p: P) => p(5) >= 3000 && p(5) < 3100;
/** Rulers and page frames, which can be kept off the print. */
const isGuide = (p: P) => p(5) >= 1300 && p(5) <= 1304;
const OUTLINE = -1;

/** P8 of symbols, X0Y: strokes added up and down (X) and sideways (Y). */
function thicker(id: string, label: string, unit: number): NumberSetting {
  return number(8, label, {
    id,
    get: (p) => Math.trunc(Math.max(0, p(8)) / unit) % 100,
    set: (v, p) => {
      const old = Math.trunc(Math.max(0, p(8)));
      return [[8, old + (clamp(Math.round(v), 0, 99) - (Math.trunc(old / unit) % 100)) * unit]];
    },
  });
}

/** How a symbol is thickened: P8, or its outline alone. */
const THICKER: Setting[] = [
  toggle('f-outline', 8, 'Outline only', OUTLINE),
  pair('Thicker', thicker('f-thick-across', 'across', 1), thicker('f-thick-up', 'up and down', 100), { help: 'Thickens the symbol sideways, and up and down.', when: (p) => p(8) !== OUTLINE }),
  pixels(10, 'Print width'),
];

const SYMBOL_SECTIONS: Section[] = [
  {
    title: 'Symbol',
    settings: [
      number(5, 'Symbol', {
        help: 'The symbol’s number in WinScore’s libraries; Choose shows them all.',
        pick: 'symbol',
        note: (v, _p, ctx) => ctx.symbolName(v),
      }),
      partSize({ help: 'Size factor; negative mirrors the symbol.' }),
      defaulted(7, 'Height', 'as size'),
      number(9, 'Rotation', { help: ROTATION_HELP, note: degrees }),
      PARTS,
      toggle('f-screen-only', 11, 'Screen only', 1, { help: 'Leaves the ruler or frame out of the print.', when: isGuide, get: (p) => p(11) !== 0 }),
    ],
  },
  placement(levelSetting('Level'), OFFSET),
  {
    title: 'Thickness and font',
    folded: true,
    settings: [
      ...only((p) => !isTerm(p), ...THICKER),
      ...only(
        isTerm,
        fontSetting(
          'f-font',
          'Font',
          'As in the library',
          (p) => (p(8) === 0 ? DEFAULT_FONT : p(8) >= 1000 ? p(8) - 1000 : p(8)),
          (font) => [[8, font === DEFAULT_FONT ? 0 : font === MUSIC_FONT ? MUSIC_FONT : 1000 + font]],
        ),
        defaulted(16, 'Letter spacing', 'default (1.05)'),
        defaulted(17, 'Word space', 'normal', { get: (p) => p(17) || p(10), set: (v) => [[17, v], [10, 0]] }),
      ),
    ],
  },
  COLOURS,
];

// ---------------------------------------------------------------------------
// Numbers and rehearsal letters (code 10)

const FIRST_CAPITAL = 1001;
const FIRST_SMALL = 2001;
/** Whether P5's whole part `v` is a letter. */
const isLetter = (v: number) => (v >= FIRST_CAPITAL && v < FIRST_CAPITAL + 26) || (v >= FIRST_SMALL && v < FIRST_SMALL + 26);

/** Up to three decimals as the engine writes them, without a zero before them. */
const withDecimals = (text: string, d: number) => (d < 0.0005 ? text : `${text.replace(/^(-?)0$/, '$1')}${d.toFixed(3).slice(1).replace(/0+$/, '')}`);

/** What a number item shows: P5 with a letter (P17), a number from 1000 on (P18), or a letter (P5 1001 is A, 2001 a) with what P18 adds to it. */
function shownNumber(p: P): string {
  const v = p(5);
  if (isLetter(Math.trunc(v))) {
    const n = Math.trunc(v);
    const first = String.fromCharCode(n >= FIRST_SMALL ? n - FIRST_SMALL + 97 : n - FIRST_CAPITAL + 65);
    const more = Math.trunc(p(18));
    if (Math.abs(more) < 100) return more === 0 ? first : `${first}${more}`;
    const base = more < 0 ? 96 : 64;
    const [second, third] = [Math.trunc(Math.abs(more) / 100), Math.abs(more) % 100];
    return first + String.fromCharCode(second + base) + (third ? String.fromCharCode(third + base) : '');
  }
  if (Math.abs(p(18)) >= 1000) return withDecimals(String(Math.trunc(p(18))), decimals(p(18)));
  return withDecimals(`${v < 0 ? '-' : ''}${whole(v)}${letterOf(Math.trunc(p(17)))}`, decimals(v));
}

/** The changes for a number (up to three decimals), a number with a letter ("12a") or a letter with more ("A", "A2", "AB"); null for anything else. */
function parseNumber(text: string): Change[] | null {
  const t = text.trim();
  const shown = (p5: number, p17 = 0, p18 = 0): Change[] => [
    [5, p5],
    [17, p17],
    [18, p18],
  ];
  if (/^-?(\d{1,4}(\.\d{1,3})?|\.\d{1,3})$/.test(t)) return Math.abs(Number(t)) < 1000 ? shown(Number(t)) : shown(0, 0, Number(t));
  const lettered = /^(-?\d{1,3})\s*([A-Za-z])$/.exec(t);
  if (lettered) return shown(Number(lettered[1]), letterCode(lettered[2]!));
  const letters = /^([A-Za-z])(?:([1-9]\d?)|([A-Z]{1,2})|([a-z]{1,2}))?$/.exec(t);
  if (!letters) return null;
  const [, first = 'A', digits, capitals, small] = letters;
  const p5 = first >= 'a' ? first.charCodeAt(0) - 97 + FIRST_SMALL : first.charCodeAt(0) - 65 + FIRST_CAPITAL;
  const more = capitals ?? small;
  if (!more) return shown(p5, 0, Number(digits ?? 0));
  const base = small ? 96 : 64;
  const packed = (more.charCodeAt(0) - base) * 100 + (more.length > 1 ? more.charCodeAt(1) - base : 0);
  return shown(p5, 0, small ? -packed : packed);
}

/** Whether the number has an enclosure. */
const isFramed = (p: P) => p(8) !== 0;

const NUMBER_SECTIONS: Section[] = [
  {
    title: 'Number',
    settings: [
      {
        kind: 'text',
        id: 'p5',
        label: 'Number',
        placeholder: 'e.g. 12, 3a, B, AB',
        help: 'A number, with a letter after it if need be, or rehearsal letters.',
        show: shownNumber,
        parse: parseNumber,
        step: (delta, p) => (Math.abs(p(18)) >= 1000 ? [[18, p(18) + delta]] : [[5, p(5) + delta]]),
      },
      partSize(),
      fontSetting(
        'f-font',
        'Font',
        'Times-Roman',
        (p) => (numberFont(p(7)) === 0 ? DEFAULT_FONT : numberFont(p(7))),
        (font) => [[7, font === DEFAULT_FONT ? 0 : 1000 + font]],
        { without: [0] },
      ),
      choice('f-enclosure', 8, 'Enclosure', [
        [0, 'None'],
        [1, 'Circle'],
        [2, 'Box'],
      ], { buttons: true }),
      number(19, 'Rotation', { help: ROTATION_HELP, note: degrees }),
      PARTS,
    ],
  },
  placement(levelSetting('Level'), OFFSET),
  {
    title: 'Enclosure and digits',
    folded: true,
    settings: [
      ...only(
        isFramed,
        defaulted(10, 'Line thickness', 'normal (1)', { step: 1 }),
        pair('Size', defaulted(11, 'width', 'to fit', { step: 0.5 }), defaulted(12, 'height', 'to fit', { step: 0.5 })),
        pair('Moved', number(14, 'right', { step: 0.5 }), number(13, 'up', { step: 0.5 }), { help: 'Moves the circle or box, not the number.' }),
      ),
      defaulted(20, 'Digit spacing', 'normal (1)'),
      pixels(16, 'Digit width', 'normal', { when: (p) => numberFont(p(7)) === MUSIC_FONT }),
    ],
  },
  COLOURS,
];

// ---------------------------------------------------------------------------
// User symbols (code 11) and pictures (code 15)

/** The words that hold a file name: P14 on, four characters each; a short name leaves out P25 and what follows. */
const NAME_WORDS = Array.from({ length: 32 }, (_, i) => 14 + i);
const SHORT_NAME_WORDS = NAME_WORDS.filter((n) => n < 25);
/** The words the item's file name fills. */
const nameWords = (p: P) => (hasShortName(p) ? SHORT_NAME_WORDS : NAME_WORDS);

/** The four characters, by their codes, whose bytes are the float `word`. */
function charactersOf(word: number): number[] {
  const view = new DataView(new ArrayBuffer(4));
  view.setFloat32(0, word, true);
  return [0, 1, 2, 3].map((i) => view.getUint8(i));
}

/** The float whose bytes are the first four of `characters`, padded with blanks. */
function wordOf(characters: string): number {
  const view = new DataView(new ArrayBuffer(4));
  [...characters.padEnd(4)].forEach((c, i) => view.setUint8(i, c.charCodeAt(0)));
  return view.getFloat32(0, true);
}

const FILE_NAME: TextSetting = {
  kind: 'text',
  id: 'f-file',
  label: 'File',
  help: 'The name of the file that WinScore reads it from.',
  placeholder: 'e.g. LOGO.EPS',
  show: (p, ctx) => {
    const bytes = nameWords(p).flatMap((n) => charactersOf(ctx.exact(n)));
    const end = bytes.indexOf(0);
    return String.fromCharCode(...(end < 0 ? bytes : bytes.slice(0, end))).trimEnd();
  },
  parse: (text, p, ctx) => {
    const name = text.trim();
    const words = name.length > 4 * SHORT_NAME_WORDS.length ? NAME_WORDS : nameWords(p);
    if (!/^[\x20-\x7e]*$/.test(name) || name.length > 4 * NAME_WORDS.length) return null;
    return words.flatMap((n, i): Change[] => {
      const word = name.length > 4 * i ? wordOf(name.slice(4 * i, 4 * i + 4)) : 0;
      return word === ctx.exact(n) ? [] : [[n, word]];
    });
  },
};

const USER_SYMBOL_SECTIONS: Section[] = [
  {
    title: 'Symbol',
    settings: [
      { ...FILE_NAME, placeholder: 'e.g. KBRHY.DRW' },
      number(5, 'Symbol', { help: 'Which of the file’s ten symbols, 0 to 9.', set: (v) => [[5, clamp(Math.round(v), 0, 9)]] }),
      defaulted(6, 'Size', 'normal (1)'),
      defaulted(7, 'Height', 'as size'),
      number(9, 'Rotation', { help: ROTATION_HELP, note: degrees }),
      toggle('f-hidden', 13, 'Hidden', 99, { help: 'Draws nothing.' }),
    ],
  },
  placement(levelSetting('Level')),
  { title: 'Thickness', folded: true, settings: THICKER },
  COLOURS,
];

const PICTURE_SECTIONS: Section[] = [
  {
    title: 'Picture',
    settings: [
      FILE_NAME,
      defaulted(5, 'Size', 'normal (1)'),
      defaulted(6, 'Height', 'as size'),
      number(12, 'Rotation', { help: ROTATION_HELP, note: degrees }),
    ],
  },
  placement(levelSetting('Level')),
];

// ---------------------------------------------------------------------------
// Boxes, circles, arrows, guitar grids and accordion registers (code 12)

const PLAIN_BOX = 0;
const CIRCLE = 1;
const DASHED_BOX = 3;
const ARROW_SHAPE = 2;
const REGISTER = 10;
const GUITAR_GRID = -4;

/** What P5 draws: every negative one is a guitar grid, what has no shape of its own an arrow. */
function boxShape(p: P): number {
  const v = Math.trunc(p(5));
  if (v < 0) return GUITAR_GRID;
  return [PLAIN_BOX, CIRCLE, DASHED_BOX, REGISTER].includes(v) ? v : ARROW_SHAPE;
}
/** Whether it is a box or circle. */
const isBox = (p: P) => [PLAIN_BOX, CIRCLE, DASHED_BOX].includes(boxShape(p));
/** Whether it is an arrow. */
const isArrow = (p: P) => boxShape(p) === ARROW_SHAPE;
/** Whether it is a straight arrow. */
const isStraightArrow = (p: P) => isArrow(p) && Math.trunc(p(10)) === 1;
/** Whether it is a bent arrow. */
const isArcArrow = (p: P) => isArrow(p) && !isStraightArrow(p);
/** Whether it is an accordion register. */
const isRegister = (p: P) => boxShape(p) === REGISTER;
/** Whether it is a guitar grid. */
const isGuitar = (p: P) => boxShape(p) === GUITAR_GRID;

/** What a shape starts with when it replaces one that reads the parameters otherwise. */
const NEW_SHAPE: Record<number, Change[]> = {
  [PLAIN_BOX]: [[6, 5]],
  [CIRCLE]: [[6, 5]],
  [DASHED_BOX]: [[6, 5]],
  [ARROW_SHAPE]: [[10, 1]],
  [REGISTER]: [
    [8, 101],
    [9, 101],
  ],
  [GUITAR_GRID]: [[7, 10]],
};

// An accordion register: rows of a circle with dots in them.

/** How many rows it has: 2, 3 or 4. */
const registerRows = (p: P) => ([2, 4].includes(Math.trunc(p(7))) ? Math.trunc(p(7)) : 3);

/** A dot of the register: a digit of P8 for the rows, of P9 for the middle row's sides. */
function registerDot(id: string, label: string, n: number, unit: number, rows: number[]): ToggleSetting {
  return digitToggle(`f-dot-${id}`, n, unit, label, { when: (p) => isRegister(p) && rows.includes(registerRows(p)) });
}

// Guitar grids.

const WITH_NUT = -1;
const WITHOUT_NUT = -2;
const NAME_ONLY = -3;
/** P5 of a guitar grid, no less than -6. */
const guitarKind = (p: P) => Math.max(-6, Math.trunc(p(5)));
/** Chords looked up in WinScore's dictionary by root and type. */
const isLookedUp = (p: P) => isGuitar(p) && guitarKind(p) <= -4;
/** Whether the chord is given by the item's own parameters. */
const isOwnChord = (p: P) => isGuitar(p) && !isLookedUp(p);
/** Whether the grid itself is drawn. */
const hasGrid = (p: P) => isGuitar(p) && guitarKind(p) !== NAME_ONLY && guitarKind(p) !== -5;
/** Whether the chord's name is drawn. */
const isNamedChord = (p: P) => isGuitar(p) && p(7) >= 10 && guitarKind(p) !== -6;

/** P7, xy: letter x from C, y 1 flat, 2 sharp. */
const ROOTS: [number, string][] = [
  [0, 'None'],
  ...[...LETTERS].flatMap((letter, i): [number, string][] => [
    [10 * (i + 1) + 1, `${letter}♭`],
    [10 * (i + 1), letter],
    [10 * (i + 1) + 2, `${letter}♯`],
  ]),
];

const DICTIONARY_TYPES = ['major', 'm', 'dim7', 'm7♭5', '+', '6', '7', 'maj7', '9', 'm6', 'm7', '7sus4', '13', '7♭5', 'm(maj7)', '7+5', 'm9', '7♭9', '7♯9', '5'].map(
  (name, i): [number, string] => [i + 1, name],
);
const CHORD_TYPES: [number, string][] = [
  [0, 'letter only'],
  [1, 'maj'],
  [2, 'm'],
  [3, '°'],
  [4, 'ø'],
  [5, '+'],
  [6, 'dim'],
  [7, 'aug'],
  [8, '△'],
  [9, '−'],
];

/** The signs before a degree of a chord, by their digit. */
const DEGREE_SIGNS = ['', '♭', '♯', '♮', '+', '−', '△'];
const TYPED_SIGNS: Record<string, number> = { '': 0, b: 1, '♭': 1, '#': 2, '♯': 2, n: 3, '♮': 3, '+': 4, '-': 5, '−': 5, '^': 6, '△': 6 };
/** A degree with its sign as it reads ("♭9"), from 100 · sign + degree. */
const degreeText = (v: number) => `${DEGREE_SIGNS[Math.trunc(v / 100)] ?? ''}${v % 100 || ''}`;
const ADDED = ['', 'sus', 'add', '(add'];

/** A part of a chord's name in parameter `n`, 0 for none, as `show` writes and `parse` reads it. */
function chordText(id: string, n: number, label: string, placeholder: string, help: string, show: (v: number) => string, parse: (text: string) => number | null): TextSetting {
  return {
    kind: 'text',
    id,
    label,
    placeholder,
    help,
    when: (p) => isOwnChord(p) && p(7) >= 10,
    show: (p) => (p(n) > 0 ? show(Math.trunc(p(n))) : ''),
    parse: (text) => {
      const v = text.trim() === '' ? 0 : parse(text.trim());
      return v === null ? null : [[n, v]];
    },
  };
}

/** A degree with a sign or none ("7", "b9") as `degreeText` reads it; null for anything else. */
function parseExtension(text: string): number | null {
  const match = /^([b♭#♯n♮+\-−^△]?)(\d{1,2})$/.exec(text);
  return match ? TYPED_SIGNS[match[1]!]! * 100 + Number(match[2]) : null;
}

/** An added degree ("sus4", "add9", "(add9)", "b5") as 1000 · word + 100 · sign + degree; null for anything else. */
function parseAddition(text: string): number | null {
  const match = /^(\(?)\s*(sus|add)?\s*([b♭#♯n♮]?)(\d{1,2})\s*\)?$/i.exec(text);
  if (!match || (match[1] && match[2]?.toLowerCase() !== 'add')) return null;
  const word = match[1] ? '(add' : (match[2] ?? '').toLowerCase();
  return ADDED.indexOf(word) * 1000 + TYPED_SIGNS[match[3]!.toLowerCase()]! * 100 + Number(match[4]);
}

/** A bass note or degree ("/G", "Bb", "/3") as 1000 · letter + 100 · sign + degree; null for anything else. */
function parseBass(text: string): number | null {
  const match = /^\/?\s*([A-G]?)([b♭#♯n♮]?)(\d{0,2})$/.exec(text) ?? /^\/?\s*([a-g])([b♭#♯]?)()$/.exec(text);
  if (!match || !(match[1] || match[3])) return null;
  return (LETTERS.indexOf(match[1]!.toUpperCase() || '?') + 1) * 1000 + TYPED_SIGNS[match[2]!]! * 100 + Number(match[3]);
}

/** How many strings the grid has. */
const gridStrings = (p: P) => {
  const n = Math.trunc(p(14) / 10);
  return n >= 2 && n <= 9 ? n : 6;
};
/** How many frets the grid has. */
const gridFrets = (p: P) => Math.max(0, Math.trunc(p(14))) % 10 || 5;
/** P14 for `s` strings and `f` frets, 0 for six and five. */
const gridSize = (s: number, f: number): Change[] => [[14, s === 6 && f === 5 ? 0 : s * 10 + f]];

/** How many strings of the grid have a fret in P13, a digit each. */
const fretted = (strings: number) => Math.min(6, strings);

/** A grid of `strings`: P13 has a digit for each, so the frets of the lowest strings are kept and new strings get none. */
function withStrings(strings: number, p: P): Change[] {
  const size = gridSize(strings, gridFrets(p));
  if (p(13) <= 0) return size;
  const digits = String(Math.trunc(p(13))).padStart(fretted(gridStrings(p)), '0');
  return [...size, [13, Number(digits.slice(0, fretted(strings)).padEnd(fretted(strings), '0'))]];
}

/**
 * A digit per string from the lowest, left to right, as guitarists write
 * them: P13 has `places` of them, 8 for the open string's 0.
 */
function perString(n: number, id: string, label: string, letter: string, placesOf: (p: P) => number, more: Partial<TextSetting>): TextSetting {
  const typed = (p: P) => fretted(gridStrings(p));
  const stored = (p: P) => String(Math.max(0, Math.trunc(p(n)))).padStart(placesOf(p), '0');
  return {
    kind: 'text',
    id,
    label,
    show: (p) => {
      if (p(n) <= 0) return '';
      const digits = stored(p).slice(0, typed(p));
      return [...digits].map((d) => (d === '0' ? '-' : d === '8' ? '0' : d === '9' ? letter : d)).join('');
    },
    parse: (text, p) => {
      const t = text.replace(/\s/g, '').toLowerCase();
      if (t === '') return [[n, 0]];
      if (t.length !== typed(p) || !/^[-0-7xto]+$/.test(t)) return null;
      const digits = [...t].map((c) => (c === '-' ? '0' : c === '0' || c === 'o' ? '8' : c === 'x' || c === 't' ? '9' : c)).join('');
      // Those of strings that the grid does not have stay.
      return [[n, Number(digits + stored(p).slice(typed(p), placesOf(p)))]];
    },
    ...more,
  };
}

/** P12, ABFF.f: strings A to B under the barre, fret FF, set f · 10 frets lower. */
const barre = (p: P) => Math.max(0, Math.trunc(p(12)));
/** The first string under the barre, 0 without one. */
const barreFrom = (p: P) => (barre(p) < 100 ? 0 : Math.trunc(barre(p) / 1000) || 1);
/** The last string under the barre, 0 without one. */
const barreTo = (p: P) => (barre(p) < 100 ? 0 : Math.trunc(barre(p) / 100) % 10 || 6);
/** P12 for a barre over strings `from` to `to` (both 0: none) and what `barreRest` reads. */
const barreValue = (from: number, to: number, rest: number): Change[] => [[12, tidy((from === 0 && to === 0 ? 0 : from * 1000 + to * 100) + rest)]];
/** The fret and its shift, without the strings. */
const barreRest = (p: P) => tidy(Math.max(0, p(12)) % 100);

/** P16: ten times the font and the size of the chord's name. */
const chordFont = (p: P) => Math.trunc(p(16) / 10);
/** The size of the chord's name. */
const chordNameSize = (p: P) => tidy(p(16) - chordFont(p) * 10);

const BOX_SECTIONS: Section[] = [
  {
    title: 'Shape',
    settings: [
      choice('f-box', 5, 'Shape', [
        [PLAIN_BOX, 'Box'],
        [CIRCLE, 'Circle'],
        [DASHED_BOX, 'Dashed box'],
        [ARROW_SHAPE, 'Arrow'],
        [GUITAR_GRID, 'Guitar grid'],
        [REGISTER, 'Accordion register'],
      ], {
        get: boxShape,
        set: (shape, p) => {
          const alike = isBox(p) && [PLAIN_BOX, CIRCLE, DASHED_BOX].includes(shape);
          return [[5, shape], ...(alike ? cleared(10, 11, 12) : [...cleared(6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 18, 19), ...(NEW_SHAPE[shape] ?? [])])];
        },
      }),
      pair('Size', number(6, 'width', { step: 0.5 }), defaulted(7, 'height', 'as width', { step: 0.5 }), { when: isBox }),
      {
        kind: 'toggle',
        id: 'f-inches',
        label: 'In inches',
        help: 'Reads width and height in inches instead of scale steps.',
        when: isBox,
        get: (p) => p(16) === 1,
        set: (on) => [[16, on ? 1 : 0]],
      },
      defaulted(8, 'Thickness', 'normal', { step: 1, when: (p) => isBox(p) || isArrow(p) }),
      number(9, 'Rotation', { when: (p) => isBox(p) || isArrow(p), help: ROTATION_HELP, note: degrees }),
      number(10, 'Slant', { id: 'f-slant', step: 0.5, help: 'Shifts the top edge sideways, in scale steps.', when: (p) => boxShape(p) === PLAIN_BOX }),
      defaulted(10, 'Dash size', 'normal (1)', { id: 'f-box-dash', when: (p) => boxShape(p) === DASHED_BOX }),
      ...only(
        (p) => boxShape(p) === CIRCLE,
        pair('Arc', number(10, 'from', { id: 'f-arc-from', step: 15 }), number(11, 'to', { id: 'f-arc-to', step: 15 }), {
          help: 'The part of a circle that is drawn, in degrees clockwise from the top: 270 to 90 is its upper half, 90 to 270 its lower. 0 to 0 draws all of it.',
        }),
        number(12, 'Sides', {
          id: 'f-sides',
          help: 'Degrees for each side, to make a polygon: 60 is a hexagon, 90 a square; below 0 every second side is left out, as dashes.',
          note: (v) => (v === 0 ? 'round' : v < 0 ? 'degrees a dash' : 'degrees a side'),
        }),
      ),
      toggle('f-fill', 13, 'Filled', 1, { when: isBox, get: (p) => p(13) !== 0 }),
      ...only(
        isArrow,
        {
          kind: 'choice',
          id: 'f-arrow',
          label: 'Shaft',
          buttons: true,
          options: [
            { value: 1, label: 'Straight' },
            { value: 0, label: 'Curved' },
          ],
          get: (p) => (isStraightArrow(p) ? 1 : 0),
          set: (v) => [[10, v]],
        },
        defaulted(6, 'Length', 'normal (1)', { id: 'f-arrow-length', help: 'Length factor; negative points left.', when: isStraightArrow }),
        pair('Arc size', defaulted(6, 'width', 'normal (1)', { id: 'f-arrow-width' }), defaulted(7, 'height', 'as width', { id: 'f-arrow-height' }), { when: isArcArrow }),
        number(11, 'Arc shortened', { id: 'f-arrow-arc', step: 15, when: isArcArrow, note: degrees }),
        {
          kind: 'toggle',
          id: 'f-arrow-head',
          label: 'Arrowhead',
          get: (p) => p(12) >= 0,
          set: (on, p) => [[12, on ? (p(12) === -1 ? 0 : Math.abs(p(12))) : -(Math.abs(p(12)) || 1)]],
        },
        pair('Head size', defaulted(12, 'width', 'normal (1)', { id: 'f-head-width', set: (v) => [[12, Math.max(0, v)]] }), defaulted(13, 'length', 'as width', { id: 'f-head-length' }), {
          when: (p) => p(12) >= 0,
        }),
      ),
      ...only(
        isRegister,
        defaulted(6, 'Size', 'normal (1)', { id: 'f-register-size' }),
        {
          kind: 'choice',
          id: 'f-register-rows',
          label: 'Rows',
          buttons: true,
          options: [2, 3, 4].map((value) => ({ value, label: String(value) })),
          get: registerRows,
          set: (rows) => [[7, rows === 3 ? 0 : rows], ...cleared(8, 9)],
        },
        registerDot('top', 'Dot at the top', 8, 1, [2, 3, 4]),
        registerDot('second', 'Dot in the 2nd row', 8, 10, [4]),
        registerDot('third', 'Dot in the 3rd row', 8, 100, [4]),
        registerDot('left', 'Dot at the left', 9, 100, [3, 4]),
        registerDot('centre', 'Dot in the middle', 9, 10, [3]),
        registerDot('right', 'Dot at the right', 9, 1, [3, 4]),
        registerDot('bottom-2', 'Dot at the bottom', 8, 10, [2]),
        registerDot('bottom-3', 'Dot at the bottom', 8, 100, [3]),
        registerDot('bottom-4', 'Dot at the bottom', 8, 1000, [4]),
        defaulted(10, 'Circle thickness', 'normal', { id: 'f-register-thickness', step: 1 }),
      ),
      ...only(
        isGuitar,
        {
          kind: 'choice',
          id: 'f-guitar',
          label: 'Chord',
          help: 'A chord whose fingering WinScore’s dictionary knows by its name, or one of your own; the grid with its name or either alone.',
          options: [
            { value: -4, label: 'From the dictionary' },
            { value: -5, label: 'Dictionary, name only' },
            { value: -6, label: 'Dictionary, grid only' },
            { value: WITH_NUT, label: 'Own grid' },
            { value: WITHOUT_NUT, label: 'Own grid without nut' },
            { value: NAME_ONLY, label: 'Own name only' },
          ],
          get: guitarKind,
          set: (kind, p) => (kind <= -4 === isLookedUp(p) ? [[5, kind]] : [[5, kind], ...cleared(8, 9, 10, 11)]),
        },
        choice('f-root', 7, 'Root', ROOTS),
      ),
      choice('f-dictionary-type', 8, 'Type', DICTIONARY_TYPES, { when: isLookedUp, get: (p) => Math.max(1, p(8)) }),
      number(9, 'Fingering', {
        id: 'f-variant',
        help: 'Which of the dictionary’s five fingerings, 0 to 4.',
        when: (p) => isLookedUp(p) && hasGrid(p),
        set: (v) => [[9, clamp(Math.round(v), 0, 4)]],
      }),
      choice('f-chord-type', 8, 'Type', CHORD_TYPES, { when: (p) => isOwnChord(p) && p(7) >= 10 }),
      chordText('f-extension', 9, 'Extension', 'e.g. 7, b9, +5', 'A degree after the chord’s type, with ♭, ♯, +, − or △ (typed ^) before it.', degreeText, parseExtension),
      chordText(
        'f-addition',
        10,
        'Addition',
        'e.g. sus4, add9, (add9)',
        'A suspended or added degree.',
        (v) => `${ADDED[Math.trunc(v / 1000)] ?? ''}${degreeText(v % 1000)}${Math.trunc(v / 1000) === 3 ? ')' : ''}`,
        parseAddition,
      ),
      chordText('f-bass', 11, 'Bass', 'e.g. E, Bb, 9', 'What stands after a slash: a bass note or a degree.', (v) => `${LETTERS[Math.trunc(v / 1000) - 1] ?? ''}${degreeText(v % 1000)}`, parseBass),
      ...only(
        (p) => isOwnChord(p) && hasGrid(p),
        perString(13, 'f-frets', 'Frets', 'x', (p) => fretted(gridStrings(p)), {
          placeholder: 'e.g. x32010',
          help: 'A fret for each string from the lowest: 0 for an open string, x for a muted one, - for no sign.',
        }),
        number(12, 'Fret number', {
          id: 'f-fret-number',
          help: 'The number of the fret written beside the grid.',
          get: (p) => Math.trunc(barreRest(p)),
          set: (v, p) => barreValue(barreFrom(p), barreTo(p), clamp(Math.round(v), 0, 99) + decimals(p(12))),
          note: (v) => (v === 0 ? 'none' : null),
        }),
        pair(
          'Barre',
          number(12, 'from string', { id: 'f-barre-from', get: barreFrom, set: (v, p) => barreValue(clamp(Math.round(v), 0, 9), barreTo(p), barreRest(p)) }),
          number(12, 'to string', { id: 'f-barre-to', get: barreTo, set: (v, p) => barreValue(barreFrom(p), clamp(Math.round(v), 0, 9), barreRest(p)) }),
          { help: 'The strings one finger holds down, counted from the lowest, 1; 0 and 0 for none.' },
        ),
      ),
      perString(18, 'f-fingers', 'Fingers', 't', () => 6, {
        placeholder: 'e.g. -32-1-',
        help: 'A finger for each string from the lowest: 1 to 4, t for the thumb, - for none.',
        when: hasGrid,
      }),
      defaulted(6, 'Size', 'normal (1)', { id: 'f-guitar-size', when: isGuitar }),
    ],
  },
  {
    title: 'Grid and name',
    folded: true,
    settings: [
      ...only(
        hasGrid,
        number(14, 'Strings', { id: 'f-grid-strings', get: gridStrings, set: (v, p) => withStrings(clamp(Math.round(v), 2, 9), p) }),
        number(14, 'Frets shown', { id: 'f-grid-frets', get: gridFrets, set: (v, p) => gridSize(gridStrings(p), clamp(Math.round(v), 1, 9)) }),
        defaulted(17, 'String spacing', 'normal (1)', { id: 'f-string-spacing', get: (p) => Math.abs(p(17)), set: (v, p) => [[17, (p(17) < 0 ? -1 : 1) * Math.abs(v)]] }),
        {
          kind: 'toggle',
          id: 'f-nut',
          label: 'Nut',
          help: 'The thick line at the top of the grid.',
          when: (p) => guitarKind(p) !== WITHOUT_NUT,
          get: (p) => p(17) >= 0,
          set: (on, p) => [[17, on ? (p(17) === -1 ? 0 : Math.abs(p(17))) : -(Math.abs(p(17)) || 1)]],
        },
        number(12, 'Fret number lower', {
          id: 'f-fret-lower',
          get: (p) => tidy(decimals(p(12)) * 10),
          set: (v, p) => [[12, tidy(barre(p) + clamp(v, 0, 9.9) / 10)]],
          note: () => 'frets',
        }),
      ),
      ...only(
        isNamedChord,
        fontSetting('f-font', 'Name’s font', 'Times-Roman', (p) => chordFont(p) || DEFAULT_FONT, (font, p) => [[16, (font === DEFAULT_FONT ? 0 : font * 10) + chordNameSize(p)]], {
          without: [0, MUSIC_FONT],
        }),
        defaulted(16, 'Name’s size', 'normal (1)', { id: 'f-name-size', get: chordNameSize, set: (v, p) => [[16, chordFont(p) * 10 + clamp(v, 0, 9.9)]] }),
        number(19, 'Name moved up', { step: 0.5, when: hasGrid }),
      ),
    ],
  },
  placement(levelSetting('Level'), OFFSET),
  {
    title: 'On the screen',
    folded: true,
    settings: [toggle('f-frame', 26, 'Screen only', -1, { help: 'Draws it blue, on the screen and not in print, as a frame to lay out the page by.' })],
  },
  COLOURS,
];

// ---------------------------------------------------------------------------
// Barlines, braces and brackets (code 14)

const REPEAT_SIGN = -44;
const DASHED_BAR = 7;
const BRACE = 8;
const BRACKET = 9;
const SQUARE_BRACKET = 10;

const BARLINE_TYPES: [number, string][] = [
  [0, 'Single'],
  [1, 'Double'],
  [2, 'Final'],
  [4, 'Start repeat'],
  [3, 'End repeat'],
  [5, 'End and start repeat'],
  [6, 'End and start repeat, two heavy'],
  [DASHED_BAR, 'Dashed'],
  [REPEAT_SIGN, 'With two-bar repeat sign'],
  [BRACE, 'Brace'],
  [BRACKET, 'Bracket'],
  [SQUARE_BRACKET, 'Square bracket'],
];
const ALL_STAVES = 999;
/** The engine leaves out decimals of the type. */
const barType = (p: P) => Math.trunc(p(5));
/** Whether a barline is of one of the types `kinds`. */
const isBarKind = (...kinds: number[]) => (p: P) => kinds.includes(barType(p));
const isRepeat = isBarKind(3, 4, 5, 6);
/** The two-bar repeat sign takes its number, above it, from the barline as a rest does. */
const isRepeatSign = isBarKind(REPEAT_SIGN);
/** Whether the two-bar repeat sign has a number. */
const hasRepeatNumber = (p: P) => isRepeatSign(p) && p(8) !== 0;

/** P16, xyy: levels of the lower and the upper repeat dot. */
const LOWER_DOT = 6;
const UPPER_DOT = 8;
/** The level of the lower repeat dot. */
const lowerDot = (p: P) => (p(16) === 0 ? LOWER_DOT : Math.trunc(p(16) / 100));
/** The level of the upper repeat dot. */
const upperDot = (p: P) => (p(16) === 0 ? UPPER_DOT : Math.trunc(p(16) % 100));
/** P16 for repeat dots at the levels `low` and `high`. */
const dotLevels = (low: number, high: number): Change[] => [[16, low === LOWER_DOT && high === UPPER_DOT ? 0 : low * 100 + clamp(Math.round(high), 0, 99)]];

const BARLINE_SECTIONS: Section[] = [
  {
    title: 'Barline',
    settings: [
      choice('f-barline', 5, 'Type', BARLINE_TYPES, {
        get: barType,
        other: (p) => `Type ${p(5)}`,
        set: (type, p) => {
          const reads8 = (t: number) => (t === BRACKET || t === SQUARE_BRACKET ? 1 : t === DASHED_BAR ? 2 : t === REPEAT_SIGN ? 3 : 0);
          return [[5, type], ...(reads8(type) !== reads8(barType(p)) ? cleared(8, 9) : []), ...((type === REPEAT_SIGN) !== isRepeatSign(p) ? cleared(11, 12) : [])];
        },
      }),
      number(4, 'Staves', {
        help: 'How many staves it connects, from its own upward; 999 reaches the highest staff.',
        get: (p) => Math.abs(p(4)),
        set: (v, p) => [[4, p(4) < 0 ? -Math.abs(v) : Math.abs(v)]],
        note: (v) => (v === ALL_STAVES ? 'up to the highest staff' : null),
      }),
      {
        kind: 'toggle',
        id: 'f-invisible',
        label: 'Invisible',
        help: 'Not printed, but still a barline for Lineup and Justify; dotted on the screen.',
        get: (p) => p(4) < 0,
        set: (on, p) => [[4, on ? -Math.abs(p(4)) : Math.abs(p(4))]],
      },
      defaulted(6, 'Thickness', 'normal', { help: 'Thicker lines show in print only.', when: (p) => barType(p) !== BRACE }),
      defaulted(6, 'Width', 'to suit the height', { id: 'f-brace-width', when: isBarKind(BRACE) }),
      choice('f-bracket-ends', 8, 'Ends', [[0, 'Both'], [1, 'Top'], [2, 'Bottom'], [3, 'None']], { buttons: true, when: isBarKind(BRACKET, SQUARE_BRACKET) }),
      pair('Dashes', defaulted(8, 'length', 'default (1)'), defaulted(9, 'space', 'default (2)'), { when: isBarKind(DASHED_BAR) }),
      number(8, 'Number', {
        id: 'f-repeat-number',
        help: 'The number over the repeat sign; −1 a fermata, −2 one below, −3 G.P.',
        when: isRepeatSign,
        note: (v) => ({ 0: 'none', [-1]: 'a fermata', [-2]: 'a fermata below', [-3]: 'G.P.' })[v] ?? null,
      }),
    ],
  },
  {
    title: 'Placement',
    settings: [
      number(2, 'Lowest staff', { help: 'The staff it starts from.' }),
      POSITION,
      number(7, 'Shift', {
        step: 0.5,
        help: 'Moves braces and brackets at the start of a system without changing their position for Lineup and Justify.',
        get: (p) => p(15) || p(7),
        set: (v) => [
          [7, v],
          [15, 0],
        ],
      }),
    ],
  },
  {
    title: 'Barline details',
    folded: true,
    settings: [
      pair('From and to', defaulted(10, 'bottom', 'default', { step: 1 }), defaulted(11, 'top', 'default', { step: 1 }), {
        help: 'Levels on the lowest and the highest staff between which it is drawn, 3 and 11 for the outer lines.',
        when: (p) => p(4) !== ALL_STAVES && !hasRepeatNumber(p),
      }),
      number(13, 'Bars further apart', { step: 0.1, when: isBarKind(1, 2, 3, 4, 5, 6) }),
      ...only(
        isRepeat,
        number(14, 'Dots further off', { step: 0.1 }),
        defaulted(12, 'Dot size', 'normal (1)'),
        pair(
          'Dot levels',
          number(16, 'lower', { id: 'f-dot-lower', get: lowerDot, set: (v, p) => dotLevels(Math.max(0, Math.round(v)), upperDot(p)) }),
          number(16, 'upper', { id: 'f-dot-upper', get: upperDot, set: (v, p) => dotLevels(lowerDot(p), v) }),
        ),
      ),
      defaulted(17, 'Spaced for size', 'its staff’s size', { help: 'Spaces the bars and dots as on a staff of this size.' }),
      ...only(
        (p) => p(5) < 2 && p(4) >= 0,
        number(18, 'Gap at', {
          step: 5,
          help: 'Leaves a gap in the bar this far up, as for a text between the staves.',
          get: (p) => (p(18) > 1 ? p(18) : tidy(p(18) * 100)),
          set: (v) => [[18, v / 100]],
          note: (v) => (v === 0 ? 'no gap' : '% of the way up'),
        }),
        number(19, 'Gap size', { step: 0.5, when: (p) => p(18) !== 0, note: steps }),
      ),
      ...only(
        hasRepeatNumber,
        number(11, 'Number’s height', { id: 'f-repeat-height', step: 0.5 }),
        defaulted(12, 'Number’s size', 'default', { id: 'f-repeat-size' }),
        number(16, 'Number moved right', { id: 'f-repeat-right', step: 0.5 }),
        { ...digitFont(14), label: 'Number’s font', when: (p: P) => p(8) > 0 },
        defaulted(20, 'Digit spacing', 'normal (1)', { when: (p) => p(8) > 0 }),
      ),
    ],
  },
  COLOURS,
];

// ---------------------------------------------------------------------------
// Text (code 16)

const TEXT_SECTIONS: Section[] = [
  {
    title: 'Text',
    settings: [
      partSize({ help: 'Character size, relative to the staff’s size.' }),
      defaulted(7, 'Height', 'as size', { help: 'Vertical character size, for stretched letters.' }),
      PARTS,
      number(9, 'Rotation', { help: ROTATION_HELP, note: degrees }),
      defaulted(5, 'Spacing', 'normal', { help: 'Spreads or tightens the characters.' }),
      defaulted(10, 'Word space', 'normal', { help: 'Widens or narrows the spaces between words.' }),
    ],
  },
  placement(levelSetting('Level'), number(11, 'Offset', { step: 0.5, help: 'Shifts the text right without changing its position.' })),
  {
    title: 'One font for all',
    folded: true,
    settings: [
      fontSetting(
        'f-font',
        'Font',
        'As in the text',
        (p) => (p(8) === 0 ? DEFAULT_FONT : p(8) >= 1000 ? p(8) - 1000 : p(8)),
        (font) => [[8, font === DEFAULT_FONT ? 0 : font === MUSIC_FONT ? MUSIC_FONT : 1000 + font]],
        { help: 'Overrides every font within the text.' },
      ),
    ],
  },
  COLOURS,
];

// ---------------------------------------------------------------------------
// Key signatures (code 17)

/** The keys by their count of sharps, or of flats below 0, from 7 flats to 7 sharps. */
const MAJOR_KEYS = ['C♭', 'G♭', 'D♭', 'A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯'];
const MINOR_KEYS = ['A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯', 'G♯', 'D♯', 'A♯'];

/** The major and the minor key of `count` sharps, or flats below 0, no more than 7. */
export function keyNames(count: number): { major: string; minor: string } {
  return { major: MAJOR_KEYS[count + 7]!, minor: MINOR_KEYS[count + 7]! };
}

/** The key signatures of P5, from seven sharps to seven flats. */
const KEYS: [number, string][] = Array.from({ length: 15 }, (_, i): [number, string] => {
  const count = 7 - i;
  const signs = count === 0 ? 'None' : `${Math.abs(count)} ${count > 0 ? '♯' : '♭'}`;
  const { major, minor } = keyNames(count);
  return [count, `${signs} · ${major} major / ${minor} minor`];
});

/** How many sharps, or flats below 0, a signature has: P5, whose 100 more is for its look. */
const keyCount = (p: P) => (Math.abs(p(5)) >= 100 ? Math.sign(p(5)) * (Math.abs(p(5)) - 100) : p(5));

/** An irregular signature's accidentals, xyy: accidental x at level yy, up to the first 0. */
const IRREGULAR = [8, 9, 10, 11, 12, 13, 16];
/** Whether the signature has accidentals of its own. */
const isIrregular = (p: P) => Math.trunc(p(8)) !== 0;
/** The clef a signature is written for. */
const keyClef = (p: P): Context['clef'] => ({ p4: 0, p5: p(6) % 100 });

/** An irregular signature's accidentals as note names. */
function irregularText(p: P): string {
  const values = IRREGULAR.map((n) => Math.trunc(p(n)));
  const count = values.indexOf(0);
  return (count < 0 ? values : values.slice(0, count)).map((v) => noteName(v % 100, Math.trunc(v / 100), keyClef(p))).join(' ');
}

/** The changes for accidentals typed as note names, seven at most; null when one cannot be read. */
function parseIrregular(text: string, p: P, ctx: Context): Change[] | null {
  const pitches = text.trim().split(/[\s,]+/).filter(Boolean);
  if (pitches.length > IRREGULAR.length) return null;
  const values = pitches.map((pitch) => {
    // A letter without an octave is the nearest one to the middle line.
    const read = parsePitch(pitch, (n) => (n === 4 ? MIDDLE_LINE : 0), { ...ctx, clef: keyClef(p) });
    const [lvl = -1, accidental = 0] = read?.map(([, v]) => v) ?? [];
    return lvl >= 0 && lvl < 100 && accidental > 0 ? accidental * 100 + lvl : 0;
  });
  return values.includes(0) ? null : IRREGULAR.map((n, i) => [n, values[i] ?? 0]);
}

/** Meters and keys that Lineup and Justify pass over. */
const LEFT_OUT = toggle('f-left-out', 14, 'Left out of spacing', 1, { help: 'Lineup and Justify leave it where it is.', get: (p) => p(14) !== 0 });

const KEY_SECTIONS: Section[] = [
  {
    title: 'Key signature',
    settings: [
      {
        kind: 'choice',
        id: 'f-key',
        label: 'Key',
        help: 'Number of sharps (positive) or flats (negative).',
        options: KEYS.map(([value, label]) => ({ value, label })),
        get: (p) => (isIrregular(p) ? NaN : keyCount(p)),
        set: (k, p) => [[5, Math.abs(p(5)) >= 100 && k !== 0 ? k + 100 * Math.sign(k) : k], ...(isIrregular(p) ? cleared(...IRREGULAR) : [])],
        other: (p) => (isIrregular(p) ? 'Own accidentals' : `${keyCount(p)} accidentals`),
      },
      {
        kind: 'toggle',
        id: 'f-naturals',
        label: 'As naturals',
        help: 'Naturals in the places of these sharps or flats, to cancel a key.',
        when: (p) => keyCount(p) !== 0 && !isIrregular(p),
        get: (p) => Math.abs(p(5)) >= 100,
        set: (on, p) => {
          const k = keyCount(p);
          return [[5, on ? k + 100 * Math.sign(k) : k]];
        },
      },
      {
        kind: 'choice',
        id: 'f-key-clef',
        label: 'For clef',
        help: 'The clef whose lines the accidentals sit on.',
        options: CLEF_TYPES.slice(0, 4).map(([value, label]) => ({ value, label })),
        get: (p) => p(6) % 100,
        set: (c, p) => [[6, c + (p(6) >= 100 ? 100 : 0)]],
        other: (p) => `Clef ${p(6) % 100}`,
      },
      {
        kind: 'toggle',
        id: 'f-small',
        label: 'Cue size',
        get: (p) => p(6) >= 100,
        set: (on, p) => [[6, (p(6) % 100) + (on ? 100 : 0)]],
      },
      defaulted(7, 'Spacing', 'normal', { help: 'Space between the accidentals.' }),
      {
        kind: 'text',
        id: 'f-irregular',
        label: 'Own accidentals',
        placeholder: 'e.g. Bb4 F#5',
        help: 'Up to seven accidentals of an irregular key signature in their order, as pitches in the clef above; empty for a normal key.',
        show: irregularText,
        parse: parseIrregular,
      },
    ],
  },
  placement(OFFSET),
  {
    title: 'More',
    folded: true,
    settings: [levelSetting('Level', { help: 'Moves the whole signature up or down, in scale steps.' }), pixels(10, 'Thickness', 'normal', { when: (p) => !isIrregular(p) }), LEFT_OUT],
  },
  COLOURS,
];

// ---------------------------------------------------------------------------
// Meters (code 18)

const NUMBERS = 0;
const METER_SYMBOL = 91;
/** P5 from 91 on is library symbol 117 - P5: 99 is C, 98 ¢. */
const METER_SYMBOLS = 117;
const COMMON = 99;
const CUT = 98;
/** Whether the meter is two numbers. */
const hasNumbers = (p: P) => p(5) < METER_SYMBOL;
/** What the meter shows: NUMBERS, COMMON, CUT or METER_SYMBOL. */
const meterKind = (p: P) => (hasNumbers(p) ? NUMBERS : p(5) === COMMON || p(5) === CUT ? p(5) : METER_SYMBOL);
/** Whether a second meter follows. */
const hasSecondMeter = (p: P) => hasNumbers(p) && p(8) !== 0;

const METER_SECTIONS: Section[] = [
  {
    title: 'Meter',
    settings: [
      {
        kind: 'choice',
        id: 'f-meter',
        label: 'Shows',
        buttons: true,
        options: [
          { value: NUMBERS, label: 'Numbers' },
          { value: COMMON, label: 'C' },
          { value: CUT, label: '¢' },
          { value: METER_SYMBOL, label: 'Other' },
        ],
        get: meterKind,
        set: (kind) => {
          if (kind === METER_SYMBOL) return [[5, METER_SYMBOL]];
          return kind === NUMBERS
            ? [
                [5, 4],
                [6, 4],
              ]
            : [
                [5, kind],
                [6, 1],
              ];
        },
      },
      pair('Meter', number(5, 'top', { note: (v) => (v === 0 ? 'none' : null) }), number(6, 'bottom'), { when: hasNumbers, help: 'Top and bottom number; top 0 shows a single number in the middle.' }),
      pair('Added', number(8, 'top'), number(9, 'bottom'), {
        when: hasNumbers,
        help: 'A second meter joined by a plus, as in 3/4 + 2/8; bottom 0 shares the first one’s.',
      }),
      number(5, 'Symbol', {
        id: 'f-meter-symbol',
        help: 'One of the library symbols 1 to 26.',
        when: (p) => meterKind(p) === METER_SYMBOL,
        get: (p) => METER_SYMBOLS - p(5),
        set: (v) => [[5, METER_SYMBOLS - clamp(Math.round(v), 1, METER_SYMBOLS - METER_SYMBOL)]],
        note: (v, _p, ctx) => ctx.symbolName(v),
      }),
      defaulted(7, 'Size', 'normal (1)'),
    ],
  },
  placement(OFFSET),
  {
    title: 'More',
    folded: true,
    settings: [
      ...only(
        hasSecondMeter,
        toggle('f-no-plus', 12, 'Without plus', 1, { get: (p) => p(12) !== 0 }),
        number(10, 'Added moved right', { id: 'f-plus-right', step: 0.5, help: 'Moves the plus and the added meter.' }),
        number(11, 'Space after plus', { step: 0.5, help: 'Moves the added meter alone.' }),
      ),
      ...only(
        hasNumbers,
        digitFont(13),
        pixels(16, 'Digit thickness', 'normal', { help: 'Print pixels (1/600 inch) wider than normal; below 0 thinner.' }),
        defaulted(20, 'Digit spacing', 'normal (1)'),
        number(19, 'Rotation', { help: ROTATION_HELP, note: degrees }),
      ),
      pixels(10, 'Thickness', 'normal', { when: (p) => !hasNumbers(p) }),
      levelSetting('Level', { help: 'Moves the meter up or down, in scale steps.' }),
      LEFT_OUT,
    ],
  },
  COLOURS,
];

// ---------------------------------------------------------------------------

const BY_CODE: Record<number, Section[]> = {
  1: NOTE_SECTIONS,
  2: REST_SECTIONS,
  3: CLEF_SECTIONS,
  4: LINE_SECTIONS,
  5: SLUR_SECTIONS,
  6: BEAM_SECTIONS,
  7: CODE7_SECTIONS,
  8: STAFF_SECTIONS,
  9: SYMBOL_SECTIONS,
  10: NUMBER_SECTIONS,
  11: USER_SYMBOL_SECTIONS,
  12: BOX_SECTIONS,
  14: BARLINE_SECTIONS,
  15: PICTURE_SECTIONS,
  16: TEXT_SECTIONS,
  17: KEY_SECTIONS,
  18: METER_SECTIONS,
};

const GENERIC: Section[] = [placement(number(4, 'Level'))];

/** The settings of items with code `code`. */
export function sectionsFor(code: number): Section[] {
  return BY_CODE[code] ?? GENERIC;
}

/**
 * The settings that items of every one of `codes` have, the very same ones
 * (a staff, a position), in the first code's sections and order.
 */
export function sharedSections(codes: number[]): Section[] {
  const [first = GENERIC, ...rest] = codes.map(sectionsFor);
  const everywhere = (s: Setting) => rest.every((sections) => sections.some((section) => section.settings.includes(s)));
  return first.map((section) => ({ ...section, settings: section.settings.filter(everywhere) })).filter((section) => section.settings.length > 0);
}

/** Whether a value matches an option, allowing for single precision (P5 = 0.88). */
export function sameValue(a: number, b: number): boolean {
  return a === b || Math.abs(a - b) < 1e-4;
}

/** The changes that choose `value` for a list, buttons or a box; none where it is chosen already. */
export function choose(s: ChoiceSetting | ToggleSetting, value: number | boolean, p: P): Change[] {
  if (s.kind === 'toggle') return s.get(p) === value ? [] : s.set(value === true, p);
  return sameValue(s.get(p), Number(value)) ? [] : s.set(Number(value), p);
}

/** Whether a setting reads otherwise than with every parameter at its default. */
export function isSet(s: Setting, p: P, ctx: Context): boolean {
  const unset: P = (n) => (n === 1 ? p(1) : 0);
  const blank: Context = { ...ctx, exact: () => 0 };
  switch (s.kind) {
    case 'pair':
      return s.fields.some((field) => isSet(field, p, ctx));
    case 'text':
      return s.show(p, ctx) !== s.show(unset, blank);
    case 'number':
      return !sameValue(s.get(p), s.get(unset));
    default:
      return s.get(p) !== s.get(unset);
  }
}

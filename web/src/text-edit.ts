// Editing a text on the page: it stands there in its own font and size while
// it is typed, drawn by score-render as it will be, with a cursor and a
// selection between its characters. The keyboard goes to an input nobody
// sees, at the cursor, which gives typing, selecting, copying, dead keys and
// input methods as everywhere; the pointer places the cursor on the page.
// SCORE's font codes (`_02`) do not show: every character has its font, set
// by the bar above the page or ⌘B and ⌘I. A code typed out becomes the font.
import { fontCodes, fontPrefix } from './commands';
import type { Box, DisplayList } from './display';
import { ascent } from './fonts';
import type { Client } from './interaction';
import { MOD } from './menu';
import { toDevice, toPage, type Point, type Transform } from './view';

/** Characters with the font of each (nn of `_nn`, plus 100 for an outline font `__nn`). */
export interface Styled {
  text: string;
  /** By UTF-16 unit, as `text` is indexed. */
  fonts: number[];
}

const FONT_CODE = /_(_?)(\d\d)/y;

const codeOf = (font: number) => (font >= 100 ? '_' : '') + fontPrefix(font % 100);

/** Reads SCORE's font codes out of `coded`, which starts in `font`; `last` is the font it ends in. */
export function parseCodes(coded: string, font: number): Styled & { last: number } {
  let text = '';
  const fonts: number[] = [];
  for (let i = 0; i < coded.length; ) {
    FONT_CODE.lastIndex = i;
    const code = FONT_CODE.exec(coded);
    if (code) {
      font = Number(code[2]) + (code[1] ? 100 : 0);
      i = FONT_CODE.lastIndex;
    } else {
      text += coded[i++]!;
      fonts.push(font);
    }
  }
  return { text, fonts, last: font };
}

/** `styled` with SCORE's font codes, `font` in front when it is empty, and where each of its characters (and its end) lies in that. */
export function writeCodes({ text, fonts }: Styled, font: number): { coded: string; at: number[] } {
  let coded = text ? '' : codeOf(font);
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (i === 0 || fonts[i] !== fonts[i - 1]) coded += codeOf(fonts[i]!);
    at.push(coded.length);
    coded += text[i];
  }
  at.push(coded.length);
  return { coded, at };
}

/** `old` after its field came to hold `text` with the cursor at `cursor`: what was put in has `font`, the rest keeps its own. */
export function retyped(old: Styled, text: string, cursor: number, font: number): Styled {
  const most = Math.min(old.text.length, text.length);
  let tail = text.length - cursor;
  if (tail > most || old.text.slice(old.text.length - tail) !== text.slice(cursor)) {
    tail = 0;
    while (tail < most && old.text[old.text.length - 1 - tail] === text[text.length - 1 - tail]) tail++;
  }
  let head = 0;
  while (head < most - tail && old.text[head] === text[head]) head++;
  const added = new Array<number>(text.length - tail - head).fill(font);
  return { text, fonts: [...old.fonts.slice(0, head), ...added, ...old.fonts.slice(old.text.length - tail)] };
}

/** A face of a font family. */
export interface FontFace {
  font: number;
  family: string;
  bold: boolean;
  italic: boolean;
}

type Style = 'bold' | 'italic';

/** A text drawn as typed so far. */
export interface Typed {
  list: DisplayList;
  /** Where the cursor stands before each UTF-16 unit of the coded text and at its end: x, y on the baseline, page coordinates. */
  carets: Int32Array;
  /** The character height, and the angle in tenths of a degree. */
  height: number;
  escapement: number;
}

/** A line of text on the page: its ends on the baseline, as text runs place their strings, and how those are drawn. */
export interface TextLine {
  from: Point;
  to: Point;
  height: number;
  /** Tenths of a degree, clockwise. */
  escapement: number;
  font: string;
}

/** A character cell's reach above and below the baseline, in em, as display.ts has it. */
const ABOVE = 0.8;
const BELOW = 0.25;

const angleOf = (line: Pick<TextLine, 'escapement'>) => (line.escapement / 10) * (Math.PI / 180);

/** How far page point `at` lies along `line` from its start, and above its baseline; paint.ts turns glyphs about a point an ascent above that. */
function onLine(line: TextLine, at: Point): { along: number; above: number } {
  const [sin, cos] = [Math.sin(angleOf(line)), Math.cos(angleOf(line))];
  const pivot = ascent(line);
  const [dx, dy] = [at.x - line.from.x, at.y - line.from.y - pivot];
  return { along: dx * cos - dy * sin, above: dx * sin + dy * cos + pivot };
}

/** Whether page point `at` is on `line` or within `slack` of it. */
export function covers(line: TextLine, at: Point, slack: number): boolean {
  const { along, above } = onLine(line, at);
  const length = Math.hypot(line.to.x - line.from.x, line.to.y - line.from.y);
  return along >= -slack && along <= length + slack && above >= -BELOW * line.height - slack && above <= ABOVE * line.height + slack;
}

/** What is edited. */
export interface Target {
  /** Its characters with their font codes; '' for a new text. */
  text: string;
  /** The font it starts in without a code. */
  font: number;
  /** Draws it with other characters; null when it is gone. */
  draw(coded: string): Typed | null;
  /** The end: the new characters with their codes, '' when none are left, null when nothing is to change; and the font it ended in. */
  done(coded: string | null, font: number): void;
}

export interface TextEditor {
  readonly active: boolean;
  /** The text as typed so far, to be drawn in place of its item. */
  readonly drawn: DisplayList | null;
  /** Edits `target` with the cursor at client point `at`, or at its end. */
  begin(target: Target, at: Client | null): void;
  /** Ends the editing, if any: with the text as typed, or as it was. */
  end(keep: boolean): void;
  /** Draws the text again after the score changed around it. */
  refresh(): void;
  undo(): void;
  redo(): void;
  /** Puts the cursor and the selection where the text is now (scroll, zoom). */
  follow(): void;
}

export interface TextEditHooks {
  stage: HTMLElement;
  viewport: HTMLElement;
  /** The bar above the page, whose controls do not end the editing. */
  bar: HTMLElement;
  faces(): FontFace[];
  transform(): Transform;
  /** Shows the bar's controls while a text is edited; null puts the mode's own back. */
  showBar(controls: Node[] | null): void;
  /** The text is drawn anew. */
  changed(): void;
  /** Scrolls a box of the page into view. */
  reveal(box: Box): void;
  /** The pointer is over the text. */
  over(): void;
}

/** The pointer takes the text from this far around it, in CSS pixels. */
const REACH_PX = 5;
const MULTI_CLICK_MS = 400;
/** Typing without a pause this long is one step of undo. */
const PAUSE_MS = 800;

interface Snapshot extends Styled {
  start: number;
  end: number;
}

interface Session {
  target: Target;
  input: HTMLInputElement;
  caret: HTMLElement;
  range: HTMLElement;
  value: Styled;
  /** The coded text at the start, and as last drawn with its characters' places in it. */
  before: string;
  coded: string;
  at: number[];
  typed: Typed;
  /** The font of an empty text. */
  font: number;
  /** A font chosen with nothing selected, for what is typed at `at` next. */
  pen: { at: number; font: number } | null;
  /** The selection the last change left, which its undo step remembers. */
  selected: { start: number; end: number };
  past: Snapshot[];
  future: Snapshot[];
  /** The last change, which the next one joins if it is alike and follows at once. */
  last: { kind: string; time: number };
  /** The index a pointer press began at, while it is down. */
  press: number | null;
  /** The last press, for double and triple clicks. */
  click: { x: number; y: number; time: number; count: number };
  /** Whether the bar has the pointer or the keyboard for a moment. */
  inBar: boolean;
  resized: ResizeObserver;
}

const isMac = MOD === '⌘';

export function createTextEditor(hooks: TextEditHooks): TextEditor {
  let session: Session | null = null;
  const dpr = () => window.devicePixelRatio || 1;

  // -------------------------------------------------------------------------
  // Where things are

  /** Caret `i` on the page, as a text run's string. */
  const caretAt = (s: Session, i: number): Point => {
    const n = s.at[i]!;
    return { x: s.typed.carets[2 * n]!, y: s.typed.carets[2 * n + 1]! };
  };

  const lineOf = (s: Session): TextLine => ({
    from: caretAt(s, 0),
    to: caretAt(s, s.value.text.length),
    height: s.typed.height,
    escapement: s.typed.escapement,
    font: s.typed.list.texts[0]?.font ?? '',
  });

  /** How far along the text caret `i` stands from its start. */
  const along = (s: Session, i: number) => {
    const [from, to] = [caretAt(s, 0), caretAt(s, i)];
    return (to.x - from.x) * Math.cos(angleOf(s.typed)) - (to.y - from.y) * Math.sin(angleOf(s.typed));
  };

  const pageAt = (at: Client) => {
    const origin = hooks.stage.getBoundingClientRect();
    return toPage(hooks.transform(), (at.x - origin.left) * dpr(), (at.y - origin.top) * dpr());
  };

  const contains = (s: Session, at: Client) => covers(lineOf(s), pageAt(at), (REACH_PX * dpr()) / hooks.transform().k);

  const nearest = (s: Session, at: Client) => {
    const x = onLine(lineOf(s), pageAt(at)).along;
    const distances = s.at.map((_, i) => Math.abs(along(s, i) - x));
    return distances.indexOf(Math.min(...distances));
  };

  const selection = (s: Session) => ({ start: s.input.selectionStart ?? 0, end: s.input.selectionEnd ?? 0 });

  const follow = () => {
    const s = session;
    if (!s) return;
    const { start, end } = selection(s);
    const t = hooks.transform();
    const scale = t.k / dpr();
    const [above, height] = [ABOVE * s.typed.height * scale, (ABOVE + BELOW) * s.typed.height * scale];
    const drop = ascent(lineOf(s)) * scale;
    const onStage = (i: number) => {
      const p = toDevice(t, caretAt(s, i).x, caretAt(s, i).y);
      return { x: p.x / dpr(), y: p.y / dpr() };
    };
    const put = (element: HTMLElement, i: number) => {
      const p = onStage(i);
      element.style.transform = `translate(${p.x}px, ${p.y - drop}px) rotate(${angleOf(s.typed)}rad) translate(0, ${drop - above}px)`;
      element.style.height = `${height}px`;
    };
    const cursor = s.input.selectionDirection === 'backward' ? start : end;
    put(s.caret, cursor);
    put(s.range, start);
    s.range.style.width = `${(along(s, end) - along(s, start)) * scale}px`;
    s.caret.hidden = start !== end;
    s.range.hidden = start === end;
    // At the cursor, where input methods open their lists and phones scroll to.
    const p = onStage(cursor);
    Object.assign(s.input.style, { left: `${p.x}px`, top: `${p.y - above}px`, height: `${height}px` });
  };

  /** Scrolls the cursor into view. */
  const reveal = () => {
    const s = session;
    if (!s) return;
    const { x, y } = caretAt(s, selection(s).end);
    const { height } = s.typed;
    hooks.reveal({ x0: x - height / 4, x1: x + height / 4, y0: y - BELOW * height, y1: y + ABOVE * height });
  };

  // -------------------------------------------------------------------------
  // Fonts

  /** The fonts of what is selected, or of what would be typed at the cursor. */
  const current = (s: Session): number[] => {
    const { start, end } = selection(s);
    if (start !== end) return [...new Set(s.value.fonts.slice(start, end))];
    if (s.pen?.at === start) return [s.pen.font];
    return [s.value.fonts[start - 1] ?? s.value.fonts[0] ?? s.font];
  };

  const faceOf = (font: number) => hooks.faces().find((f) => f.font === font % 100);

  /** `font` with or without `style`, where its family has that face. */
  const styled = (font: number, style: Style, on: boolean): number => {
    const face = faceOf(font);
    const wanted = face && { ...face, [style]: on };
    const found = wanted && hooks.faces().find((f) => f.family === wanted.family && f.bold === wanted.bold && f.italic === wanted.italic);
    return found ? found.font + (font >= 100 ? 100 : 0) : font;
  };

  /** Gives the selection, or what is typed next, the fonts `change` makes of its own. */
  const setFonts = (change: (font: number) => number) => {
    const s = session;
    if (!s) return;
    const { start, end } = selection(s);
    if (start === end) {
      s.pen = { at: start, font: change(current(s)[0]!) };
      if (s.value.text === '') {
        s.font = s.pen.font;
        draw(s);
      }
      showFonts(s);
      return;
    }
    remember(s, 'font');
    s.value = { text: s.value.text, fonts: s.value.fonts.map((f, i) => (i >= start && i < end ? change(f) : f)) };
    draw(s);
    showFonts(s);
  };

  const toggle = (style: Style) => {
    const s = session;
    if (!s) return;
    const on = !current(s).every((f) => faceOf(f)?.[style]);
    setFonts((f) => styled(f, style, on));
  };

  const fontMenu = document.createElement('select');
  fontMenu.id = 'type-font';
  fontMenu.title = 'Font';
  const styleButton = (style: Style, label: string, title: string) => {
    const button = Object.assign(document.createElement('button'), { type: 'button', textContent: label, title, className: `style-${style}` });
    // The keyboard stays with the text.
    button.addEventListener('mousedown', (e) => e.preventDefault());
    button.addEventListener('click', () => {
      toggle(style);
      session?.input.focus();
    });
    return button;
  };
  const styles = { bold: styleButton('bold', 'B', `Bold (${MOD}B)`), italic: styleButton('italic', 'I', `Italic (${MOD}I)`) };
  fontMenu.addEventListener('change', () => {
    const font = Number(fontMenu.value);
    session?.input.focus();
    setFonts(() => font);
  });
  fontMenu.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' && e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation();
    session?.input.focus();
  });
  fontMenu.addEventListener('blur', (e) => {
    const s = session;
    if (s && e.relatedTarget && e.relatedTarget !== s.input && !hooks.bar.contains(e.relatedTarget as Node)) end(true);
  });

  const node = (tag: string, className: string, ...children: (Node | string)[]) => {
    const made = document.createElement(tag);
    made.className = className;
    made.append(...children);
    return made;
  };
  const controls = [
    node('span', 'tool-name', 'Text'),
    node('span', 'tool-group', node('span', 'tool-group-label', 'Font'), fontMenu),
    node('span', 'segmented', styles.bold, styles.italic),
    node('span', 'tool-hint', 'Enter or a click elsewhere ends · Esc cancels'),
  ];

  /** The bar says the font at the cursor or of the selection. */
  const showFonts = (s: Session) => {
    const fonts = current(s);
    const listed = fontCodes().map((f) => ({ code: f.code, name: f.name }));
    const other = fonts.filter((f) => !listed.some((l) => l.code === f)).map((f) => ({ code: f, name: faceOf(f)?.family ?? '' }));
    fontMenu.replaceChildren(...[...listed, ...other].map((f) => new Option(`${codeOf(f.code)} ${f.name}`, String(f.code))));
    if (fonts.length > 1) fontMenu.prepend(new Option('Mixed', ''));
    fontMenu.value = fonts.length > 1 ? '' : String(fonts[0]);
    for (const style of ['bold', 'italic'] as const) {
      styles[style].setAttribute('aria-pressed', String(fonts.every((f) => faceOf(f)?.[style])));
      styles[style].disabled = fonts.every((f) => styled(f, style, true) === styled(f, style, false));
    }
  };

  // -------------------------------------------------------------------------
  // Changes

  const draw = (s: Session) => {
    const { coded, at } = writeCodes(s.value, s.font);
    const typed = s.target.draw(coded);
    if (!typed) {
      end(false);
      return;
    }
    Object.assign(s, { coded, at, typed });
    hooks.changed();
    follow();
  };

  /** Keeps the text as it is before a change of `kind` as a step to undo to. */
  const remember = (s: Session, kind: string) => {
    const now = performance.now();
    const joins = kind !== 'font' && s.last.kind === kind && now - s.last.time < PAUSE_MS && s.past.length > 0;
    if (!joins) s.past.push({ ...s.value, ...s.selected });
    s.future = [];
    s.last = { kind, time: now };
  };

  const restore = (from: Snapshot[], to: Snapshot[]) => {
    const s = session;
    const step = from.pop();
    if (!s || !step) return;
    to.push({ ...s.value, ...selection(s) });
    s.value = { text: step.text, fonts: step.fonts };
    s.last = { kind: '', time: 0 };
    s.pen = null;
    s.input.value = step.text;
    s.input.setSelectionRange(step.start, step.end);
    s.selected = { start: step.start, end: step.end };
    draw(s);
    showFonts(s);
  };
  const undo = () => session && restore(session.past, session.future);
  const redo = () => session && restore(session.future, session.past);

  const typedInto = (s: Session, kind: string, composing: boolean) => {
    const cursor = s.input.selectionEnd ?? s.input.value.length;
    const { start, end: finish } = s.selected;
    const font = s.pen?.at === start ? s.pen.font : (s.value.fonts[finish > start ? start : start - 1] ?? s.value.fonts[0] ?? s.font);
    remember(s, kind);
    s.value = retyped(s.value, s.input.value, cursor, font);
    s.pen = null;
    if (!composing && /_\d\d/.test(s.value.text)) {
      // A font code typed or pasted: the font from there on, as SCORE reads it.
      const { coded, at } = writeCodes(s.value, s.font);
      const before = parseCodes(coded.slice(0, at[cursor]), s.font);
      const { text, fonts, last } = parseCodes(coded, s.font);
      s.value = { text, fonts };
      if (text === '') s.font = last;
      s.input.value = text;
      s.input.setSelectionRange(before.text.length, before.text.length);
      s.pen = { at: before.text.length, font: before.last };
    }
    s.selected = selection(s);
    draw(s);
    reveal();
    if (session) showFonts(s);
  };

  const onSelection = () => {
    const s = session;
    if (!s || document.activeElement !== s.input) return;
    const now = selection(s);
    if (now.start === s.selected.start && now.end === s.selected.end && s.value.text === s.input.value) {
      follow();
      return;
    }
    // While the field holds what `input` has yet to tell, its own handler follows.
    if (s.value.text !== s.input.value) return;
    s.selected = now;
    s.last = { kind: '', time: 0 };
    // The cursor shows at once where it went, then blinks again.
    s.caret.style.animation = 'none';
    void s.caret.offsetWidth;
    s.caret.style.animation = '';
    follow();
    reveal();
    showFonts(s);
  };

  // -------------------------------------------------------------------------
  // The pointer and the keyboard

  /** Selects from index `from` to `to`, where the cursor is. */
  const choose = (s: Session, from: number, to: number) => {
    s.input.setSelectionRange(Math.min(from, to), Math.max(from, to), to < from ? 'backward' : 'forward');
    onSelection();
  };

  const wordAt = (text: string, i: number): [number, number] => {
    const kind = (c: string | undefined) => (c === undefined ? null : /[\p{L}\p{N}\p{M}'’]/u.test(c) ? 'word' : /\s/.test(c) ? 'space' : 'sign');
    const wanted = kind(text[i]) === 'word' || i === 0 ? kind(text[i]) : kind(text[i - 1]);
    let [from, to] = [i, i];
    while (from > 0 && kind(text[from - 1]) === wanted) from--;
    while (to < text.length && kind(text[to]) === wanted) to++;
    return [from, to];
  };

  const onPage = (e: Event) => hooks.viewport.contains(e.target as Node);

  const onPointerDown = (e: PointerEvent) => {
    const s = session;
    if (!s) return;
    if (hooks.bar.contains(e.target as Node)) {
      s.inBar = true;
      return;
    }
    // The page may be moved while typing.
    if (onPage(e) && (e.button === 1 || (e.button === 0 && (e.metaKey || e.ctrlKey)))) return;
    const at = { x: e.clientX, y: e.clientY };
    if (e.button !== 0 || !onPage(e) || !contains(s, at)) {
      end(true);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const near = e.timeStamp - s.click.time < MULTI_CLICK_MS && Math.hypot(at.x - s.click.x, at.y - s.click.y) < REACH_PX;
    s.click = { ...at, time: e.timeStamp, count: near ? s.click.count + 1 : 1 };
    const i = nearest(s, at);
    s.input.focus({ preventScroll: true });
    if (s.click.count === 2) choose(s, ...wordAt(s.value.text, i));
    else if (s.click.count > 2) choose(s, 0, s.value.text.length);
    else {
      const now = selection(s);
      s.press = e.shiftKey ? (s.input.selectionDirection === 'backward' ? now.end : now.start) : i;
      choose(s, s.press, i);
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    const s = session;
    if (!s) return;
    const at = { x: e.clientX, y: e.clientY };
    if (s.press !== null) {
      e.stopPropagation();
      choose(s, s.press, nearest(s, at));
    } else if (e.buttons === 0 && onPage(e) && contains(s, at)) {
      e.stopPropagation();
      hooks.viewport.style.cursor = 'text';
      hooks.over();
    } else if (hooks.viewport.style.cursor === 'text') hooks.viewport.style.cursor = '';
  };

  const onPointerUp = (e: PointerEvent) => {
    if (!session || session.press === null) return;
    e.stopPropagation();
    session.press = null;
  };

  // A press on the page while a text is edited is in the text (another one has ended it): the keyboard stays with it.
  const onMouseDown = (e: MouseEvent) => {
    if (session && onPage(e)) e.preventDefault();
  };
  const onDoubleClick = (e: MouseEvent) => {
    if (session && onPage(e)) e.stopPropagation();
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    const command = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    const key = e.key.toLowerCase();
    const action = !command
      ? { enter: () => end(true), escape: () => end(false) }[key]
      : e.altKey
        ? undefined
        : { b: () => toggle('bold'), i: () => toggle('italic'), z: () => (e.shiftKey ? redo() : undo()), y: redo }[key];
    if (action) {
      e.preventDefault();
      e.stopPropagation();
      action();
      // Saving, printing and opening take the text as typed.
    } else if (command && ['s', 'p', 'o'].includes(key)) end(true);
  };

  /** Keys typed after the bar let go of the keyboard belong to the text. */
  const onStrayKey = () => {
    if (session && document.activeElement === document.body && !document.querySelector('dialog[open]')) session.input.focus();
  };

  const listeners: [string, (e: never) => void][] = [
    ['pointerdown', onPointerDown],
    ['pointermove', onPointerMove],
    ['pointerup', onPointerUp],
    ['pointercancel', onPointerUp],
    ['mousedown', onMouseDown],
    ['dblclick', onDoubleClick],
    ['selectionchange', onSelection],
    ['keydown', onStrayKey],
  ];

  const begin = (target: Target, at: Client | null) => {
    end(true);
    const value = parseCodes(target.text, target.font);
    const { coded, at: places } = writeCodes(value, target.font);
    const typed = target.draw(coded);
    if (!typed) return;
    const input = Object.assign(document.createElement('input'), { className: 'type-input', value: value.text, spellcheck: false, autocomplete: 'off', autocapitalize: 'off' });
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('aria-label', 'Text');
    const s: Session = {
      target,
      input,
      caret: node('div', 'type-caret'),
      range: node('div', 'type-range'),
      value: { text: value.text, fonts: value.fonts },
      before: coded,
      coded,
      at: places,
      typed,
      font: target.font,
      pen: null,
      selected: { start: 0, end: 0 },
      past: [],
      future: [],
      last: { kind: '', time: 0 },
      press: null,
      click: { x: 0, y: 0, time: -Infinity, count: 0 },
      inBar: false,
      // An on-screen keyboard leaves less of the page.
      resized: new ResizeObserver(() => reveal()),
    };
    session = s;
    hooks.stage.append(s.range, s.caret, input);
    listeners.forEach(([type, listener]) => document.addEventListener(type, listener as EventListener, true));
    input.addEventListener('selectionchange', onSelection);
    input.addEventListener('keydown', onKey);
    input.addEventListener('input', (e) => typedInto(s, (e as InputEvent).inputType, (e as InputEvent).isComposing));
    input.addEventListener('beforeinput', (e) => {
      const step = { historyUndo: undo, historyRedo: redo }[e.inputType];
      if (!step) {
        // `selectionchange` comes late: a key may follow the one that moved the cursor before it does.
        const now = selection(s);
        if (now.start !== s.selected.start || now.end !== s.selected.end) s.last = { kind: '', time: 0 };
        s.selected = now;
        return;
      }
      e.preventDefault();
      step();
    });
    input.addEventListener('focus', () => (s.inBar = false));
    input.addEventListener('blur', (e) => {
      // Another window, or the bar for a moment: the text waits.
      if (session !== s || s.press !== null || s.inBar || !document.hasFocus() || hooks.bar.contains(e.relatedTarget as Node | null)) return;
      end(true);
    });
    hooks.showBar(controls);
    input.focus({ preventScroll: true });
    const cursor = at && value.text ? nearest(s, at) : value.text.length;
    input.setSelectionRange(cursor, cursor);
    s.selected = { start: cursor, end: cursor };
    hooks.changed();
    follow();
    showFonts(s);
    s.resized.observe(hooks.stage);
  };

  const end = (keep: boolean) => {
    const s = session;
    if (!s) return;
    session = null;
    s.resized.disconnect();
    listeners.forEach(([type, listener]) => document.removeEventListener(type, listener as EventListener, true));
    [s.input, s.caret, s.range].forEach((element) => element.remove());
    if (hooks.viewport.style.cursor === 'text') hooks.viewport.style.cursor = '';
    const blank = s.value.text.trim() === '';
    const changed = keep && s.coded !== s.before && !(blank && s.target.text === '');
    s.target.done(changed ? (blank ? '' : s.coded) : null, s.value.fonts.at(-1) ?? s.font);
    hooks.showBar(null);
  };

  return {
    get active() {
      return session !== null;
    },
    get drawn() {
      return session?.typed.list ?? null;
    },
    begin,
    end,
    refresh: () => {
      if (session) draw(session);
    },
    undo,
    redo,
    follow,
  };
}

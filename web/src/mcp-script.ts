// run_script, the MCP tool with which an assistant writes code instead of
// calling the other tools one at a time: a function body of JavaScript, run
// in the page against `score`, an API over the page shown, as one undo step.
// It is for edits that are worked out (transpose a passage, a mark under
// every first beat, respacing) and for reading and analysing the whole page,
// where single tool calls would carry every item through the assistant.
//
// The code runs synchronously in the page, with the page's rights: no
// sandbox, which is why the desktop app's MCP dialog has a switch for it.
// Every read goes to the score as it is at that moment (an item is its id,
// read afresh), so reads follow the script's own edits; whatever throws undoes
// all of it.
import type { Editor } from './editor';
import { messageOf } from './errors';
import { factsOf } from './insertion';
import { clefName, LINE_START, matching, readSummaries } from './items';
import type { McpHost } from './mcp';
import { count, itemFrom, noteFrom, num, numOr, parametersFrom, record, text } from './mcp-args';
import { adding, changesFor, deleteItems, fullItem, idsOf, indexById, insertText, listedItem, moveItems, MOST_STAVES, reporting, runCommand } from './mcp-items';
import { trimmed } from './mcp-settings';
import { memoLast } from './memo';
import { readStaves } from './staves';
import type { Score } from './wasm/score_web.js';

/** How long a script may keep calling the API, in milliseconds. */
const TIME_LIMIT = 20_000;
/** At most this many characters of the result and the log go back. */
const MAX_OUTPUT = 100_000;
/** A script's log takes this many lines; the rest are left out. */
const MAX_LOG_LINES = 500;

/** What run_script says of itself: the whole of its API. */
export const SCRIPT_DESCRIPTION = `Runs JavaScript in Keaton against the page shown, as one undo step: for edits that are worked out or touch many items (transpose a passage, a mark under every first beat, respacing) and for reading or analysing the whole page, instead of many single tool calls. code is the body of a function, run synchronously (no await) with score and console; what it returns comes back as JSON, with what console.log wrote. If it throws, everything it changed is undone; the window shows the result at once.

score:
- items({staff, code, from, to}) → items in file order (code: 1 note, 2 rest, 3 clef, 5 slur/tie, 6 beam, 9 symbol, 14 barline, 16 text, 17 key signature, 18 meter …, or a list of codes; from/to: a P3 range); item(id); selection()
- staves() → [{staff, lines, clef}]; clefAt(staff, position) → "treble", "bass", "alto", "tenor" or "percussion"
- addNote({staff, position, pitch, duration, dots, accidental, stem, size}) → item, as add_notes takes a note (pitch "F#4" or "rest", read in the clef there)
- insert({word, staff, position, level, set} or {params}) → item, as insert_items; insertText({text, staff, position, level, font}) → items
- command(line, {items, answers}) → {messages, question}, as run_command (an edit word on items, or LJ, M … answered in turn)
- delete(items); select(items): what the window selects afterwards
An item has id, code, kind, staff, p3, p4, params ([P1, P2 …]), p(n) (Pn), settings (the panel's, as get_items: {Pitch: "F♯4", Value: "Eighth", Stem: "Up" …}), text, summary; and set({Pitch: "G4", Value: "Half"}), setParams({5: 20}), move(dx, dy, staves), setText(text), delete(). Its fields are read afresh each time, so they follow edits; items and ids may be given alike wherever items are taken.

Example, a third up on staff 2 (accidentals as they were): for (const n of score.items({staff: 2, code: 1})) n.move(0, 2); return score.items({staff: 2, code: 1}).map((n) => n.summary);
Scripts must finish quickly; one that loops without calling score cannot be stopped.`;

/** The JSON Schema of run_script's arguments. */
export const SCRIPT_SCHEMA = {
  type: 'object',
  properties: {
    code: { type: 'string', description: 'The body of a function of score and console; may return a value' },
    label: { type: 'string', description: 'The undo step\'s name in the window (default "Script")' },
  },
  required: ['code'],
};

/** What a script hands back: the undo step's name (null when it changed nothing), its value as plain data, its log and what the engine reported. */
export interface ScriptOutcome {
  step: string | null;
  value: unknown;
  log: string[];
  engine: string[];
}

/** A script that failed, which left the score as it was: what it threw, and its log up to there. */
export class ScriptError extends Error {
  readonly log: string[];
  constructor(message: string, log: string[]) {
    super(message);
    this.log = log;
  }
}

/** A value for the log, as console.log would show it. */
export function logText(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** The line in the script where `err` was thrown, where the engine says it (V8: "<anonymous>:LINE:COL", two lines below the body's start). */
export function lineOf(err: unknown): number | null {
  const stack = err instanceof Error ? (err.stack ?? '') : '';
  const line = Number(/<anonymous>:(\d+):\d+/.exec(stack)?.[1] ?? 0) - 2;
  return line > 0 ? line : null;
}

/** Text of at most MAX_OUTPUT characters. */
export function clipped(text: string): string {
  return text.length <= MAX_OUTPUT ? text : `${text.slice(0, MAX_OUTPUT)}\n… (${text.length - MAX_OUTPUT} more characters: return less)`;
}

/** `value`, what a script returned, as plain data: what JSON keeps of it, null for nothing. Throws for a promise, which nobody would wait for. */
export function plainData(value: unknown): unknown {
  if (value !== null && typeof value === 'object' && typeof (value as { then?: unknown }).then === 'function') {
    throw new Error('run_script runs synchronously: the code may not use async or await');
  }
  const written = JSON.stringify(value, (_, v: unknown) => (typeof v === 'bigint' ? Number(v) : v));
  return written === undefined ? null : JSON.parse(written);
}

/** The function whose body is `code`; throws when it does not parse. */
function compiled(code: string): (score: object, console: object) => unknown {
  try {
    return new Function('score', 'console', `"use strict"; ${code}`) as (score: object, console: object) => unknown;
  } catch (err) {
    throw new Error(`The script does not parse: ${messageOf(err)}`);
  }
}

/** A script's `console`, whose every function writes a line to `log`. */
function consoleOf(log: string[]) {
  const write = (...values: unknown[]) => {
    if (log.length < MAX_LOG_LINES) log.push(values.map(logText).join(' '));
    else if (log.length === MAX_LOG_LINES) log.push('… (more lines left out)');
  };
  return Object.freeze({ log: write, info: write, warn: write, error: write, debug: write });
}

/** Runs `code` on the page of `host` as one undo step `label`. What the script throws undoes everything and is thrown as a ScriptError; so is code that does not parse, before anything ran. */
export function runScript(host: McpHost, code: string, label: string): ScriptOutcome {
  const log: string[] = [];
  const engine: string[] = [];
  let value: unknown = null;
  try {
    const body = compiled(code);
    const step = host.batch(label, (editor, score) => {
      const session = createSession(host, reporting(editor, engine), score);
      try {
        // Made plain while the items in it can still be read.
        value = plainData(body(apiOf(session, engine), consoleOf(log)));
      } finally {
        session.end();
      }
    });
    return { step, value, log, engine };
  } catch (err) {
    const line = lineOf(err);
    throw new ScriptError(`${messageOf(err)}${line === null ? '' : ` (line ${line})`}. Nothing was changed.`, log);
  }
}

/** One script's hold on the score. Each read is of the score as it is then. */
interface Session {
  host: McpHost;
  /** For reading: edits go through `edit`. */
  score: Score;
  ids(): number[];
  items(): ReturnType<typeof readSummaries>;
  staves(): ReturnType<typeof readStaves>;
  /** P1, P2, … of item `index` to four decimals, without the zeros at the end. */
  params(index: number): number[];
  /** The file index of `x`, an item or an id; throws for one that is not there. */
  indexOf(x: unknown): number;
  /** The file indices of `xs`, items or ids or one of them. */
  indicesOf(xs: unknown): number[];
  /** Runs `action`, which may change the score. */
  edit<T>(action: (editor: Editor) => T): T;
  /** Throws once the script is over or has run too long: at the start of everything a script calls. */
  check(): void;
  /** The script is over. */
  end(): void;
}

/** A script's session with `score`, edited through `editor`. */
function createSession(host: McpHost, editor: Editor, score: Score): Session {
  const deadline = performance.now() + TIME_LIMIT;
  let over = false;
  // What is read of the whole page is read once between edits, by their count.
  let edits = 0;
  const ids = memoLast((_edits: number) => idsOf(score));
  const indices = memoLast((_edits: number) => indexById(ids(edits)));
  const items = memoLast((_edits: number) => readSummaries(score.itemSummaries()));
  const staves = memoLast((_edits: number) => readStaves(score.staffGeometry()).sort((a, b) => a.number - b.number));

  const check = () => {
    if (over) throw new Error('This score object belongs to a script that has finished');
    if (performance.now() > deadline) throw new Error(`The script ran longer than ${TIME_LIMIT / 1000} s`);
  };
  const indexOf = (x: unknown): number => {
    check();
    const id = Number(typeof x === 'object' && x !== null && 'id' in x ? x.id : x);
    if (!Number.isFinite(id)) throw new Error(`${logText(x)} is not an item or an id`);
    const index = indices(edits).get(id);
    if (index === undefined) throw new Error(`No item has the id ${id} (deleted?)`);
    return index;
  };
  return {
    host,
    score,
    ids: () => ids(edits),
    items: () => items(edits),
    staves: () => staves(edits),
    params(index) {
      const info = score.item(index);
      if (!info) return [];
      const params = trimmed(Array.from(info.params));
      info.free();
      return params;
    },
    indexOf,
    indicesOf: (xs) => (Array.isArray(xs) ? xs : [xs]).map(indexOf),
    edit(action) {
      check();
      try {
        return action(editor);
      } finally {
        edits += 1;
      }
    },
    check,
    end: () => void (over = true),
  };
}

/** What a script gets for the item with the id `id`: every field is read when it is asked for. */
function itemOf(session: Session, id: number) {
  const { host, score, edit } = session;
  const index = () => session.indexOf(id);
  const p = (n: number) => session.params(index())[n - 1] ?? 0;
  const full = () => fullItem(host, score, id, index());
  const item = {
    id,
    p,
    get code() {
      return p(1);
    },
    get kind() {
      return host.nameOf(p(1));
    },
    get staff() {
      return p(2);
    },
    get p3() {
      return p(3);
    },
    get p4() {
      return p(4);
    },
    get params() {
      return session.params(index());
    },
    get settings() {
      return full()?.settings;
    },
    get text() {
      return full()?.text ?? null;
    },
    get summary() {
      return listedItem(host, score, id, index())?.summary;
    },
    set(settings: unknown) {
      const at = index();
      const wanted = Object.entries(record(settings, 'set'));
      const changes = changesFor(host, score, at, wanted);
      edit((editor) => editor.setParamsOf([[at, changes]], wanted.map(([name]) => name).join(', ')));
      return item;
    },
    setParams(params: unknown) {
      const at = index();
      const changes = parametersFrom(params, 'setParams');
      edit((editor) => editor.setParamsOf([[at, changes]], 'parameters'));
      return item;
    },
    move(dx: unknown = 0, dy: unknown = 0, staves: unknown = 0) {
      const at = index();
      const [across, up] = [num(dx, 'move: dx'), num(dy, 'move: dy')];
      const by = count(0, staves, 'move: staves', -MOST_STAVES, MOST_STAVES);
      edit((editor) => moveItems(editor, [at], across, up, by));
      return item;
    },
    setText(characters: unknown) {
      const at = index();
      edit((editor) => editor.setText(at, String(characters)));
      return item;
    },
    delete() {
      const at = index();
      edit((editor) => deleteItems(editor, [at]));
    },
    toJSON: full,
  };
  return item;
}

/** The `score` object of a script, as SCRIPT_DESCRIPTION describes it; `engine` takes what the engine reports. */
function apiOf(session: Session, engine: string[]) {
  const { host, score, edit, check } = session;
  // The page's own facts are as it was last drawn, which is before the script.
  const facts = factsOf({ staves: session.staves, items: session.items, params: session.params, creation: (word) => host.facts.creation(word) });
  const item = (id: number) => itemOf(session, id);
  const staffOf = (value: unknown, name: string) => {
    const staff = num(value, `${name}: staff`);
    if (!session.staves().some((s) => s.number === staff)) throw new Error(`${name}: there is no staff ${staff}`);
    return staff;
  };
  /** The items that `action` adds. */
  const added = (action: (editor: Editor) => void) => edit((editor) => adding(score, () => action(editor))).map(item);

  return Object.freeze({
    items({ staff, code, from, to }: { staff?: number; code?: number | number[]; from?: number; to?: number } = {}) {
      check();
      const ids = session.ids();
      const codes = code === undefined ? undefined : [code].flat();
      return matching(session.items(), { staff, codes, from, to }).map(({ index }) => item(ids[index]!));
    },
    item: (x: unknown) => item(session.ids()[session.indexOf(x)]!),
    selection() {
      check();
      const ids = session.ids();
      return Array.from(score.selection(), (index) => item(ids[index]!));
    },
    staves() {
      check();
      return session.staves().map(({ number, lines }) => ({ staff: number, lines, clef: clefName(facts.clefAt(number, LINE_START)) }));
    },
    clefAt(staff: unknown, position: unknown) {
      check();
      return clefName(facts.clefAt(num(staff, 'clefAt: staff'), num(position, 'clefAt: position')));
    },
    addNote(note: unknown) {
      check();
      const params = noteFrom(facts, staffOf(record(note, 'addNote').staff, 'addNote'), note, 'addNote');
      return added((editor) => editor.insertItem(params, 'Note'))[0] ?? null;
    },
    insert(spec: unknown) {
      check();
      const { params, word } = itemFrom(facts.creation, spec, 'insert');
      return added((editor) => editor.insertItem(params, word ?? host.nameOf(params[0]!)))[0] ?? null;
    },
    insertText(spec: unknown) {
      check();
      const { text: characters, staff, position, level, font } = record(spec, 'insertText');
      const place: [number, number, number] = [num(staff, 'insertText: staff'), num(position, 'insertText: position'), numOr(0, level, 'insertText: level')];
      const [written, code] = [text(characters, 'insertText: text'), numOr(-1, font, 'insertText: font')];
      return added((editor) => insertText(editor, written, code, place));
    },
    command(line: unknown, { items = [], answers = [] }: { items?: unknown; answers?: unknown[] } = {}) {
      check();
      const indices = session.indicesOf(items);
      const before = engine.length;
      const question = edit((editor) => runCommand(editor, String(line).trim(), indices, answers.map(String)));
      return { messages: engine.slice(before), question };
    },
    delete(items: unknown) {
      const indices = session.indicesOf(items);
      if (indices.length > 0) edit((editor) => deleteItems(editor, indices));
    },
    select(items: unknown = []) {
      const indices = session.indicesOf(items);
      edit((editor) => editor.select(indices));
    },
  });
}

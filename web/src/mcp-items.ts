// The items of a page for assistants, by `id`: score-web's identity of an
// item, which stays with it through edits, sorting and undo. The tools (mcp.ts)
// and run_script (mcp-script.ts) read items and edit them alike.
import { withFont } from './commands';
import type { Change, Editor } from './editor';
import type { McpHost } from './mcp';
import { readSettings, settingChanges, summary, trimmed } from './mcp-settings';
import { groupCommand, type Score } from './wasm/score_web.js';

/** The ids of the items of `score`, in file order. */
export const idsOf = (score: Score): number[] => Array.from(score.keys());

/** The ids of the selected items, the primary one last. */
export function selectedIds(score: Score): number[] {
  const ids = idsOf(score);
  return Array.from(score.selection(), (index) => ids[index]!);
}

/** The file index of each of `ids`. */
export const indexById = (ids: number[]): Map<number, number> => new Map(ids.map((id, index) => [id, index]));

/** Item `index` of `score`: its code, what that is called, its parameters and its characters, if it is a text; null for no such item. */
function itemAt(host: McpHost, score: Score, index: number) {
  const info = score.item(index);
  if (!info) return null;
  const item = { code: info.code, kind: host.nameOf(info.code), params: Array.from(info.params), text: info.text ?? null };
  info.free();
  return item;
}

/** What identifies an item, and where it is. */
export interface Listed {
  id: number;
  code: number;
  kind: string;
  staff: number;
  p3: number;
  p4: number;
}

/** Item `index`, whose id is `id`, as list_items shows it: with a line of what it is. Null for no such item. */
export function listedItem(host: McpHost, score: Score, id: number, index: number): (Listed & { summary: string }) | null {
  const item = itemAt(host, score, index);
  return item && { ...identity(id, item), summary: summary(item.code, readSettings(item, host.context(index)), item.text) };
}

/** Item `index`, whose id is `id`, as get_items shows it: with all its parameters and settings. Null for no such item. */
export function fullItem(host: McpHost, score: Score, id: number, index: number) {
  const item = itemAt(host, score, index);
  if (!item) return null;
  const names = host.paramNames(item.code);
  const params = trimmed(item.params);
  return {
    ...identity(id, item),
    params,
    paramNames: Object.fromEntries(params.map((_, i) => [`P${i + 1}`, names[i] ?? null])),
    settings: readSettings(item, host.context(index)),
    ...(item.text !== null ? { text: item.text } : {}),
  };
}

/** What every tool shows of `item`. */
function identity(id: number, { code, kind, params }: { code: number; kind: string; params: number[] }): Listed {
  const [, staff = 0, p3 = 0, p4 = 0] = trimmed(params);
  return { id, code, kind, staff, p3: Math.round(p3 * 100) / 100, p4 };
}

/** The parameter changes that give item `index`, which must be there, the panel's settings `wanted` (name → value); throws for a name or a value it cannot have. */
export function changesFor(host: McpHost, score: Score, index: number, wanted: [name: string, value: unknown][]): [n: number, value: number][] {
  return settingChanges(itemAt(host, score, index)!, host.context(index), wanted);
}

/** `editor`, adding to `messages` what the engine reports of each edit made through it. */
export function reporting(editor: Editor, messages: string[]): Editor {
  return new Proxy(editor, {
    get(target, name, receiver) {
      const value: unknown = Reflect.get(target, name, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const result: unknown = value.apply(target, args);
        const message = (result as Partial<Change> | null)?.message;
        if (message) messages.push(message);
        return result;
      };
    },
  });
}

/** The ids of the items that `action` adds to `score`, in file order. */
export function adding(score: Score, action: () => void): number[] {
  const before = new Set(idsOf(score));
  action();
  return idsOf(score).filter((id) => !before.has(id));
}

/** The most staves items are moved by at once. */
export const MOST_STAVES = 99;

/** Moves items by `dx` P3 spaces and `dy` scale steps, then by `staves` whole staves (up for more than 0), no more than MOST_STAVES. */
export function moveItems(editor: Editor, indices: number[], dx: number, dy: number, staves: number): void {
  editor.select(indices);
  if (dx || dy) editor.moveSelection(dx, dy);
  for (let i = 0; i < Math.abs(staves); i++) editor.moveStaff(staves > 0 ? 1 : -1);
}

/** Deletes items. */
export function deleteItems(editor: Editor, indices: number[]): void {
  editor.select(indices);
  editor.deleteSelection();
}

/** New text items on `place` (P2, P3, P4; 0 for the usual height) in WinScore's font `font`, or the usual one below 0. */
export function insertText(editor: Editor, characters: string, font: number, place: [staff: number, position: number, level: number]): void {
  editor.insertText(withFont(characters, font), place);
}

/**
 * Runs the edit command `line` on items, a group or layout command on none,
 * and answers its questions in turn. A question left without an answer is
 * returned, and ends the command unchanged; else null.
 */
export function runCommand(editor: Editor, line: string, indices: number[], answers: string[]): string | null {
  editor.select(groupCommand(line) ? [] : indices);
  editor.execute(line);
  for (const answer of answers) {
    if (editor.prompt() === null) break;
    editor.execute(answer);
  }
  const question = editor.prompt();
  if (question !== null) editor.execute('X');
  return question;
}

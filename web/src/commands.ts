// WinScore's command table (commands.json): SCORE command and tooltip by menu id.
import table from './commands.json';

/** An entry of WinScore's menus. */
export interface Command {
  /** The SCORE command line it sends. */
  command: string;
  tooltip: string;
}

const COMMANDS = table as Record<string, Command>;

/** The command of WinScore's menu entry `id`; null for one that sends none. */
export function commandById(id: number): Command | null {
  return COMMANDS[String(id)] ?? null;
}

/** A font of WinScore's font menu. */
export interface FontCode {
  /** The number of SCORE's font code `_NN`. */
  code: number;
  name: string;
}

/** The fonts of WinScore's font menu (commands FNT00 … FNT36), by number. */
export function fontCodes(): FontCode[] {
  const fonts = Object.values(COMMANDS)
    .map(({ command, tooltip }) => ({ match: /^FNT(\d\d)$/.exec(command), tooltip }))
    .filter((f): f is { match: RegExpExecArray; tooltip: string } => f.match !== null)
    .map(({ match, tooltip }) => ({ code: Number(match[1]), name: tooltip.replace(/\s+_\d\d$/, '') }));
  return [...new Map(fonts.map((f) => [f.code, f])).values()].sort((a, b) => a.code - b.code);
}

/** SCORE's font code for `code`, e.g. `_05`. */
export function fontPrefix(code: number): string {
  return `_${String(code).padStart(2, '0')}`;
}

/** A leading font code `_NN`, as SCORE reads it. */
const FONT_CODE = /^_\d\d/;

/** The font code `text` starts with and the characters after it; '' for a text without one. */
export function splitFont(text: string): { font: string; characters: string } {
  const font = FONT_CODE.exec(text)?.[0] ?? '';
  return { font, characters: text.slice(font.length) };
}

/** `text` in font `code`, in place of a font code it starts with; −1 leaves it as typed. */
export function withFont(text: string, code: number): string {
  return code < 0 ? text : fontPrefix(code) + splitFont(text).characters;
}

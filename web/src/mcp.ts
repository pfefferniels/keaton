// The Model Context Protocol (MCP) server of the desktop app: what an AI
// assistant such as Claude Code may read and change of the score open in
// the window. The app (desktop/src-tauri/src/mcp.rs) takes JSON-RPC messages
// on http://127.0.0.1:7341/mcp (or through `--mcp-stdio`) and hands them to
// this page, which answers them here with the editor itself: every change is
// one undo step, and the window shows it at once.
//
// The messages are mcp-rpc.ts's; the arguments, which are whatever the
// assistant wrote, are read by mcp-args.ts, the items by mcp-items.ts and
// their settings by mcp-settings.ts.
import type { Editor } from './editor';
import { messageOf } from './errors';
import { sectionsFor, type Context } from './item-fields';
import { clefName, LINE_START, matching, readSummaries } from './items';
import { count, itemFrom, list, mayClose, noteFrom, num, numOr, pageIndex, parametersFrom, record, text, type PageInfo } from './mcp-args';
import { adding, changesFor, deleteItems, fullItem, idsOf, indexById, insertText, listedItem, MOST_STAVES, moveItems, reporting, runCommand, selectedIds } from './mcp-items';
import { answer, failure, json, type Server, type Tool, type ToolResult } from './mcp-rpc';
import { clipped, runScript, SCRIPT_DESCRIPTION, SCRIPT_SCHEMA, ScriptError } from './mcp-script';
import type { Staff } from './staves';
import type { Facts } from './tools';
import { inches } from './view';
import { creationWords, editWords, type Score } from './wasm/score_web.js';

/** What the server needs of the app. */
export interface McpHost {
  /** The score and the editor of the page shown; null while no score is open. */
  score(): Score | null;
  editor(): Editor | null;
  /** The page shown, which the tools read and edit. */
  file(): PageInfo;
  /** Every open page (a .mus file of its own), in their order. */
  pages(): PageInfo[];
  /** The index of the page shown in `pages`. */
  current(): number;
  /** Shows page `index`, which the tools then act on. */
  showPage(index: number): void;
  /** Closes page `index`, its unsaved changes with it. */
  closePage(index: number): void;
  /** Whether the person at the window is in the middle of a gesture (a drag), which an edit must not cut into. */
  busy(): boolean;
  /** Runs `action` as one undo step `label`, then shows the score; undone if it throws. The step's name, or null if nothing changed. */
  batch(label: string, action: (editor: Editor, score: Score) => void): string | null;
  /** Selects items by file index in the window, scrolled into view. */
  select(indices: number[]): void;
  /** Undoes or redoes a step; its name, or null when there was none. */
  undo(): string | null;
  redo(): string | null;
  /** What the insertion modes read of the page shown. */
  facts: Facts;
  /** What the panel's settings of item `index` read from the rest of the score (the clef in force at a note). */
  context(index: number): Context;
  /** What an item of `code` is called. */
  nameOf(code: number): string;
  /** The help's labels of P1 … Pn of an item code. */
  paramNames(code: number): (string | null)[];
  /** The staves, by number. */
  staves(): Staff[];
  /** The size of the paper, in page units. */
  paper(): { width: number; height: number };
  /** The page (or the staves `staves` of it) as a PNG at `zoom` percent (100: 96 dpi), base64. */
  render(zoom: number, staves: [number, number] | null, selection: boolean): Promise<{ data: string; width: number; height: number }>;
  /** Opens the file at `path`: in place of the pages open, or (`add`) as a page after the one shown. */
  open(path: string, add: boolean): Promise<void>;
  /** An empty score in place of the pages open, or (`add`) an empty page after the one shown. */
  newScore(add: boolean): void;
  /** Saves the page shown to `path`, else to its file; the path written. */
  save(path: string | null): Promise<string>;
  /** Saves every page with unsaved changes that has a file; the paths written, and the pages without a file. */
  saveAll(): Promise<{ saved: string[]; withoutFile: string[] }>;
  /** Writes the page shown to `path` as an SVG file. */
  exportSvg(path: string): Promise<void>;
  /** Shows in the status line what an assistant did. */
  notify(text: string): void;
  /** Whether assistants may run scripts in the page (run_script). */
  scripts(): boolean;
}

/** What the server says of itself. */
const SERVER = { name: 'keaton', title: 'Keaton', version: '0.1.0' };

/** How to use the tools, which the assistant reads first. */
const INSTRUCTIONS = `Keaton edits the score open in its window: a file of Leland Smith's music engraving program SCORE (.mus). Changes appear in the window at once, and each tool call that changes the score is one undo step there.

How SCORE places things: staves are numbered from the bottom of the page up (staff 1 lowest). On a staff, P3 is the horizontal position, 0 at its left end to 200 at its right end; P4 is the vertical position in scale steps from the staff's reference level, whatever the clef: on a five-line staff 3 is the bottom line, 7 the middle line, 11 the top line, 1 the first ledger line below. Every item is a list of numbers P1 … Pn: P1 its code (1 note, 2 rest, 3 clef, 4 line or hairpin, 5 slur, tie or ending, 6 beam, 7 trill, ottava or pedal line, 8 staff, 9 symbol, 10 number, 12 box or circle, 14 barline, 16 text, 17 key signature, 18 meter), P2 its staff, P3 and P4 its place. Notes of a chord share a P3. SCORE draws what the numbers say: it does not respace music or add accidentals by itself.

Items are named by "id", which stays with an item through edits and undo. Start with get_document and render_page (an image of the page) to see the score; list_items and get_items read items, with their settings: the side panel's named values (Pitch "F#4", Value "Eighth", Stem "Up", Colour "#cc0000", Opacity 40 in per cent …). set_settings changes items by those names; set_parameters by raw P numbers. add_notes writes notes and rests by pitch name and duration; insert_items makes any item from a SCORE creation word (list_words) or raw parameters; insert_text adds text. run_command runs SCORE's edit commands on items (list_commands), and group and layout commands such as LJ (line up and justify a system), answering their questions. describe_kind explains the parameters of an item code. run_script (where the person at the window allows it) runs JavaScript against the page as one undo step: use it for edits worked out from the music or touching many items, and to read and analyse the whole page, rather than many single calls.

A score of several pages is a .mus file for each page (SCORE numbers them by name: SONATA01.MUS, SONATA02.MUS …); the window can hold them all, and the tools act on the page shown. get_document lists the pages; show_page shows another, open_file and new_score with add_page add pages, close_page closes one, and save with all_pages saves every page. Ids belong to their page: after show_page, read the items again.`;

/** What a tool answers that needs a score, while none is open. */
const NO_SCORE = 'No score is open: open_file opens one, new_score starts an empty one.';

/** Images are drawn at a zoom between these. */
const [LEAST_ZOOM, MOST_ZOOM] = [25, 400];
/** The longest name of a script's undo step. */
const MOST_LABEL = 80;

/** Calls `step`, undo or redo, `times` times or until there is nothing left to do; the names of the steps. */
function repeated(times: number, step: () => string | null): string[] {
  const done: string[] = [];
  while (done.length < times) {
    const name = step();
    if (name === null) break;
    done.push(name);
  }
  return done;
}

/** SCORE's creation words with the parameters each gives a new item; those of items of `code` alone, if it is given. */
function wordsFor(code: number | null): [word: string, params: number[]][] {
  return (JSON.parse(creationWords()) as [string, number[]][]).filter(([, params]) => code === null || params[0] === code);
}

/** The JSON Schema of an array of numbers. */
const NUMBERS = { type: 'array', items: { type: 'number' } };

/** The server for the window of `host`: `handle` answers one JSON-RPC message, null for one that gets no answer. */
export function createMcpServer(host: McpHost) {
  /** The client's name from its `initialize`, shown with what it did. */
  let client = 'MCP client';

  /** The score shown; throws while none is open. */
  const need = (): Score => {
    const score = host.score();
    if (!score) throw new Error(NO_SCORE);
    return score;
  };

  /** Throws while the person at the window is in the middle of a gesture, before anything that would cut into it. */
  const idle = () => {
    if (host.busy()) throw new Error('The score is being edited in the window right now (a drag is in progress); try again in a moment.');
  };

  /** File indices of items by id; an unknown id is an error. */
  const indicesOf = (score: Score, ids: unknown, name = 'ids'): number[] => {
    const at = indexById(idsOf(score));
    return list(ids, name).map((id) => {
      const index = at.get(num(id, name));
      if (index === undefined) throw new Error(`No item has the id ${JSON.stringify(id)}: list_items gives the ids`);
      return index;
    });
  };

  /** Tells the window who made the undo step `step`, and returns what an assistant hears of it, with what `more` holds; null: nothing changed. */
  const done = (step: string | null, engine: string[], more: Record<string, unknown>) => {
    if (step) host.notify(`${client}: ${step}`);
    return { done: step ?? 'nothing changed', ...(engine.length ? { engine } : {}), ...more, selection: selectedIds(need()) };
  };

  /** Runs an edit as one undo step `label` and answers with what it did, and with what `action` returns. */
  const change = (label: string, action: (editor: Editor, score: Score) => Record<string, unknown> | void): ToolResult => {
    need();
    idle();
    const engine: string[] = [];
    let more: Record<string, unknown> = {};
    const step = host.batch(label, (editor, score) => {
      more = action(reporting(editor, engine), score) ?? {};
    });
    return json(done(step, engine, more));
  };

  /** Inserts items with parameters and undo names of their own as one step `label`, selected; answers with their ids. */
  const insert = (label: string, items: { params: number[]; name: string }[]): ToolResult =>
    change(label, (editor, score) => {
      const ids = adding(score, () => items.forEach(({ params, name }) => editor.insertItem(params, name)));
      const at = indexById(idsOf(score));
      editor.select(ids.map((id) => at.get(id)!));
      return { ids };
    });

  const tools: Tool[] = [
    {
      name: 'get_document',
      title: 'The open score',
      description: 'The page open in the window: its file, whether it has unsaved changes, the paper, its staves (bottom to top, with their clefs) and how many items each has, the selection and the undo history; and every open page of the score, by number.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      run() {
        const file = host.file();
        const score = host.score();
        if (!score) return json({ open: false, hint: NO_SCORE });
        const items = readSummaries(score.itemSummaries());
        const paper = host.paper();
        return json({
          file: file.name,
          path: file.path,
          unsavedChanges: file.modified,
          page: host.current() + 1,
          pages: host.pages().map((p, i) => ({ page: i + 1, file: p.name, path: p.path, unsavedChanges: p.modified })),
          paperInches: [inches(paper.width), inches(paper.height)],
          items: items.length,
          staves: host.staves().map(({ number, lines }) => ({
            staff: number,
            lines,
            clefAtStart: clefName(host.facts.clefAt(number, LINE_START)),
            items: matching(items, { staff: number }).length,
          })),
          selection: selectedIds(score),
          undo: score.undoLabel() ?? null,
          redo: score.redoLabel() ?? null,
        });
      },
    },
    {
      name: 'list_items',
      title: 'List items',
      description: 'Items of the score in file order, each with its id, code, kind, staff, P3 (position), P4 (level) and a summary (a note\'s pitch and value, a text\'s characters). Filter by staff, code and a P3 range; page with offset and limit.',
      inputSchema: {
        type: 'object',
        properties: {
          staff: { type: 'number', description: 'Only items on this staff' },
          code: { type: 'number', description: 'Only items of this code (1 notes, 2 rests, 16 texts …)' },
          from: { type: 'number', description: 'Only items at P3 from this' },
          to: { type: 'number', description: 'Only items at P3 up to this' },
          offset: { type: 'number', description: 'Skip this many matches (default 0)' },
          limit: { type: 'number', description: 'At most this many (default 300)' },
        },
      },
      annotations: { readOnlyHint: true },
      run(args) {
        const score = need();
        const code = numOr(undefined, args.code, 'code');
        const filter = {
          staff: numOr(undefined, args.staff, 'staff'),
          codes: code === undefined ? undefined : [code],
          from: numOr(undefined, args.from, 'from'),
          to: numOr(undefined, args.to, 'to'),
        };
        const [offset, limit] = [count(0, args.offset, 'offset'), count(300, args.limit, 'limit')];
        const matches = matching(readSummaries(score.itemSummaries()), filter);
        const ids = idsOf(score);
        const items = matches.slice(offset, offset + limit).map(({ index }) => listedItem(host, score, ids[index]!, index));
        return json({ total: matches.length, offset, items });
      },
    },
    {
      name: 'get_items',
      title: 'Read items',
      description: 'Everything about items by id: all parameters P1 … Pn with what the SCORE help calls each, the side panel\'s settings by name with their values (Pitch, Value, Stem, Accidental, Type …; those seldom needed only where they are not at their default, describe_kind lists them all), and a text\'s characters.',
      inputSchema: { type: 'object', properties: { ids: NUMBERS }, required: ['ids'] },
      annotations: { readOnlyHint: true },
      run(args) {
        const score = need();
        const ids = idsOf(score);
        return json(indicesOf(score, args.ids).map((index) => fullItem(host, score, ids[index]!, index)));
      },
    },
    {
      name: 'render_page',
      title: 'Look at the page',
      description: 'An image of the page as the window draws it (with staff numbers at the left), or of some staves of it. zoom 100 is 96 dots per inch; use a higher zoom with staves to read details.',
      inputSchema: {
        type: 'object',
        properties: {
          staves: { ...NUMBERS, minItems: 2, maxItems: 2, description: 'Only from the lower to the higher of these staff numbers, e.g. [3, 4]' },
          zoom: { type: 'number', description: 'Percent, default 100 (the whole page) or 200 (some staves)' },
          show_selection: { type: 'boolean', description: 'Draw the selected items in blue' },
        },
      },
      annotations: { readOnlyHint: true },
      async run(args) {
        need();
        const [from, to = from] = args.staves === undefined ? [] : list(args.staves, 'staves').map((v) => num(v, 'staves'));
        const staves: [number, number] | null = from === undefined || to === undefined ? null : [from, to];
        const zoom = Math.min(MOST_ZOOM, Math.max(LEAST_ZOOM, numOr(staves ? 200 : 100, args.zoom, 'zoom')));
        const image = await host.render(zoom, staves, args.show_selection === true);
        return {
          content: [
            { type: 'image', data: image.data, mimeType: 'image/png' },
            { type: 'text', text: `${image.width} × ${image.height} px at ${zoom} %` },
          ],
        };
      },
    },
    {
      name: 'select',
      title: 'Select items',
      description: 'Selects items by id in the window, so the person at it sees them (and the side panel shows them); an empty list selects nothing.',
      inputSchema: { type: 'object', properties: { ids: NUMBERS }, required: ['ids'] },
      run(args) {
        const indices = indicesOf(need(), args.ids);
        host.select(indices);
        return json({ selected: indices.length });
      },
    },
    {
      name: 'set_settings',
      title: 'Change settings',
      description: 'Sets the side panel\'s settings of items by name, as the panel does, so packed parameters stay right: e.g. {"Pitch": "Bb4"}, {"Value": "Eighth", "Dots": "1"}, {"Stem": "Down"}, {"Accidental": "♯ Sharp"}, {"Type": "Double"}, {"Size": 1.5}. get_items shows the names and values an item has; describe_kind lists the choices. All of it is one undo step.',
      inputSchema: {
        type: 'object',
        properties: {
          ids: { ...NUMBERS, description: 'The items to change' },
          settings: { type: 'object', description: 'Setting name → value (a choice by its label, a number, true/false, or text such as a pitch)', additionalProperties: true },
        },
        required: ['ids', 'settings'],
      },
      run(args) {
        const score = need();
        const indices = indicesOf(score, args.ids);
        const wanted = Object.entries(record(args.settings, 'settings'));
        if (wanted.length === 0) throw new Error('settings is empty');
        const edits = indices.map((index): [number, [number, number][]] => [index, changesFor(host, score, index, wanted)]);
        const what = wanted.map(([n]) => n).join(', ');
        return change(`Set ${what}`, (editor) => {
          editor.setParamsOf(edits, what);
          editor.select(indices);
        });
      },
    },
    {
      name: 'set_parameters',
      title: 'Set parameters',
      description: 'Sets raw parameters of items: [{"id": 12, "params": {"5": 20, "8": 4}}] sets P5 and P8 of item 12. Prefer set_settings where a setting says what is meant. One undo step.',
      inputSchema: {
        type: 'object',
        properties: {
          changes: {
            type: 'array',
            items: { type: 'object', properties: { id: { type: 'number' }, params: { type: 'object', description: 'Parameter number → value', additionalProperties: { type: 'number' } } }, required: ['id', 'params'] },
          },
        },
        required: ['changes'],
      },
      run(args) {
        const score = need();
        const entries = list(args.changes, 'changes').map((entry, i) => record(entry, `changes[${i}]`));
        const indices = indicesOf(score, entries.map(({ id }) => id), 'id');
        const edits = entries.map(({ params }, i): [number, [number, number][]] => [indices[i]!, parametersFrom(params, `changes[${i}].params`)]);
        return change('Set parameters', (editor) => {
          editor.setParamsOf(edits, 'parameters');
          editor.select(indices);
        });
      },
    },
    {
      name: 'add_notes',
      title: 'Add notes',
      description: 'Writes notes and rests on a staff by pitch name, each at its position (P3): pitch with octave ("C4" is middle C; "F#4", "Bb3"; read in the clef in force there) or "rest", duration (whole, half, quarter, eighth, 16th, 32nd, 64th, breve; default quarter), dots. Notes at the same position make a chord. The accidental drawn is the one in the pitch name unless accidental says otherwise (none, flat, sharp, natural, double flat, double sharp); SCORE does not add accidentals from the key signature. Stems point up below the middle line and down from it unless stem says up or down. One undo step; returns the new ids.',
      inputSchema: {
        type: 'object',
        properties: {
          staff: { type: 'number' },
          notes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                position: { type: 'number', description: 'P3, 0 to 200 along the staff' },
                pitch: { type: 'string', description: '"C4", "F#5", "Bb3", or "rest"' },
                duration: { type: ['string', 'number'] },
                dots: { type: 'number' },
                accidental: { type: 'string', enum: ['none', 'flat', 'sharp', 'natural', 'double flat', 'double sharp'] },
                stem: { type: 'string', enum: ['auto', 'up', 'down'] },
                size: { type: 'string', enum: ['normal', 'cue', 'grace'] },
              },
              required: ['position', 'pitch'],
            },
          },
        },
        required: ['staff', 'notes'],
      },
      run(args) {
        need();
        const staff = num(args.staff, 'staff');
        if (!host.staves().some((s) => s.number === staff)) throw new Error(`There is no staff ${staff}: get_document lists the staves (insert_items with the word STAFF makes one)`);
        const notes = list(args.notes, 'notes').map((entry, i) => ({ params: noteFrom(host.facts, staff, entry, `notes[${i}]`), name: 'Note' }));
        return insert(`Add ${notes.length} note${notes.length === 1 ? '' : 's'}`, notes);
      },
    },
    {
      name: 'insert_items',
      title: 'Insert items',
      description: 'Makes items: each from a SCORE creation word (list_words: "TREB", "BASS", "SLUR", "TIE", "BEAM", "CRH" crescendo hairpin, "DCH", "OVA", "MF", "FER", "STAC", "KSIG-3", "METER34", "BAR", "BARD", "NUMB", "BOX", "STAFF" …) with SCORE\'s defaults, placed on staff at position (P3) and level (P4, if given), any parameter then set by number ({"6": 140} sets P6, a slur\'s or line\'s right end); or from raw parameters [P1, P2, …]. One undo step; returns the new ids.',
      inputSchema: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                word: { type: 'string', description: 'A SCORE creation word' },
                params: { ...NUMBERS, description: 'P1, P2, … instead of a word' },
                staff: { type: 'number', description: 'P2 (the new staff\'s number, for STAFF)' },
                position: { type: 'number', description: 'P3' },
                level: { type: 'number', description: 'P4' },
                set: { type: 'object', description: 'Parameter number → value', additionalProperties: { type: 'number' } },
              },
            },
          },
        },
        required: ['items'],
      },
      run(args) {
        need();
        const items = list(args.items, 'items').map((entry, i) => {
          const { params, word } = itemFrom((w) => host.facts.creation(w), entry, `items[${i}]`);
          return { params, name: word ?? host.nameOf(params[0]!) };
        });
        return insert(items.length === 1 ? `Insert ${items[0]!.name}` : `Insert ${items.length} items`, items);
      },
    },
    {
      name: 'insert_text',
      title: 'Insert text',
      description: 'A text item (code 16) on staff at position (P3) and level (P4, default the usual height). font is WinScore\'s font number (_00 … _36; default the usual). "/" divides the text into several items, as SCORE\'s quick entry does. One undo step.',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' }, staff: { type: 'number' }, position: { type: 'number' }, level: { type: 'number' }, font: { type: 'number' } },
        required: ['text', 'staff', 'position'],
      },
      run(args) {
        need();
        const characters = text(args.text, 'text');
        const place: [number, number, number] = [num(args.staff, 'staff'), num(args.position, 'position'), numOr(0, args.level, 'level')];
        const font = numOr(-1, args.font, 'font');
        return change('Insert text', (editor, score) => ({ ids: adding(score, () => insertText(editor, characters, font, place)) }));
      },
    },
    {
      name: 'set_text',
      title: 'Change a text',
      description: 'Replaces the characters of a text item (keeping its font unless the new text starts with a font code _NN).',
      inputSchema: { type: 'object', properties: { id: { type: 'number' }, text: { type: 'string' } }, required: ['id', 'text'] },
      run(args) {
        const score = need();
        const [index] = indicesOf(score, [args.id], 'id');
        const characters = text(args.text, 'text');
        return change('Edit text', (editor) => void editor.setText(index!, characters));
      },
    },
    {
      name: 'move_items',
      title: 'Move items',
      description: 'Moves items by dx P3 spaces along their staves and dy scale steps up (negative: down), and by staves (+1 one staff up, −1 down), as the arrow keys and [ ] do. One undo step.',
      inputSchema: {
        type: 'object',
        properties: { ids: NUMBERS, dx: { type: 'number' }, dy: { type: 'number' }, staves: { type: 'number' } },
        required: ['ids'],
      },
      run(args) {
        const score = need();
        const indices = indicesOf(score, args.ids);
        const [dx, dy] = [numOr(0, args.dx, 'dx'), numOr(0, args.dy, 'dy')];
        const staves = count(0, args.staves, 'staves', -MOST_STAVES, MOST_STAVES);
        return change('Move', (editor) => moveItems(editor, indices, dx, dy, staves));
      },
    },
    {
      name: 'delete_items',
      title: 'Delete items',
      description: 'Deletes items by id. One undo step.',
      inputSchema: { type: 'object', properties: { ids: NUMBERS }, required: ['ids'] },
      annotations: { destructiveHint: true },
      run(args) {
        const score = need();
        const indices = indicesOf(score, args.ids);
        return change(`Delete ${indices.length} item${indices.length === 1 ? '' : 's'}`, (editor) => deleteItems(editor, indices));
      },
    },
    {
      name: 'run_command',
      title: 'Run a SCORE command',
      description: 'Runs a SCORE edit command line on items, as WinScore\'s command bar does: an edit word on the items given by id (list_commands: "FLI" flip, "NST" no stem, "R 5" right 5 spaces, "FLN" fit stems and beams …), or a group or layout command, run with nothing selected, whose questions are answered in turn by answers: "LJ" with answers ["1 2"] lines up and justifies the system of staves 1 and 2; "LJA" all systems; "M" (move area) with ["1 0 200", "2"]. The engine\'s messages come back; a question left unanswered ends the command unchanged. One undo step.',
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          ids: { ...NUMBERS, description: 'The items an edit word acts on' },
          answers: { type: 'array', items: { type: 'string' }, description: 'Answers to a group command\'s questions, in order' },
        },
        required: ['command'],
      },
      run(args) {
        const score = need();
        const line = text(args.command, 'command').trim();
        const indices = args.ids === undefined ? [] : indicesOf(score, args.ids);
        const answers = args.answers === undefined ? [] : list(args.answers, 'answers').map((a) => String(a));
        return change(line, (editor) => ({ question: runCommand(editor, line, indices, answers) ?? undefined }));
      },
    },
    {
      name: 'run_script',
      title: 'Run a script',
      description: SCRIPT_DESCRIPTION,
      inputSchema: SCRIPT_SCHEMA,
      annotations: { destructiveHint: true },
      enabled: () => host.scripts(),
      run(args) {
        need();
        idle();
        const code = text(args.code, 'code');
        const label = args.label === undefined ? 'Script' : text(args.label, 'label').slice(0, MOST_LABEL);
        try {
          const { step, value, log, engine } = runScript(host, code, label);
          return { content: [{ type: 'text', text: clipped(JSON.stringify(done(step, engine, { result: value, ...(log.length ? { log } : {}) }), null, 1)) }] };
        } catch (err) {
          const log = err instanceof ScriptError ? err.log : [];
          return failure(clipped([messageOf(err), ...(log.length ? ['Its log:', ...log] : [])].join('\n')));
        }
      },
    },
    {
      name: 'undo',
      title: 'Undo',
      description: 'Undoes the last steps in the window\'s history (default one), whoever made them.',
      inputSchema: { type: 'object', properties: { steps: { type: 'number' } } },
      run(args) {
        need();
        idle();
        return json({ undone: repeated(count(1, args.steps, 'steps', 1), host.undo) });
      },
    },
    {
      name: 'redo',
      title: 'Redo',
      description: 'Redoes steps undone (default one).',
      inputSchema: { type: 'object', properties: { steps: { type: 'number' } } },
      run(args) {
        need();
        idle();
        return json({ redone: repeated(count(1, args.steps, 'steps', 1), host.redo) });
      },
    },
    {
      name: 'describe_kind',
      title: 'What an item\'s numbers mean',
      description: 'For an item code: what each parameter P1 … Pn means (from the SCORE help), the side panel\'s settings with their choices, and the creation words that make one.',
      inputSchema: { type: 'object', properties: { code: { type: 'number' } }, required: ['code'] },
      annotations: { readOnlyHint: true },
      run(args) {
        const code = num(args.code, 'code');
        const names = host.paramNames(code);
        return json({
          code,
          kind: host.nameOf(code),
          parameters: Object.fromEntries(names.map((n, i) => [`P${i + 1}`, n])),
          settings: sectionsFor(code).flatMap((section) =>
            section.settings.map((s) => ({
              section: section.title,
              name: s.label,
              kind: s.kind,
              ...('help' in s && s.help ? { help: s.help } : {}),
              ...(s.kind === 'choice' ? { choices: s.options.map((o) => o.label) } : {}),
            })),
          ),
          words: wordsFor(code).map(([word]) => word),
        });
      },
    },
    {
      name: 'list_words',
      title: 'SCORE creation words',
      description: 'SCORE\'s creation words, which insert_items takes, with the parameters each gives a new item (P2, the staff, is the caller\'s). Numbered forms exist too: METER34 (3/4), METER68, KSIG+2 / KSIG-3 (sharps or flats, B, A or T after it for bass, alto or tenor clef), BAR2, BEAM2 (two beams), SLUR2, TREM2.',
      inputSchema: { type: 'object', properties: { code: { type: 'number', description: 'Only words making items of this code' } } },
      annotations: { readOnlyHint: true },
      run(args) {
        return json(wordsFor(numOr(null, args.code, 'code')).map(([word, params]) => ({ word, kind: host.nameOf(params[0]!), params })));
      },
    },
    {
      name: 'list_commands',
      title: 'SCORE edit commands',
      description: 'SCORE\'s edit words for run_command, with the item codes each acts on and what it does; search narrows them (e.g. "stem", "beam", "slur").',
      inputSchema: { type: 'object', properties: { search: { type: 'string' } } },
      annotations: { readOnlyHint: true },
      run(args) {
        const search = typeof args.search === 'string' ? args.search.toLowerCase() : '';
        const rows = (JSON.parse(editWords()) as [string, number[], string][]).filter(([word, , meaning]) => !search || word.toLowerCase().includes(search) || meaning.toLowerCase().includes(search));
        return json({
          words: rows.map(([word, codes, meaning]) => ({ word, codes, meaning })),
          groupAndLayout: 'LI, J, LJ (line up, justify, both: a system, asked as "lowest staff, number of staves"), LJA (all systems), M (move area), CO (copy area), DG (delete area), A (alter area), CPX (copy to staves), UND (undelete), TR (transpose)',
        });
      },
    },
    {
      name: 'open_file',
      title: 'Open a file',
      description: 'Opens a .mus file by its absolute path (or ~/…) in the window, in place of the pages there; with add_page, as a page after the one shown (a file open already is shown). Unsaved changes are only thrown away with discard_changes.',
      inputSchema: { type: 'object', properties: { path: { type: 'string' }, add_page: { type: 'boolean' }, discard_changes: { type: 'boolean' } }, required: ['path'] },
      annotations: { destructiveHint: true },
      async run(args) {
        const path = text(args.path, 'path');
        const add = args.add_page === true && host.score() !== null;
        if (!add) mayClose(host.pages(), args);
        idle();
        await host.open(path, add);
        host.notify(`${client}: opened ${path}`);
        return json({ opened: path, page: host.current() + 1, pages: host.pages().length, items: host.score()?.itemCount() ?? 0 });
      },
    },
    {
      name: 'new_score',
      title: 'New score',
      description: 'An empty score in the window, in place of the pages there (insert_items with STAFF makes its staves); with add_page, an empty page after the one shown, named by the next number (sonata01.mus → sonata02.mus), which save then writes as a file of its own. Unsaved changes are only thrown away with discard_changes.',
      inputSchema: { type: 'object', properties: { add_page: { type: 'boolean' }, discard_changes: { type: 'boolean' } } },
      annotations: { destructiveHint: true },
      run(args) {
        const add = args.add_page === true && host.score() !== null;
        if (!add) mayClose(host.pages(), args);
        idle();
        host.newScore(add);
        return json({ opened: host.file().name, page: host.current() + 1, pages: host.pages().length });
      },
    },
    {
      name: 'show_page',
      title: 'Show a page',
      description: 'Shows another open page of the score, by its number (get_document lists them) or its file name; the other tools then read and edit that page.',
      inputSchema: { type: 'object', properties: { page: { type: 'integer', minimum: 1 }, file: { type: 'string' } } },
      run(args) {
        need();
        const index = pageIndex(host.pages(), args);
        idle();
        host.showPage(index);
        return json({ page: host.current() + 1, file: host.file().name, items: host.score()?.itemCount() ?? 0 });
      },
    },
    {
      name: 'close_page',
      title: 'Close a page',
      description: 'Closes an open page (default the one shown), by its number or file name; its file stays as it was. Unsaved changes are only thrown away with discard_changes.',
      inputSchema: { type: 'object', properties: { page: { type: 'integer', minimum: 1 }, file: { type: 'string' }, discard_changes: { type: 'boolean' } } },
      annotations: { destructiveHint: true },
      run(args) {
        need();
        const index = args.page === undefined && args.file === undefined ? host.current() : pageIndex(host.pages(), args);
        const page = host.pages()[index]!;
        mayClose([page], args);
        idle();
        host.closePage(index);
        host.notify(`${client}: closed ${page.name}`);
        return json({ closed: page.name, pages: host.pages().length, ...(host.score() ? { page: host.current() + 1, file: host.file().name } : {}) });
      },
    },
    {
      name: 'save',
      title: 'Save',
      description: 'Saves the page shown to its file, or to path (absolute, or ~/…), which then becomes its file; with all_pages, every page with unsaved changes to its own file (pages without one are listed: show_page and save with a path names them).',
      inputSchema: { type: 'object', properties: { path: { type: 'string' }, all_pages: { type: 'boolean' } } },
      async run(args) {
        need();
        if (args.all_pages === true) {
          if (args.path !== undefined) throw new Error('all_pages saves each page to its own file: give no path');
          const { saved, withoutFile } = await host.saveAll();
          if (saved.length) host.notify(`${client}: saved ${saved.length} ${saved.length === 1 ? 'page' : 'pages'}`);
          return json({ saved, ...(withoutFile.length ? { notSavedWithoutFile: withoutFile } : {}) });
        }
        const path = args.path === undefined ? null : text(args.path, 'path');
        if (!path && !host.file().path) throw new Error(`${host.file().name} has no file yet: give a path`);
        const written = await host.save(path);
        host.notify(`${client}: saved ${written}`);
        return json({ saved: written });
      },
    },
    {
      name: 'export_svg',
      title: 'Export SVG',
      description: 'Writes the page as printed (without staff numbers) as an SVG file to path (absolute, or ~/…), with its fonts embedded.',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      async run(args) {
        need();
        const path = text(args.path, 'path');
        await host.exportSvg(path);
        return json({ exported: path });
      },
    },
  ];

  const server: Server = {
    info: SERVER,
    instructions: INSTRUCTIONS,
    tools,
    met: (name) => void (client = name),
    off: (tool) => `${tool.title} is turned off in Keaton (Help ▸ AI Assistants (MCP)…); the other tools do the same step by step.`,
  };
  return { handle: (message: unknown) => answer(server, message) };
}

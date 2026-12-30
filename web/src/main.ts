import './style.css';
import init, { codeName, commandSupported, creationParams, defaultCurve, drawingFile, librarySymbols, paramName, Score, textFonts, type EncodedList } from './wasm/score_web.js';
import { createPageView, type Scene } from './canvas';
import { bindClipboard } from './clipboard';
import { showCommands } from './command-list';
import { fontCodes, fontPrefix } from './commands';
import { desktop } from './desktop';
import { bounds, decode, drawnBy, elementsOf, EMPTY, itemBoxes, union, type Box, type DisplayList } from './display';
import { dialogOpen, element, isTextField, pixelRatio } from './dom';
import { createDrawing } from './drawing';
import { isDrawingFile, missingDrawings, missingLine, rememberDrawings, restoreDrawings, takeDrawing } from './drawing-files';
import { decodePaths } from './drawing-shape';
import { LIES, type Change, type Editor, type Lies, type Place } from './editor';
import { messageOf } from './errors';
import { baseName, download, fetched, folderOf, fromBase64, withExtension } from './files';
import { loadFaces } from './fonts';
import type { Client } from './gestures';
import { buildField, codeOf, moveProbes, paintGuides, snap, wantsForHandle, wantsForMove, type Field, type Guide, type Probes, type ScoreFacts } from './guides';
import { cursorFor, decodeHandles, devicePoint, handleAt as handleUnder, paintHandles, paintPill, visibleHandles, type Handle, type HandleSet } from './handles';
import { endsOf, factsOf, sketchOf, textOf, type Page as InsertionPage } from './insertion';
import { bindInteraction } from './interaction';
import { formatParam, level, type Context } from './item-fields';
import { LAST_PARAMETER, readSummaries, type Summary } from './items';
import { appCommand, zoomStep, type AppCommand } from './keys';
import { memoEach, memoLast } from './memo';
import { MOD, type Menu } from './menu';
import { appMenus, type DialogKind } from './menus';
import { createMcpServer, type McpHost } from './mcp';
import { showMcpDialog } from './mcp-dialog';
import { createPage, type Page } from './page';
import { byName, createPageBar, listed, nextName, savedLine, shownAfterClosing } from './pages';
import { paint, type Layer, type Overlay } from './paint';
import { copiesTo, regionLine, regionOf, stavesOf, transposeLines, wholePageAnswer } from './passage';
import { createPassageDialogs } from './passage-dialogs';
import { bindPanelGrip, renderSelection, showingColours, type ItemDetails, type PanelHandlers } from './panel';
import { createPreview } from './preview';
import { printPages } from './print';
import { createQuestion } from './question';
import { NORMAL_STEP, readStaves, stavesBox } from './staves';
import { embedFonts } from './svg-fonts';
import { createSymbolDialog } from './symbol-dialog';
import { createTextDialog } from './text-dialog';
import { covers, createTextEditor, readLines, type FontFace, type Target } from './text-edit';
import { createToolbar } from './toolbar';
import { createTools, type Tool } from './tools';
import { frameOf, inches, stepZoom, toDevice, ZOOM_LEVELS, type Point } from './view';

/** A score bundled with the app, by the title it is opened and listed under. */
interface Sample {
  title: string;
  /** The `.mus` bytes as base64 text. */
  url: string;
  /** Another name for it in links, as in `?sample=sample-mozart`. */
  case: string;
}

/** The app's state. */
interface State {
  /** The open pages in their order; the window shows and edits one of them. */
  pages: Page[];
  /** The index of the page shown. */
  current: number;
  /** The page shown, and its score and editor; null while no score is open. */
  readonly page: Page | null;
  readonly score: Score | null;
  readonly editor: Editor | null;
  /** The display list of the page shown. */
  rust: DisplayList;
  /** The last click on empty paper, where new items go when nothing is selected. */
  lastPaper: Point | null;
  /** Where pastes go: the last click on the page since the copy, if any. */
  pasteAt: Point | null;
  /** The scrollable page area; kept while a drag is in progress. */
  extent: Box | null;
  /** Whether the side panel is shown. */
  panel: boolean;
  /** The handles of the selected item while it is the only one selected. */
  handles: HandleSet | null;
  /** The handle under the mouse. */
  hover: number | null;
  /** A move or handle drag in progress, with its guides. */
  drag: Drag | null;
}

/** A move of the selection or a drag of one of its handles. */
interface Drag {
  /** The handle held; null when the items themselves move. */
  handle: Handle | null;
  /** Where the drag took hold, page coordinates. */
  from: Point;
  field: Field;
  probes: Probes;
  /** The dragged thing's extent when the drag began. */
  span: Box;
  /** The axes guides may snap. */
  axes: { x: boolean; y: boolean };
  guides: Guide[];
  /** What the values are now, shown by the cursor. */
  readout: string;
  /** The held handle's place now, and the cursor's (page coordinates). */
  at: Point;
  cursor: Point;
}

/** The desk around what is drawn, in engine units. */
const MARGIN = 1000;
/** An outline is under the pointer within this many CSS pixels. */
const CLICK_TOLERANCE_PX = 4;
/** Without an outline under the pointer, WinScore's nearest-reference-point rule applies within this radius. */
const PICK_RADIUS_PX = 12;
/** A finger covers more than a mouse pointer: it picks from further away. */
const TOUCH_TOLERANCE_PX = 10;
const TOUCH_PICK_RADIUS_PX = 24;
/** Guides pull a dragged thing from this far, in CSS pixels (a finger from further). */
const SNAP_PX = 6;
const TOUCH_SNAP_PX = 10;
/** A handle is taken from this far, in CSS pixels. */
const HANDLE_PX = 8;
const TOUCH_HANDLE_PX = 22;

/** The element of index.html with the id `id`. */
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const ui = {
  app: $<HTMLDivElement>('app'),
  file: $<HTMLInputElement>('file'),
  pagebar: $<HTMLElement>('pagebar'),
  pageTabs: $<HTMLDivElement>('page-tabs'),
  doc: $<HTMLSpanElement>('doc'),
  docState: $<HTMLSpanElement>('doc-state'),
  undo: $<HTMLButtonElement>('undo'),
  redo: $<HTMLButtonElement>('redo'),
  symbolDialog: $<HTMLDialogElement>('symbol-dialog'),
  mcpDialog: $<HTMLDialogElement>('mcp-dialog'),
  textDialog: $<HTMLDialogElement>('text-dialog'),
  passageDialog: $<HTMLDialogElement>('passage-dialog'),
  band: $<HTMLDivElement>('band'),
  zoomOut: $<HTMLButtonElement>('zoom-out'),
  zoomIn: $<HTMLButtonElement>('zoom-in'),
  zoom: $<HTMLSelectElement>('zoom'),
  fit: $<HTMLButtonElement>('fit'),
  togglePanel: $<HTMLButtonElement>('toggle-panel'),
  help: $<HTMLButtonElement>('help'),
  palette: $<HTMLElement>('palette'),
  toolOptions: $<HTMLDivElement>('tool-options'),
  shortcuts: $<HTMLDialogElement>('shortcuts-dialog'),
  commandList: $<HTMLElement>('command-list'),
  status: $<HTMLSpanElement>('status'),
  stage: $<HTMLDivElement>('stage'),
  viewport: $<HTMLDivElement>('viewport'),
  content: $<HTMLDivElement>('content'),
  canvas: $<HTMLCanvasElement>('canvas'),
  dropHint: $<HTMLDivElement>('drop-hint'),
  emptyHint: $<HTMLDivElement>('empty-hint'),
  start: $<HTMLElement>('start'),
  startNew: $<HTMLButtonElement>('start-new'),
  startOpen: $<HTMLButtonElement>('start-open'),
  panel: $<HTMLElement>('panel'),
  panelGrip: $<HTMLDivElement>('panel-grip'),
  item: $<HTMLElement>('item'),
  cursor: $<HTMLSpanElement>('cursor'),
  message: $<HTMLSpanElement>('message'),
};

/** Where the browser keeps whether the side panel is shown. */
const PANEL_KEY = 'keaton.panel';
/** The width below which the stylesheet lays the app out for a phone: the panel goes under the page. */
const NARROW = '(max-width: 640px)';
/** A touch screen. */
const COARSE = '(pointer: coarse)';

/** The remembered side panel setting; storage may be unavailable. A phone starts without it, to leave the page room. */
function storedPanel(): boolean {
  const fallback = !matchMedia(NARROW).matches;
  try {
    const stored = localStorage.getItem(PANEL_KEY);
    return stored === null ? fallback : stored !== 'hidden';
  } catch {
    return fallback;
  }
}

const state: State = {
  pages: [],
  current: 0,
  get page() {
    return this.pages[this.current] ?? null;
  },
  get score() {
    return this.page?.score ?? null;
  },
  get editor() {
    return this.page?.editor ?? null;
  },
  rust: EMPTY,
  lastPaper: null,
  pasteAt: null,
  extent: null,
  panel: storedPanel(),
  handles: null,
  hover: null,
  drag: null,
};

const view = createPageView(ui, showZoom);
/** What an item of `code` (P1) is called. */
const nameOf = memoEach((code: number) => codeName(code) ?? `Code ${code}`);
view.onPaint(describeSelection);
const symbolDialog = createSymbolDialog(ui.symbolDialog);
const textDialog = createTextDialog(ui.textDialog);
const passageDialogs = createPassageDialogs(ui.passageDialog);
/** A group command's question, answered by drawing on the page or in its field. */
const question = createQuestion(ui.stage, {
  answer: (line) => void runCommand(line),
  wholePage: (asked) => wholePageAnswer(asked, stavesOf(layout(state.rust).items)),
  cancel: () => void runCommand('X'),
  left: () => ui.viewport.focus(),
});
/** Where an insertion mode's new item would go, over the page. */
const preview = createPreview(ui.stage, ui.canvas, () => view.transform());
view.onPaint(() => preview.repaint());
/** The tabs of the open pages, in the app bar after undo and redo while there are several. */
const pageBar = createPageBar(ui.pagebar, ui.pageTabs, {
  show: (index) => {
    goToPage(index);
    ui.viewport.focus();
  },
  close: (index) => void closePage(index),
  newPage: () => {
    newPage();
    ui.viewport.focus();
  },
  addPages: () => void chooseFiles(true),
});
/** The scores bundled with the app, once their list is read. */
let samples: Sample[] = [];

/** Shows `zoom` in the zoom list, among WinScore's steps. */
function showZoom(zoom: number) {
  const rounded = Math.round(zoom);
  const options = [...new Set([...ZOOM_LEVELS, rounded])].sort((a, b) => a - b);
  ui.zoom.replaceChildren(...options.map((z) => new Option(`${z} %`, String(z), false, z === rounded)));
}

/** Says `text` in the status line. */
function message(text: string, error = false) {
  ui.message.textContent = text;
  ui.message.classList.toggle('error', error);
}

/** The primary selected item: its number and kind. */
function itemLine(): string {
  const index = primary();
  const info = index === null ? undefined : state.score?.item(index);
  if (!info) return '';
  try {
    return `Item ${index} ${info.name ?? ''}`.trimEnd();
  } finally {
    info.free();
  }
}

/** The status line: what just happened, then the selected item; the engine's own message instead when it has one. */
function report(change: Change | null) {
  if (change?.message) message(change.message, true);
  else message([change?.label, itemLine()].filter(Boolean).join(' · '));
  // A group command's question shows over the page, where the mouse answers it; an insertion mode gives way to it.
  // A touch screen would bring up its keyboard over the page the box is drawn on.
  const asked = state.editor?.prompt() ?? null;
  if (asked !== null && toolbar.tool) toolbar.choose(null);
  question.ask(asked, !touchScreen());
}

/** The display list score-web encoded, which is freed. */
function decodeAndFree(encoded: EncodedList): DisplayList {
  try {
    return decode(encoded);
  } finally {
    encoded.free();
  }
}

/** The paper of the page shown; a large sheet while there is none. */
function paperBox(): Box {
  const width = state.score?.paperWidth() ?? 34000;
  const height = state.score?.paperHeight() ?? 56000;
  return { x0: 0, y0: 0, x1: width, y1: height };
}

/** What can be scrolled to: the paper and all that is drawn, with the desk around it. */
function extent(paper: Box): Box {
  const content = union(bounds(state.rust), paper) ?? paper;
  return { x0: content.x0 - MARGIN, y0: content.y0 - MARGIN, x1: content.x1 + MARGIN, y1: content.y1 + MARGIN };
}

/** The page as drawn; a text being typed, or a drawing being made, in place of its item. */
function layers(): Layer[] {
  const item = typedItem() ?? sketchedItem();
  const page = item === null ? state.rust : without(state.rust, item);
  const edited = textEditor.drawn ?? drawing.drawn;
  if (edited) return [{ list: page }, { list: edited }];
  return [{ list: drawing.active ? page : state.rust }];
}

/** The selected items of the page shown, by file index, the primary one last. */
function selection(): number[] {
  return state.editor?.selection() ?? [];
}

/** The primary item of the selection: the last one selected. */
function primary(): number | null {
  return selection().at(-1) ?? null;
}

/** Whether fingers do the pointing. */
const touchScreen = () => matchMedia(COARSE).matches;

/** Handles, guides and the readout over the page. */
function overlays(): Overlay[] {
  const drawn: Overlay[] = drawing.active ? [drawing.overlay] : [];
  // In an insertion mode a press puts a new item down, so the selection's handles are not offered.
  const shown = state.handles && state.editor?.prompt() == null && !toolbar.tool && !textEditor.active;
  if (shown && (!state.drag || state.drag.handle)) {
    drawn.push((ctx, t) => {
      const drag = state.drag;
      const active = drag?.handle ? { index: drag.handle.index, at: drag.at } : null;
      if (state.handles) paintHandles(ctx, t, { set: state.handles, hover: drag ? null : state.hover, active, coarse: touchScreen(), dpr: pixelRatio() });
    });
  }
  if (state.drag) {
    drawn.push((ctx, t) => {
      const drag = state.drag;
      if (!drag) return;
      paintGuides(ctx, t, drag.guides, pixelRatio());
      if (drag.readout) {
        const p = toDevice(t, drag.cursor.x, drag.cursor.y);
        const away = (touchScreen() ? 40 : 16) * pixelRatio();
        paintPill(ctx, drag.readout, { x: p.x + away, y: p.y + away }, pixelRatio());
      }
    });
  }
  return drawn;
}

/** What the page view shows; `live` (a drag in progress) keeps the scrollable area as it was. */
function scene(live = false): Scene {
  const paper = paperBox();
  if (!live || !state.extent) state.extent = extent(paper);
  return {
    layers: layers(),
    paper,
    extent: state.extent,
    // While a colour is chosen the page shows it; a text being typed shows in its own too.
    highlights: showingColours() ? [] : selection().filter((item) => item !== typedItem() && item !== sketchedItem()).map((item) => ({ list: state.rust, item })),
    overlays: overlays(),
  };
}

/** The handles of the selected item when it is the only one. */
function refreshHandles() {
  const items = selection();
  const editor = state.editor;
  state.handles = editor && items.length === 1 ? decodeHandles(items[0]!, editor.handles(items[0]!)) : null;
  if (state.hover !== null && !state.handles?.handles[state.hover]) state.hover = null;
}

const REDO_KEYS = MOD === '⌘' ? '⇧⌘Z' : 'Ctrl+Y';

/** The window's title in the desktop app. */
let shownTitle = '';

/** Shows what the undo and redo buttons do: to the page, or to the drawing being made. */
function refreshHistory() {
  const step = (label: string | null | undefined, can: boolean) => (drawing.active ? (can ? 'drawing' : null) : (label ?? null));
  const undo = step(state.editor?.undoLabel(), drawing.canUndo);
  const redo = step(state.editor?.redoLabel(), drawing.canRedo);
  ui.undo.disabled = undo === null;
  ui.redo.disabled = redo === null;
  ui.undo.title = undo === null ? 'Nothing to undo' : `Undo ${undo} (${MOD}Z)`;
  ui.redo.title = redo === null ? 'Nothing to redo' : `Redo ${redo} (${REDO_KEYS})`;
}

/** Shows what is open, whether it is saved, what can be undone and what the controls can do. */
function refreshStatus() {
  const page = state.page;
  const open = page !== null;
  const name = page?.fileName ?? '';
  const modified = page?.modified ?? false;
  const of = state.pages.length > 1 ? ` (page ${state.current + 1} of ${state.pages.length})` : '';
  const title = open ? `${name}${of}${modified ? ' — Edited' : ''}` : 'Keaton';
  if (desktop && title !== shownTitle) desktop.setTitle(title);
  shownTitle = title;
  ui.doc.hidden = !open;
  ui.status.textContent = name;
  ui.docState.textContent = modified ? 'Unsaved changes' : '';
  ui.doc.title = modified ? `${name}: changed since it was opened or saved` : name;
  pageBar.render(state.pages.map(tabOf), state.current);
  refreshHistory();
  [ui.zoomIn, ui.zoomOut, ui.zoom, ui.fit].forEach((control) => (control.disabled = !open));
  ui.start.hidden = open;
  toolbar.setVisible(open);
  ui.panel.hidden = !open || !state.panel;
  ui.togglePanel.disabled = !open;
  ui.emptyHint.hidden = !open || state.score!.itemCount() > 0;
  // How many items there are, as `data-items` of the page: for tests and the browser's inspector.
  ui.app.dataset.items = open ? String(state.score!.itemCount()) : '';
  ui.app.dataset.pages = String(state.pages.length);
  ui.app.dataset.open = String(open);
  ui.app.dataset.page = open ? String(state.current + 1) : '';
}

/** The help's labels of P1 … up to the last one it describes for `code`. */
const paramNames = memoEach((code: number) => {
  const names = Array.from({ length: LAST_PARAMETER }, (_, i) => paramName(code, i + 1) ?? null);
  return names.slice(0, Math.max(0, ...names.map((name, i) => (name === null ? 0 : i + 1))));
});

/** The names of the library symbols, by number. */
const symbolNames = memoLast(() => new Map(JSON.parse(librarySymbols()) as [number, string][]));

/** What library symbol `n` is called; null for one without a name. */
function symbolName(n: number): string | null {
  return symbolNames().get(n)?.trim() || null;
}

/** P1, P2, … of item `index` of `score`; none for no such item. */
function paramsOf(score: Score | null, index: number): Float32Array {
  const info = score?.item(index);
  if (!info) return new Float32Array();
  const params = info.params;
  info.free();
  return params;
}

/** P4 and P5 of the clef in force at item `index`. */
function clefAt(score: Score, index: number): Context['clef'] {
  const clef = score.clefAt(index);
  if (clef === undefined) return null;
  const params = paramsOf(score, clef);
  return { p4: params[3] ?? 0, p5: params[4] ?? 0 };
}

/** What the settings of item `index` read besides its rounded parameters. */
function contextOf(score: Score, index: number, code: number, params: Float32Array): Context {
  return { clef: code === 1 ? clefAt(score, index) : null, symbolName, exact: (n) => params[n - 1] ?? 0 };
}

/** P1 of user symbols, which show drawings. */
const USER_SYMBOL = 11;

/** What the panel shows of item `index`; whether it is drawn only when it is `alone` in the selection. */
function details(score: Score, index: number, alone: boolean): ItemDetails | null {
  const info = score.item(index);
  if (!info) return null;
  try {
    const params = info.params;
    return {
      index,
      code: info.code,
      name: nameOf(info.code),
      staff: params[1] ?? 0,
      p3: params[2] ?? 0,
      params,
      context: contextOf(score, index, info.code, params),
      text: info.text ?? null,
      drawn: alone ? bounds(elementsOf(state.rust, index)) !== null : undefined,
      drawing: alone && info.code === USER_SYMBOL ? (score.drawingPoints(index) ? 'here' : 'missing') : undefined,
    };
  } finally {
    info.free();
  }
}

/** Re-renders the parameter panel, keeping the keyboard in the field it was in. */
function refreshPanel() {
  const score = state.score;
  const items = selection();
  const shown = score ? items.flatMap((index) => details(score, index, items.length === 1) ?? []) : [];
  const focused = ui.item.contains(document.activeElement) ? document.activeElement?.id : undefined;
  renderSelection(ui.item, shown, handlers, score !== null);
  const field = focused ? ui.item.querySelector<HTMLElement>(`#${focused}`) : null;
  field?.focus();
  if (field instanceof HTMLInputElement && field.type === 'text') field.select();
}

/** Paints the page as it is; `live` while a drag is in progress. */
function redraw(live = false) {
  view.setScene(scene(live));
  if (!live) refreshStatus();
}

/** Paints the page again once the faces of its texts are there. */
async function loadFontsAndRepaint() {
  await loadFaces(state.rust.texts);
  view.repaint();
}

/** Shows the selection as it is now. */
function selectionChanged() {
  refreshHandles();
  refreshPanel();
  redraw();
  report(null);
}

/** Scrolls the selected items into view unless they are visible. */
function revealSelection() {
  const box = selection()
    .map((item) => bounds(elementsOf(state.rust, item)))
    .reduce(union, null);
  if (box) view.reveal(box);
}

/** Selects items by file index, the primary one last; `reveal` scrolls them into view. */
function select(items: number[], reveal = false) {
  state.editor?.select(items);
  selectionChanged();
  if (reveal) revealSelection();
}

/** ⌘A, Edit ▸ Select all: every item of the score. */
function selectAll() {
  const score = state.score;
  if (score) select(Array.from({ length: score.itemCount() }, (_, i) => i));
}

/** Re-renders after an edit, `change` of which is what it did (null: nothing); the panel follows once a drag is over. */
function edited(change: Change | null, live: boolean) {
  const score = state.score;
  if (!score) return;
  state.rust = decodeAndFree(live ? score.renderSelection() : score.render());
  if (live && state.drag && !state.drag.handle) state.drag.readout = moveReadout();
  if (!live) {
    refreshHandles();
    if (change !== null) state.page?.edited();
    refreshPanel();
    void loadFontsAndRepaint();
    report(change);
    textEditor.refresh();
  }
  redraw(live);
}

/** Says what went wrong in the status line. */
function failed(err: unknown) {
  message(messageOf(err), true);
}

/** Runs an edit and shows its outcome; what it did, with a failure as its message. */
function edit(action: (editor: Editor) => Change | null): Change | null {
  const editor = state.editor;
  if (!editor) return null;
  try {
    const change = action(editor);
    edited(change, false);
    return change;
  } catch (err) {
    failed(err);
    return { label: '', message: messageOf(err) };
  }
}

/** A SCORE command line from a menu, the panel, a key or a group command's answer; the result is scrolled into view. */
function runCommand(line: string): Change | null {
  const change = edit((editor) => editor.execute(line));
  revealSelection();
  return change;
}

/** Group edits (M, CO, DG, FLN) start outside edit mode and ask for the area; a drawn box answers. */
function runArea(line: string) {
  state.editor?.select([]);
  selectionChanged();
  runCommand(line);
}

/** A group edit on what the selection spans, which stays selected; without a selection it asks for the area. */
function runOnSelection(command: string) {
  const { score, editor } = state;
  const items = selection();
  const region = regionOf(summaries(items));
  if (!score || !editor || !region) {
    runArea(command);
    return;
  }
  const keys = score.keys();
  const chosen = items.map((item) => keys[item]);
  edit((ed) => {
    ed.select([]);
    const change = ed.execute(`${command} ${regionLine(region)}`);
    const now = new Map(Array.from(score.keys(), (key, index) => [key, index]));
    ed.select(chosen.flatMap((key) => now.get(key!) ?? []));
    return change;
  });
}

/** Makes what `action` does to the page shown one undo step called `label`; a failure undoes it and is thrown. The step's name, or null when nothing changed. */
function asOneStep(label: string, action: (editor: Editor, score: Score) => void): string | null {
  const { score, editor } = state;
  if (!score || !editor) throw new Error('No score is open');
  const mark = score.mark();
  try {
    action(editor, score);
  } catch (err) {
    score.rollback(mark);
    edited(null, false);
    throw err;
  }
  const step = score.combine(mark, label) ? label : null;
  edited(step ? { label: step, message: null } : null, false);
  revealSelection();
  return step;
}

// ---------------------------------------------------------------------------
// Passages (passage.ts)

/** The items `items` (file indices) of the page shown by code, staff and position. */
function summaries(items: number[]) {
  const all = layout(state.rust).items;
  return items.flatMap((item) => all[item] ?? []);
}

/** Asks with one of the passage dialogs and does what it asks for; what fails is said in the status line. */
async function withPassage<T>(ask: (facts: { items: Summary[]; selected: number[]; nameOf(code: number): string }) => Promise<T | null>, then: (wanted: T) => void) {
  if (!state.score) return;
  const { items } = layout(state.rust);
  if (stavesOf(items).length === 0) {
    message('There is nothing on the page yet', true);
    return;
  }
  const wanted = await ask({ items, selected: selection(), nameOf });
  try {
    if (wanted !== null) then(wanted);
  } catch (err) {
    failed(err);
  }
  ui.viewport.focus();
}

/** Transpose… */
const transpose = () =>
  void withPassage(passageDialogs.transpose, ({ region, how }) => {
    asOneStep('Transpose', (editor) => {
      editor.select([]);
      transposeLines(region, how).forEach((line) => editor.execute(line));
    });
  });

/** Copy to staves… */
const copyToStaves = () =>
  void withPassage(passageDialogs.copy, ({ source, targets }) => {
    const copies = copiesTo(source, targets, layout(state.rust).items);
    asOneStep('Copy to staves', (editor) => {
      const files = copies.map(({ items }) => {
        editor.select(items);
        return editor.copySelection();
      });
      copies.forEach(({ staff, p3 }, i) => editor.pasteAt(files[i]!, { staff, p3, p4: 0 }));
    });
  });

/** Change all of a kind…: selects them, for the side panel. */
const selectKinds = () =>
  void withPassage(passageDialogs.kinds, (items) => {
    setPanel(true);
    select(items);
  });

/** Where a new item goes: at the selected item, else at the last click on the paper, else on the top staff at P3 100. */
function placeForNew(): Place {
  const index = primary();
  const params = index === null ? [] : paramsOf(state.score, index);
  if (params.length > 0) {
    const [, staff = 1, p3 = 100, p4 = 0] = params;
    return { staff, p3, p4 };
  }
  const clicked = state.lastPaper ? state.editor?.placeAt(state.lastPaper) : null;
  return clicked ?? { staff: state.score?.highestStaff() ?? 1, p3: 100, p4: 0 };
}

/** ⌘C, ⌘X: the selected items for the clipboard; a cut deletes them too. Pastes then go to their own place until the next click. */
function copySelection(cut: boolean): Uint8Array {
  const editor = state.editor;
  const count = selection().length;
  if (!editor || count === 0) return new Uint8Array();
  const items = editor.copySelection();
  state.pasteAt = null;
  if (cut) edit((ed) => ed.cutSelection());
  else message(`Copied ${count} ${count === 1 ? 'item' : 'items'}`);
  return items;
}

/** ⌘V: copies where the page was last clicked since the copy, else where they were copied from (beside the originals if they are still there). */
function paste(items: Uint8Array) {
  const place = state.pasteAt ? state.editor?.placeAt(state.pasteAt) : null;
  edit((editor) => (place ? editor.pasteAt(items, place) : editor.pasteInPlace(items)));
  revealSelection();
}

/** ⌘D: copies of the selection beside it. */
function duplicate() {
  edit((editor) => editor.duplicateSelection());
  revealSelection();
}

const clipboard = bindClipboard(
  {
    ready: () => state.editor !== null && !drawing.active,
    hasSelection: () => selection().length > 0,
    copy: () => copySelection(false),
    cut: () => copySelection(true),
    paste,
    duplicate,
  },
  desktop !== null,
);

/** Asks for a symbol or a text, and puts it where new items go. */
async function openDialog(kind: DialogKind) {
  if (!state.editor) return;
  const place = placeForNew();
  if (kind === 'symbol') {
    const symbol = await symbolDialog.choose();
    if (symbol !== null) edit((editor) => editor.insertSymbol(symbol, place));
  } else {
    const text = await textDialog.create(place);
    if (text) edit((editor) => editor.insertText(text.text, text.params));
  }
  revealSelection();
  ui.viewport.focus();
}

// ---------------------------------------------------------------------------
// Typing on the page (text-edit.ts)

/** The text item being edited, by the identity it keeps when items before it come or go; null for a new text or none. */
let typedKey: number | null = null;

/** Its index now; null for a new text or none. */
function typedItem(): number | null {
  if (typedKey === null) return null;
  const index = state.score?.keys().indexOf(typedKey) ?? -1;
  return index < 0 ? null : index;
}

/** A rendering less what it draws of one item. */
const without = memoLast((list: DisplayList, item: number) => drawnBy(list, (source) => source !== item));

/** The faces of WinScore's fonts. */
const faces = memoLast(() => (JSON.parse(textFonts()) as [number, string, boolean, boolean][]).map(([font, family, bold, italic]): FontFace => ({ font, family, bold, italic })));

const textEditor = createTextEditor({
  stage: ui.stage,
  viewport: ui.viewport,
  bar: ui.toolOptions,
  faces,
  transform: () => view.transform(),
  showBar: (controls) => toolbar.showInstead(controls),
  changed() {
    redraw(true);
    const drawn = textEditor.drawn;
    if (drawn) void loadFaces(drawn.texts).then(() => view.repaint());
  },
  reveal: (box) => view.reveal(box),
  over: () => preview.show(null),
});
view.onPaint(() => textEditor.follow());

/** Draws text item `item()`, or a new one at `place`, lying there as `lies` says, with other characters. */
function drawText(item: () => number | null, place: Place | null, coded: string, lies: Lies = 'started') {
  const index = item();
  if (index === null && !place) return null;
  const typed = state.score?.typedText(index ?? undefined, Float32Array.of(place?.staff ?? 0, place?.p3 ?? 0, place?.p4 ?? 0, LIES[lies]), coded);
  if (!typed) return null;
  try {
    return { list: decodeAndFree(typed.list()), carets: typed.carets, height: typed.height, escapement: typed.escapement };
  } finally {
    typed.free();
  }
}

/** Edits text item `item` where it stands, the cursor at client point `at`; false when it is none. */
function openText(item: number, at: Client | null): boolean {
  const score = state.score;
  const info = score?.item(item);
  const text = info?.text ?? null;
  info?.free();
  if (!score || text === null) return false;
  textEditor.end(true);
  if (primary() !== item || selection().length > 1) select([item]);
  typedKey = score.keys()[item] ?? null;
  textEditor.begin(
    {
      text,
      font: score.textFont(item),
      draw: (coded) => drawText(typedItem, null, coded),
      done(coded) {
        const index = typedItem();
        typedKey = null;
        if (coded === null || index === null) redraw();
        else if (coded !== '') edit((editor) => editor.setText(index, coded));
        else {
          // Nothing left of it: the item goes too.
          edit((editor) => {
            editor.select([index]);
            return editor.deleteSelection();
          });
        }
        ui.viewport.focus();
      },
    },
    at,
  );
  return true;
}

// ---------------------------------------------------------------------------
// Drawing on the page (drawing.ts)

/** The user symbol whose drawing is being edited, by the identity it keeps; null for a new drawing or none. */
let sketchedKey: number | null = null;

/** Its index now; null for a new drawing or none. */
function sketchedItem(): number | null {
  if (sketchedKey === null) return null;
  const index = state.score?.keys().indexOf(sketchedKey) ?? -1;
  return index < 0 ? null : index;
}

const drawing = createDrawing({
  showBar: (controls) => toolbar.showInstead(controls),
  changed() {
    redraw(true);
    refreshHistory();
  },
  units: (px) => view.unitsPerCss(px),
  cursor: (cursor) => (ui.viewport.style.cursor = cursor),
  left: () => ui.viewport.focus(),
  finish(keep) {
    drawing.end(keep);
    toolbar.choose(null);
    ui.viewport.focus();
  },
});

/** The size of a drawing on its staff's grid (P6 of its item), and of a scale step in that grid's units. */
const DRAWING_SIZE = 0.25;
const UNITS_PER_STEP = 7;

/** The step of the grid of a drawing on staff `number`, in page units. */
function drawingGrid(number: number | undefined): number {
  const staff = layout(state.rust).staves.find((s) => s.number === number);
  return ((staff?.step ?? NORMAL_STEP) / UNITS_PER_STEP) * DRAWING_SIZE;
}

/** The draw mode: a new drawing, or the one of the symbol `openDrawing` chose. */
function beginDrawing() {
  const { score } = state;
  if (!score) return;
  const item = sketchedItem();
  const params = item === null ? [] : paramsOf(score, item);
  const grid = drawingGrid(params[1]);
  const points = item === null ? undefined : score.drawingPoints(item);
  if (item === null && selection().length > 0) select([]);
  drawing.begin({
    paths: decodePaths(points ?? [], 2 * grid),
    pixels: Math.max(0, Math.round(params[9] ?? 0)),
    grid,
    draw: (drawn, pixels) => decodeAndFree(score.drawingPreview(sketchedItem() ?? undefined, Float32Array.from(drawn), pixels)),
    done(drawn, pixels) {
      const edited = sketchedItem();
      sketchedKey = null;
      if (drawn === null) redraw();
      else if (drawn.length > 0) {
        edit((editor) => (edited === null ? editor.insertDrawing(drawn, pixels) : editor.setDrawing(edited, drawn, pixels)));
        rememberDrawings(score.drawingFiles());
      } else if (edited !== null) {
        // Nothing left of it: the item goes too.
        edit((editor) => {
          editor.select([edited]);
          return editor.deleteSelection();
        });
      } else redraw();
    },
  });
}

/** Edits the drawing of user symbol `item` where it stands; false when it is no user symbol. */
function openDrawing(item: number): boolean {
  const { score } = state;
  if (!score || drawing.active || layout(state.rust).items[item]?.code !== USER_SYMBOL) return false;
  if (!score.drawingPoints(item)) {
    message(missingLine(missingDrawings([score])), true);
    return true;
  }
  toolbar.choose(null);
  if (primary() !== item || selection().length > 1) select([item]);
  sketchedKey = score.keys()[item] ?? null;
  toolbar.choose('draw');
  return true;
}

/** Ends what is being typed or drawn, which goes on the page. */
function endEditing() {
  textEditor.end(true);
  if (drawing.active) toolbar.choose(null);
}

/** Double click: edits the characters of a text, or a drawing, where it stands. */
function openItem(item: number | null, at: Client) {
  if (item !== null && (openText(item, at) || openDrawing(item))) return;
  if (state.rust.texts.length === 0) return;
  const text = textAt(at);
  if (text !== null) openText(text, at);
}

/** The lines of the texts drawn in the rendering `list` of the page shown. */
const textLines = memoLast((list: DisplayList) => readLines(state.score?.textLines() ?? new Float32Array(), new Map(list.texts.map((run) => [run.source, run.font]))));

/** The text item under a client point: anywhere on its line, between its letters too. */
function textAt(at: Client): number | null {
  const p = view.pageAt(at.x, at.y);
  return textLines(state.rust).find((line) => covers(line, p, view.unitsPerCss(CLICK_TOLERANCE_PX)))?.item ?? null;
}

/** What the side panel's controls do. */
const handlers: PanelHandlers = {
  selectItems: (items) => select(items),
  run: (command) => {
    runCommand(command);
    ui.viewport.focus();
  },
  setParams: (edits, what) => edit((editor) => editor.setParamsOf(edits, what)),
  async pickSymbol(set) {
    const symbol = await symbolDialog.choose();
    if (symbol !== null) set(symbol);
  },
  setText: (index, text) => edit((editor) => editor.setText(index, text)),
  setFont(items, code) {
    state.editor?.select(items);
    runCommand(`FNT${fontPrefix(code).slice(1)}`);
  },
  runArea: runOnSelection,
  transpose,
  copyToStaves,
  selectKinds,
  editDrawing: (item) => void openDrawing(item),
};

/** Asks before changes to `pages` (default all of them) that were not saved are thrown away. */
async function mayDiscard(pages: Page[] = state.pages): Promise<boolean> {
  endEditing();
  const unsaved = pages.filter((page) => page.modified).map((page) => page.fileName);
  if (unsaved.length === 0) return true;
  const question = `Discard the unsaved changes to ${listed(unsaved)}?`;
  return desktop ? desktop.confirm(question, 'Discard') : window.confirm(question);
}

/** The file name of a new score until it is saved under another. */
const UNTITLED = 'untitled.mus';

/** What the page bar and assistants see of a page. */
function tabOf(page: Page) {
  return { name: page.fileName, path: page.path, modified: page.modified };
}

/** Whether a drag, a box or an insertion is under way, which a change of page must not cut into. */
function busy(): boolean {
  return state.drag !== null || (interaction?.busy() ?? false);
}

/** Keeps where the view is on the page shown, for when it is shown again. */
function rememberView() {
  if (state.page) state.page.view = { zoom: view.zoom, left: ui.viewport.scrollLeft, top: ui.viewport.scrollTop };
}

/** Shows page `index` and edits it: the view as it was there, else the top of the page (`fit`: at the window's width). */
function showPage(index: number, fit = false) {
  const page = state.pages[index];
  if (!page) return;
  endEditing();
  preview.show(null);
  state.current = index;
  state.rust = decodeAndFree(page.score.render());
  state.lastPaper = null;
  state.pasteAt = null;
  state.hover = null;
  state.drag = null;
  state.extent = null;
  refreshHandles();
  refreshPanel();
  redraw();
  if (fit) view.fitWidth();
  if (!fit && page.view && Math.abs(page.view.zoom - view.zoom) < 0.01) {
    ui.viewport.scrollLeft = page.view.left;
    ui.viewport.scrollTop = page.view.top;
  } else {
    const content = bounds(state.rust);
    if (content) view.scrollToTop(content.y1 + MARGIN);
  }
  view.repaint();
  void loadFontsAndRepaint();
  report(null);
}

/** Changes to page `index`, unless something is being dragged. */
function goToPage(index: number) {
  if (index === state.current || !state.pages[index] || busy()) return;
  rememberView();
  showPage(index);
}

/** F2 and F3: the page before or after the one shown. */
function stepPage(step: 1 | -1) {
  const index = state.current + step;
  if (state.pages[index]) goToPage(index);
  else if (state.pages.length > 0) message(step < 0 ? 'This is the first page' : 'This is the last page');
}

/** Puts `pages` in the window and shows the first: in place of the pages open, or (`add`) after the one shown. */
function openPages(pages: Page[], add = false) {
  if (pages.length === 0) return;
  endEditing();
  if (add && state.pages.length > 0) {
    rememberView();
    const at = state.current + 1;
    state.pages.splice(at, 0, ...pages);
    showPage(at);
    return;
  }
  const closed = state.pages;
  state.pages = pages;
  closed.forEach((page) => page.score.free());
  showPage(0, true);
}

/** One page, the score of `score`, in place of the pages open. */
function openScore(score: Score, name: string) {
  openPages([createPage(score, name)]);
}

/** Closes page `index` (default the one shown), asking about its unsaved changes; the last page closed leaves the start screen. */
async function closePage(index = state.current): Promise<boolean> {
  const page = state.pages[index];
  if (!page || busy() || !(await mayDiscard([page]))) return false;
  removePage(page);
  return true;
}

/** Takes `page` out of the window without asking. */
function removePage(page: Page) {
  const at = state.pages.indexOf(page);
  if (at < 0) return;
  endEditing();
  if (state.page !== page) rememberView();
  state.pages.splice(at, 1);
  page.score.free();
  if (state.pages.length === 0) closeAll();
  else showPage(shownAfterClosing(at, state.current, state.pages.length));
}

/** The start screen, once the last page is gone. */
function closeAll() {
  preview.show(null);
  state.current = 0;
  state.rust = EMPTY;
  state.handles = null;
  state.hover = null;
  state.drag = null;
  refreshPanel();
  redraw();
  report(null);
}

/** A new score of one empty page, in place of the pages open. */
async function newScore() {
  if (!(await mayDiscard())) return;
  openScore(Score.empty(), UNTITLED);
}

/** An empty page after the one shown, named by the next number (sonata01.mus → sonata02.mus); a new score when none is open. */
function newPage() {
  const page = state.page;
  if (!page) {
    void newScore();
    return;
  }
  if (busy()) return;
  const name = nextName(page.fileName || UNTITLED, state.pages.map((p) => p.fileName));
  openPages([createPage(page.score.blank(), name)], true);
  message(`New page ${name}: it is saved as a file of its own`);
}

/** Opens a bundled score in place of the pages open. */
async function openSample(sample: Sample) {
  if (!(await mayDiscard())) return;
  try {
    openScore(new Score(fromBase64(await (await fetched(sample.url)).text())), sample.title);
  } catch (err) {
    message(`Cannot open ${sample.title}: ${messageOf(err)}`, true);
  }
}

/** Whether the browser's file chooser adds pages to the score open rather than opening files in its place. */
let chooserAdds = false;

/** Open… asks for .mus files (several chosen together are the pages of one score) to open in place of the pages open; `add` (Add pages…) puts them after the page shown. */
async function chooseFiles(add = false) {
  const adding = add && state.page !== null;
  if (!adding && !(await mayDiscard())) return;
  if (!desktop) {
    chooserAdds = adding;
    ui.file.click();
    return;
  }
  const paths = await desktop.pickOpen(folderOf(state.page?.path ?? null));
  if (paths.length > 0) await openPaths(paths, adding);
}

/** What could not be opened, in the status line. */
function cannotOpen(failures: string[]) {
  if (failures.length > 0) message(`Cannot open ${failures.join('; ')}`, true);
}

/** Says which drawings the open pages name that are not there. */
function reportMissing() {
  const missing = missingDrawings(state.pages.map((page) => page.score));
  if (missing.length > 0) message(missingLine(missing), true);
}

/** Shows the page again with .DRW files that came after it, `names`. */
function drawingsTaken(names: string[]) {
  if (names.length === 0) return;
  if (!state.page) {
    message(`Opened ${names.join(', ')}: now the score it belongs to`);
    return;
  }
  state.rust = decodeAndFree(state.page.score.render());
  refreshPanel();
  redraw();
  message(`Opened ${names.join(', ')}`);
}

/** Opens `files` as pages, in the order of their names: in place of the pages open, or (`add`) after the page shown. The .DRW files among them give the scores their drawings. */
async function openFiles(files: File[], add = false) {
  const pages: Page[] = [];
  const failures: string[] = [];
  const drawings: string[] = [];
  for (const file of files.filter((f) => isDrawingFile(f.name))) {
    try {
      takeDrawing(file.name, new Uint8Array(await file.arrayBuffer()));
      drawings.push(file.name);
    } catch (err) {
      failures.push(`${file.name}: ${messageOf(err)}`);
    }
  }
  for (const file of files.filter((f) => !isDrawingFile(f.name)).sort((a, b) => byName(a.name, b.name))) {
    try {
      pages.push(createPage(new Score(new Uint8Array(await file.arrayBuffer())), file.name));
    } catch (err) {
      failures.push(`${file.name}: ${messageOf(err)}`);
    }
  }
  openPages(pages, add);
  for (const page of pages) page.score.drawingFiles().filter((name) => drawingFile(name)).forEach((name) => downloaded.add(name));
  if (pages.length > 1) message(`Opened ${pages.length} pages`);
  if (pages.length === 0) drawingsTaken(drawings);
  reportMissing();
  cannotOpen(failures);
}

/** The desktop app: the .DRW files that `score`, read from `path`, names and nobody has given, from the same folder. */
async function readDrawings(score: Score, path: string) {
  const folder = folderOf(path);
  if (!desktop || folder === null) return;
  for (const name of missingDrawings([score])) {
    for (const spelling of [name, name.toLowerCase()]) {
      const bytes = await desktop.read(`${folder}/${spelling}`).catch(() => null);
      if (!bytes) continue;
      try {
        takeDrawing(name, bytes);
      } catch {
        // Not a symbol library: the drawing stays missing, which is said once the page is open.
      }
      break;
    }
  }
}

/** The desktop app: the files at `paths` as pages in the order of their names, as `openFiles` puts them; a file open already is shown. How many were opened; a failure is thrown. */
async function readPaths(paths: string[], add = false): Promise<number> {
  if (!desktop) throw new Error('Files are opened by path only in the desktop app');
  const open = add ? new Map(state.pages.map((page) => [page.path, page])) : new Map<string | null, Page>();
  const wanted = [...new Set(paths)].sort((a, b) => byName(baseName(a), baseName(b)));
  const pages: Page[] = [];
  const failures: string[] = [];
  const drawings: string[] = [];
  for (const path of wanted.filter((p) => !open.has(p))) {
    try {
      const bytes = await desktop.read(path);
      if (isDrawingFile(path)) {
        takeDrawing(baseName(path), bytes);
        drawings.push(baseName(path));
        continue;
      }
      const score = new Score(bytes);
      await readDrawings(score, path);
      pages.push(createPage(score, baseName(path), path));
    } catch (err) {
      failures.push(`${baseName(path)}: ${messageOf(err)}`);
    }
  }
  if (pages.length > 0) openPages(pages, add);
  else if (open.has(wanted[0]!)) goToPage(state.pages.indexOf(open.get(wanted[0]!)!));
  else drawingsTaken(drawings);
  reportMissing();
  if (failures.length > 0) throw new Error(failures.join('; '));
  return pages.length;
}

/** The desktop app: the files at `paths`, which Save then writes; what fails is said in the status line. */
async function openPaths(paths: string[], add = false) {
  try {
    const opened = await readPaths(paths, add);
    if (opened > 1) message(`Opened ${opened} pages`);
  } catch (err) {
    message(`Cannot open ${messageOf(err)}`, true);
  }
}

/** The desktop app: puts the drawings of `page` beside its file at `path`. A file of that name there stays as it is: a drawing's name says what is in it. */
async function writeDrawings(page: Page, path: string) {
  const folder = folderOf(path);
  if (!desktop || folder === null) return;
  for (const name of page.score.drawingFiles()) {
    const bytes = drawingFile(name);
    const there = await desktop.read(`${folder}/${name}`).then(() => true, () => false);
    if (bytes && !there) await desktop.write(`${folder}/${name}`, bytes);
  }
}

/** The drawings the person has as files: downloaded since the app was loaded, or there with a score that was opened. */
const downloaded = new Set<string>();

/** A browser: downloads the drawings of `page` that were not yet, after the page itself; their names. */
async function downloadDrawings(page: Page): Promise<string[]> {
  const names = page.score.drawingFiles().filter((name) => !downloaded.has(name) && drawingFile(name));
  for (const name of names) {
    await new Promise((done) => setTimeout(done, DOWNLOAD_GAP_MS));
    download(drawingFile(name) as Uint8Array<ArrayBuffer>, name, 'application/octet-stream');
    downloaded.add(name);
  }
  return names;
}

/** The desktop app: writes `page` to `path`, which becomes its file. What is edited while it is written stays unsaved. */
async function writePage(page: Page, path: string) {
  if (!desktop) throw new Error('No file to save to');
  endEditing();
  if (!state.pages.includes(page)) throw new Error(`${page.fileName} was closed before it was saved`);
  const { bytes, saved } = page.file();
  await desktop.write(path, bytes);
  await writeDrawings(page, path);
  saved();
  page.path = path;
  page.fileName = baseName(path);
  refreshStatus();
}

/** Where a page without a file is saved first: the folder of the page shown or of another page with a file. */
function folderFor(page: Page): string | null {
  return folderOf(page.path ?? state.page?.path ?? state.pages.find((p) => p.path)?.path ?? null);
}

/** Saves `page`: in a browser as a download, in the desktop app to its file (`as`, or without one: where the save panel says). The path written (a name in a browser), or null. */
async function savePage(page: Page, as = false): Promise<string | null> {
  endEditing();
  if (!desktop) {
    const { bytes, saved } = page.file();
    download(bytes, page.fileName || 'score.mus', 'application/octet-stream');
    saved();
    refreshStatus();
    const drawings = await downloadDrawings(page);
    if (drawings.length > 0) message(`Downloaded with ${drawings.join(', ')}: keep the files together`);
    return page.fileName;
  }
  const path = !as && page.path ? page.path : await desktop.pickSave(page.fileName || UNTITLED, 'mus', 'SCORE file', folderFor(page));
  if (!path) return null;
  await writePage(page, path);
  return path;
}

/** Saves the page shown (Save, Save As). */
async function save(as = false) {
  const page = state.page;
  if (!page) return;
  try {
    const written = await savePage(page, as);
    if (written && desktop) message(`Saved ${written}`);
  } catch (err) {
    failed(err);
  }
}

/** Browsers drop downloads that start together: the pages go one after another. */
const DOWNLOAD_GAP_MS = 300;

/** Save all: every page with unsaved changes, each to its file (a page without one where the save panel says; Cancel stops), or as downloads. */
async function saveAll() {
  endEditing();
  const unsaved = state.pages.filter((page) => page.modified);
  if (unsaved.length === 0) {
    message(state.pages.length > 1 ? 'Every page is saved' : 'The score is saved');
    return;
  }
  const saved: string[] = [];
  try {
    for (const page of unsaved) {
      if (!state.pages.includes(page)) continue;
      if (!desktop && saved.length > 0) await new Promise((done) => setTimeout(done, DOWNLOAD_GAP_MS));
      const written = await savePage(page);
      if (!written) break;
      saved.push(baseName(written));
    }
  } catch (err) {
    failed(err);
    return;
  }
  const left = state.pages.filter((page) => page.modified).length;
  message(savedLine(saved, left), left > 0);
}

/** The printed page as an SVG file, with the faces of its text embedded. */
async function exportSvg() {
  const { page } = state;
  if (!page) return;
  endEditing();
  const name = withExtension(page.fileName || 'score', 'svg');
  try {
    const svg = await embedFonts(page.score.exportSvg());
    if (!desktop) {
      download(svg, name, 'image/svg+xml');
      return;
    }
    const path = await desktop.pickSave(name, 'svg', 'SVG image', folderFor(page));
    if (path) {
      await desktop.write(path, new TextEncoder().encode(svg));
      message(`Exported ${path}`);
    }
  } catch (err) {
    failed(err);
  }
}

/** Prints every page, in their order, on paper of the page shown's size. */
async function print() {
  if (!state.score) return;
  endEditing();
  try {
    await printPages(
      state.pages.map((page) => page.score.exportSvg()),
      paperBox(),
    );
  } catch (err) {
    failed(err);
  }
}

/** Shows or hides the side panel, and remembers it. */
function setPanel(shown: boolean) {
  state.panel = shown;
  ui.panel.hidden = !shown || !state.score;
  ui.togglePanel.setAttribute('aria-pressed', String(shown));
  try {
    localStorage.setItem(PANEL_KEY, shown ? 'shown' : 'hidden');
  } catch {
    // Without storage the setting lasts until the page is left.
  }
}

/** What the guides read from the score now. */
function scoreFacts(editor: Editor): ScoreFacts {
  return { anchors: editor.anchors(), staves: readStaves(editor.staves()), boxes: itemBoxes(state.rust, state.score?.itemCount() ?? 0) };
}

/** How near (page units) a guide pulls. */
function snapTolerance(): number {
  return view.unitsPerCss(touchScreen() ? TOUCH_SNAP_PX : SNAP_PX);
}

/** The handle of the selected item under a client position. */
function handleAt(clientX: number, clientY: number, finger = false): Handle | null {
  if (!state.handles || state.editor?.prompt() != null || toolbar.tool) return null;
  const radius = (finger || touchScreen() ? TOUCH_HANDLE_PX : HANDLE_PX) * pixelRatio();
  return handleUnder(state.handles, view.transform(), pixelRatio(), view.deviceAt(clientX, clientY), radius);
}

/** The primary item's place while it moves: its position, and its level where it moves up and down. */
function moveReadout(): string {
  const index = primary();
  if (index === null) return '';
  const [, , p3 = 0, p4 = 0] = paramsOf(state.score, index);
  const shown = (v: number) => formatParam(Math.round(v * 100) / 100);
  return [`Position ${shown(p3)}`, ...(state.drag?.axes.y ? [`level ${shown(level(p4))}`] : [])].join(' · ');
}

/** The axes along which guides may pull a handle: those it moves on, unless its frame is turned. */
function handleAxes(h: Handle): { x: boolean; y: boolean } {
  if (!h.follows) return { x: false, y: false };
  if (h.axis === 'both') return { x: true, y: true };
  const square = Math.abs(h.turn % 360) < 1e-6;
  return { x: square && h.axis === 'x', y: square && h.axis === 'y' };
}

/** Takes hold of handle `index` at a client position; false if it cannot be dragged. */
function beginHandle(index: number, clientX: number, clientY: number): boolean {
  const set = state.handles;
  const editor = state.editor;
  const h = set?.handles[index];
  if (!set || !editor || !h) return false;
  const at = view.pageAt(clientX, clientY);
  try {
    if (!editor.handleBegin(set.item, index, at)) return false;
  } catch (err) {
    failed(err);
    return false;
  }
  const facts = scoreFacts(editor);
  const code = codeOf(facts, set.item);
  const others = set.handles.filter((o) => o.kind === 'end' && o !== h).map((o) => o.at);
  const span = { x0: h.at.x, x1: h.at.x, y0: h.at.y, y1: h.at.y };
  const places = code === 5 && h.kind === 'end' ? editor.slurEnds(paramsOf(state.score, set.item)).filter((end) => end.side === h.label.toLowerCase()) : [];
  const wants = wantsForHandle(code, h.kind, h.label, others, h.at.y, places);
  const field = buildField(facts, { item: set.item, moving: new Set([set.item]), span }, wants, view.visibleBox());
  const point = (value: number) => [{ value, kind: 'point' as const }];
  state.drag = { handle: h, from: at, field, probes: { x: point(h.at.x), y: point(h.at.y) }, span, axes: handleAxes(h), guides: [], readout: h.label, at: h.at, cursor: at };
  state.hover = null;
  redraw(true);
  return true;
}

/** Snaps the travel from the drag's grab to page point `to` onto its guides, unless `free`. */
function snapped(drag: Drag, to: Point, free: boolean): Point {
  let travel = { x: to.x - drag.from.x, y: to.y - drag.from.y };
  drag.guides = [];
  if (!free) {
    const pulled = snap(drag.field, drag.probes, travel, snapTolerance(), drag.axes, drag.span);
    travel = pulled.travel;
    drag.guides = pulled.guides;
  }
  drag.cursor = to;
  return travel;
}

/** Drags the handle held to a client position; `constrain` is Shift, `free` leaves the guides out. */
function dragHandle(clientX: number, clientY: number, constrain: boolean, free: boolean) {
  const drag = state.drag;
  const editor = state.editor;
  if (!drag?.handle || !editor) return;
  const travel = snapped(drag, view.pageAt(clientX, clientY), free);
  drag.readout = editor.handleTo({ x: drag.from.x + travel.x, y: drag.from.y + travel.y }, constrain, free ? 0 : snapTolerance());
  drag.at = { x: drag.handle.at.x + travel.x, y: drag.handle.at.y + travel.y };
  edited(null, true);
}

/** Lets go of the handle held: as one undo step, or with the item as it was. */
function endHandle(commit: boolean) {
  const editor = state.editor;
  state.drag = null;
  if (editor) edit((ed) => ed.handleEnd(commit));
}

/** A move of the selection takes hold at page point `at`. */
function beginMove(at: Point) {
  const editor = state.editor;
  const item = primary();
  if (!editor || item === null) return;
  const facts = scoreFacts(editor);
  const items = selection();
  const span = items.map((i) => facts.boxes[i] ?? null).reduce(union, null);
  if (!span) return;
  const code = codeOf(facts, item);
  const field = buildField(facts, { item, moving: new Set(items), span }, wantsForMove(code), view.visibleBox());
  const vertical = code !== 8 && code !== 14;
  state.drag = { handle: null, from: at, field, probes: moveProbes(facts, item, span, items.length === 1), span, axes: { x: true, y: vertical }, guides: [], readout: '', at, cursor: at };
}

/** Where the selection goes for the cursor at page point `at`: onto a guide nearby unless `free`. */
function moveTo(at: Point, free: boolean): Point {
  const drag = state.drag;
  if (!drag || drag.handle) return at;
  const travel = snapped(drag, at, free);
  return { x: drag.from.x + travel.x, y: drag.from.y + travel.y };
}

/** The box around the items of `list` whose numbers `items` lists, with commas between them. */
const boxAround = memoLast((list: DisplayList, items: string) => {
  const wanted = new Set<number | null>(items ? items.split(',').map(Number) : []);
  return bounds(drawnBy(list, (source) => wanted.has(source)));
});

/**
 * Where the selection and its handles are on the screen, as data attributes
 * of the page (client pixels): `data-selection` its box, `data-handles` the
 * handles with their kind and label, `data-guides` the guides of a drag in
 * progress. For tests and the browser's inspector.
 */
function describeSelection() {
  const box = boxAround(state.rust, selection().join(','));
  const rect = box ? view.clientRect(box) : null;
  ui.viewport.dataset.selection = rect ? JSON.stringify({ x: rect.x, y: rect.y, width: rect.width, height: rect.height }) : '';
  const set = state.handles;
  const t = view.transform();
  const ratio = pixelRatio();
  const shown = set ? visibleHandles(set, t, ratio) : [];
  const origin = ui.viewport.getBoundingClientRect();
  ui.viewport.dataset.handles = JSON.stringify(
    shown.map((h) => {
      const p = devicePoint(h, t, ratio);
      return { kind: h.kind, label: h.label, x: origin.left + p.x / ratio, y: origin.top + p.y / ratio };
    }),
  );
  ui.viewport.dataset.guides = JSON.stringify(state.drag?.guides.map((g) => ({ axis: g.axis, label: g.label ?? null, music: g.music })) ?? []);
}

/** Over a handle the cursor says what it does and the handle names itself. */
function hover(clientX: number, clientY: number) {
  const h = handleAt(clientX, clientY);
  const index = h?.index ?? null;
  ui.viewport.style.cursor = h && state.handles ? cursorFor(h, state.handles) : '';
  if (index === state.hover) return;
  state.hover = index;
  view.repaint();
}

/** The item under the pointer: a drawn outline, else the nearest reference point. */
function itemAt(clientX: number, clientY: number, coarse = false): number | null {
  const p = view.pageAt(clientX, clientY);
  const drawn = state.score?.itemAt(p.x, p.y, view.unitsPerCss(coarse ? TOUCH_TOLERANCE_PX : CLICK_TOLERANCE_PX), 0);
  return drawn ?? state.score?.itemAt(p.x, p.y, 0, view.unitsPerCss(coarse ? TOUCH_PICK_RADIUS_PX : PICK_RADIUS_PX)) ?? null;
}

// ---------------------------------------------------------------------------
// Insertion modes

/** The staves and the items of the rendering `list` of the page shown. */
const layout = memoLast((_list: DisplayList) => ({ staves: readStaves(state.editor?.staves() ?? new Float32Array()), items: readSummaries(state.score?.itemSummaries() ?? new Float32Array()) }));

/** What the insertion modes read of the page shown. */
const facts = factsOf({
  staves: () => layout(state.rust).staves,
  items: () => layout(state.rust).items,
  params: (index) => paramsOf(state.score, index),
  creation(word) {
    const params = creationParams(word);
    return params ? Array.from(params) : null;
  },
});

const tools = createTools();
const fonts = tools.find((t) => t.id === 'text')?.groups.find((g) => g.id === 'font');
if (fonts) fonts.options = [{ value: '-1', label: 'Default font' }, ...fontCodes().map((f) => ({ value: String(f.code), label: `${fontPrefix(f.code)} ${f.name}` }))];

/** The pointer over the page (client), for the preview when the mode or an option changes. */
let pointer: Client | null = null;
let interaction: { busy(): boolean } | null = null;

const toolbar = createToolbar(ui.palette, ui.toolOptions, tools, {
  ready: () => state.score !== null,
  busy: () => drawing.active || (interaction?.busy() ?? false),
  changed(tool) {
    drawing.end(true);
    ui.viewport.classList.toggle('inserting', tool !== null);
    ui.viewport.dataset.tool = tool?.id ?? '';
    ui.viewport.style.cursor = '';
    state.hover = null;
    showPreview(pointer, null);
    redraw();
    if (tool?.shape === 'draw') beginDrawing();
  },
  optionChanged: () => showPreview(pointer, null),
  async choose() {
    const symbol = await symbolDialog.choose();
    return symbol === null ? null : { value: String(symbol), label: `${symbol} ${symbolName(symbol) ?? ''}`.trim() };
  },
  done: () => ui.viewport.focus(),
});

/** The preview of the mode in force for the pointer at client point `at` (none: away), pressed at `from`; `free` leaves the guides out. */
function showPreview(at: Client | null, from: Client | null, free = false) {
  const tool = toolbar.tool;
  if (textEditor.active || tool?.shape === 'draw') {
    preview.show(null);
    return;
  }
  // Over a text the text mode edits it instead of putting a new one there.
  const over = at !== null && tool?.shape === 'text' && textAt(at) !== null;
  if (tool) ui.viewport.style.cursor = over ? 'text' : '';
  if (over) {
    preview.show(null);
    return;
  }
  if (!at || !tool || !state.score || state.editor?.prompt() != null) {
    preview.show(null);
    return;
  }
  preview.show(sketchOf(tool, insertionPage(state.editor!, free), view.pageAt(at.x, at.y), from ? view.pageAt(from.x, from.y) : null));
}

/** What the guides read from the rendering `list` of the page shown. */
const shownFacts = memoLast((_list: DisplayList) => (state.editor ? scoreFacts(state.editor) : { anchors: new Float32Array(), staves: [], boxes: [] }));

/** The places for the ends of a slur with the parameters `params`, commas between them, in the rendering `list` of the page shown. */
const slurPlaces = memoLast((_list: DisplayList, params: string) => state.editor?.slurEnds(params.split(',').map(Number)) ?? []);

/** What the insertion modes read of the page shown, with what new slurs and texts snap onto unless `free`. */
function insertionPage(editor: Editor, free: boolean): InsertionPage {
  const page = { editor, staves: layout(state.rust).staves, facts };
  if (free) return page;
  return {
    ...page,
    snap: {
      slurEnds: (params) => slurPlaces(state.rust, params.join()),
      score: () => shownFacts(state.rust),
      p3: (index) => paramsOf(state.score, index)[2] ?? 0,
      tolerance: snapTolerance(),
      view: view.visibleBox(),
    },
  };
}

/** Puts the mode's new item on the page: pressed at client point `from`, released at `to`; `free` leaves the guides out. */
function insert(from: Client, to: Client, dragged: boolean, free: boolean) {
  const tool = toolbar.tool;
  const editor = state.editor;
  if (!tool || !editor) return;
  const up = view.pageAt(to.x, to.y);
  state.lastPaper = up;
  if (tool.shape === 'text') {
    const under = textAt(to);
    if (under !== null && openText(under, to)) return;
  }
  const page = insertionPage(editor, free);
  const text = tool.shape === 'text' ? textOf(page, up) : null;
  if (text) {
    typeText(tool, text.place, text.lies);
    return;
  }
  const ends = endsOf(tool, page, view.pageAt(from.x, from.y), up, dragged);
  if (!ends) {
    message('There is no staff to put it on: add one first (F, then click the paper)', true);
    return;
  }
  const params = tool.make(ends.from, ends.to, facts);
  if (!params) return;
  // A slur whose ends both snapped gets the curve SCORE gives one of its length.
  if (ends.fitted) params[6] = Math.round(defaultCurve(Float32Array.from(params)) * 100) / 100;
  const change = edit((ed) => ed.insertItem(params, `Insert ${tool.noun()}`));
  if (change?.label) {
    tool.placed?.();
    showPreview(to, null, free);
  }
}

/** The text mode: a new text typed at `place`, lying there as `lies` says, in the font chosen, which follows the one it ends in. */
function typeText(tool: Tool, place: Place, lies: Lies) {
  const score = state.score;
  if (!score) return;
  preview.show(null);
  textEditor.end(true);
  const font = tool.groups.find((g) => g.id === 'font');
  const chosen = Number(font?.value ?? -1);
  const target: Target = {
    text: '',
    font: chosen < 0 ? score.textFont() : chosen,
    draw: (coded) => drawText(() => null, place, coded, lies),
    done(coded, last) {
      if (coded) {
        if (font?.options.some((o) => o.value === String(last))) font.value = String(last);
        edit((editor) => editor.typeText(coded, place, lies));
      } else redraw();
      ui.viewport.focus();
    },
  };
  textEditor.begin(target, null);
}

/** Takes the gestures on the page. */
function bindPointer() {
  interaction = bindInteraction(ui.viewport, ui.band, {
    editor: () => state.editor,
    itemAt,
    pageAt: (x, y) => view.pageAt(x, y),
    zoom: () => view.zoom,
    zoomAt: (zoom, at, clientX, clientY) => view.zoomAt(zoom, at, { clientX, clientY }),
    selected: selectionChanged,
    selectAll,
    edited,
    failed,
    command: runCommand,
    box(from, to) {
      edit((editor) => editor.drawBox(from, to));
      selectionChanged();
    },
    clickedPaper: (at) => (state.lastPaper = at),
    clicked: (at) => (state.pasteAt = at),
    open: (item, x, y) => openItem(item, { x, y }),
    handleAt: (x, y, finger) => handleAt(x, y, finger)?.index ?? null,
    handleBegin: beginHandle,
    handleTo: dragHandle,
    handleEnd: endHandle,
    moveBegin: beginMove,
    moveTo,
    moveEnd: () => (state.drag = null),
    hover,
    drawing: () => (drawing.active ? drawing : null),
    inserting: () => toolbar.tool !== null && state.score !== null,
    insertPreview: showPreview,
    insert,
  });
  ui.viewport.addEventListener('pointerleave', () => {
    pointer = null;
    if (!interaction?.busy()) preview.show(null);
    if (state.hover === null) return;
    state.hover = null;
    view.repaint();
  });
  ui.viewport.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'touch') pointer = { x: e.clientX, y: e.clientY };
    const p = view.pageAt(e.clientX, e.clientY);
    ui.cursor.textContent = state.score ? `x ${Math.round(p.x)}  y ${Math.round(p.y)}  (${inches(p.x).toFixed(2)} in, ${inches(p.y).toFixed(2)} in)` : '';
  });
}

/**
 * Keeps the app in the part of the window an on-screen keyboard leaves
 * visible: iOS lays the page out under the keyboard rather than resizing it.
 * A page the reader zoomed into is left as it is.
 */
function followVisualViewport() {
  const visible = window.visualViewport;
  if (!visible) return;
  const fit = () => {
    const covered = Math.abs(visible.scale - 1) < 0.01 && visible.height < document.documentElement.clientHeight - 1;
    ui.app.style.top = covered ? `${visible.offsetTop}px` : '';
    ui.app.style.height = covered ? `${visible.height}px` : '';
  };
  visible.addEventListener('resize', fit);
  visible.addEventListener('scroll', fit);
}

/** Opens the files dropped on the window. */
function bindDrop() {
  const hint = (show: boolean) => (ui.dropHint.hidden = !show);
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    hint(true);
  });
  window.addEventListener('dragleave', (e) => {
    if (e.relatedTarget === null) hint(false);
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    hint(false);
    // Files dropped on an open score are pages added to it; without one, they are opened.
    const files = [...(e.dataTransfer?.files ?? [])].filter((file) => /\.(mus|drw)$/i.test(file.name));
    if (files.length > 0) void openFiles(files, state.page !== null);
    else if ((e.dataTransfer?.files.length ?? 0) > 0) message('Only .mus and .DRW files can be opened', true);
  });
}

/** Gives the keyboard back to the page when an action left it nowhere in particular. */
function settleFocus() {
  const active = document.activeElement;
  if (!active || active === document.body || ui.app.querySelector('.appbar')!.contains(active)) ui.viewport.focus();
}

/** Zooms by one of WinScore's steps. */
function zoomBy(step: 1 | -1) {
  view.setZoom(stepZoom(view.zoom, step));
}

/** Undoes a step of the page shown, or of the drawing being made. */
const undo = () => (drawing.active ? (drawing.undo(), null) : edit((editor) => editor.undo()));
/** Redoes the step undone last. */
const redo = () => (drawing.active ? (drawing.redo(), null) : edit((editor) => editor.redo()));

/** The editor's commands, as menus of entries: the `?` dialog lists them. */
const menus = memoLast((): Menu[] =>
  appMenus({
    hasScore: () => state.score !== null,
    hasSelection: () => selection().length > 0,
    run: runCommand,
    runArea,
    supported: commandSupported,
    openDialog: (kind) => void openDialog(kind),
    transpose,
    copyToStaves,
    selectKinds,
    newScore: () => void newScore(),
    open: () => void chooseFiles(),
    samples: () => samples.map((s) => ({ title: s.title, open: () => void openSample(s) })),
    save: () => void save(),
    saveAs: desktop ? () => void save(true) : undefined,
    saveAll: () => void saveAll(),
    pages: () => state.pages.map((page, index) => ({ name: page.fileName, modified: page.modified, current: index === state.current, show: () => goToPage(index) })),
    newPage,
    addPages: () => void chooseFiles(true),
    closePage: () => void closePage(),
    stepPage,
    desktop: desktop !== null,
    exportSvg: () => void exportSvg(),
    print: () => void print(),
    undo,
    redo,
    cut: clipboard.cut,
    copy: clipboard.copy,
    paste: clipboard.paste,
    canPaste: () => clipboard.full,
    duplicate,
    selectAll,
    undoLabel: () => state.editor?.undoLabel() ?? null,
    redoLabel: () => state.editor?.redoLabel() ?? null,
    zoomIn: () => zoomBy(1),
    zoomOut: () => zoomBy(-1),
    fitWidth: () => view.fitWidth(),
    actualSize: () => view.setZoom(100),
    panelShown: () => state.panel,
    togglePanel: () => setPanel(!state.panel),
    shortcuts: showShortcuts,
    mcp: desktop ? () => void showMcp() : undefined,
    tools: () => tools,
    tool: () => toolbar.tool?.id ?? null,
    chooseTool: (id) => toolbar.choose(id),
  }),
);

/** The `?` dialog: every command of the menus, then keys and gestures. */
function showShortcuts() {
  showCommands(ui.shortcuts, ui.commandList, menus(), settleFocus);
}

/** Shortcuts that act on the whole app: open, save, print, help, the pages. */
function onAppKey(e: KeyboardEvent) {
  const command = appCommand(e);
  const pages = command === 'previous-page' || command === 'next-page';
  // A text that is typed belongs to the page shown, which stays.
  if (!command || dialogOpen() || (pages && isTextField(document.activeElement))) return;
  e.preventDefault();
  // Without a score there is nothing to save or print.
  if ((command === 'save' || command === 'save-all' || command === 'print') && !state.score) return;
  const actions: Record<AppCommand, () => void> = {
    help: showShortcuts,
    'previous-page': () => stepPage(-1),
    'next-page': () => stepPage(1),
    open: () => void chooseFiles(),
    save: () => void save(),
    'save-all': () => void saveAll(),
    print: () => void print(),
  };
  actions[command]();
}

/** Takes the controls of the app bar, the start screen and the panel, the keys, the page and dropped files. */
function bindControls() {
  ui.file.addEventListener('change', () => {
    const files = [...(ui.file.files ?? [])];
    if (files.length > 0) void openFiles(files, chooserAdds);
    ui.file.value = '';
  });
  ui.zoomIn.addEventListener('click', () => zoomBy(1));
  ui.zoomOut.addEventListener('click', () => zoomBy(-1));
  ui.zoom.addEventListener('change', () => view.setZoom(Number(ui.zoom.value)));
  ui.fit.addEventListener('click', () => view.fitWidth());
  ui.undo.addEventListener('click', undo);
  ui.redo.addEventListener('click', redo);
  ui.togglePanel.addEventListener('click', () => setPanel(!state.panel));
  ui.help.addEventListener('click', showShortcuts);
  ui.app.querySelectorAll<HTMLButtonElement>('.appbar button').forEach((button) => button.addEventListener('click', settleFocus));
  if (MOD !== '⌘') ui.shortcuts.querySelectorAll('kbd.mod').forEach((k) => (k.textContent = 'Ctrl'));
  window.addEventListener('keydown', onAppKey);
  window.addEventListener('keydown', (e) => {
    const step = zoomStep(e);
    if (step !== null && !isTextField(e.target)) zoomBy(step);
  });
  ui.startNew.addEventListener('click', () => void newScore());
  ui.startOpen.addEventListener('click', () => void chooseFiles());
  bindPointer();
  bindDrop();
  bindPanelGrip(ui.panel, ui.panelGrip);
  for (const moved of ['focusin', 'focusout']) ui.item.addEventListener(moved, () => redraw());
  followVisualViewport();
}

/** URL parameters for direct links and screenshots: sample (or new), zoom, select. Without one the start screen shows. */
async function applyQuery() {
  const query = new URLSearchParams(location.search);
  const wanted = query.get('sample');
  const sample = samples.find((s) => s.title === wanted || s.case === wanted);
  if (sample) await openSample(sample);
  else if (query.has('new')) await newScore();
  const zoom = Number(query.get('zoom'));
  if (zoom > 0 && state.score) view.setZoom(zoom);
  const selected = query.get('select');
  if (selected !== null && state.score) select(selected.split(',').map(Number), true);
  await loadFontsAndRepaint();
  ui.app.dataset.ready = 'true';
}

/** A failure that leaves the app unusable, shown over the page area. */
function fatal(title: string, err: unknown) {
  ui.stage.append(element('div', { className: 'fatal' }, [element('strong', {}, [title]), element('p', {}, [String(err)])]));
  message(`${title}: ${String(err)}`, true);
}

/** The scores bundled with the app; none, with a message, when their list cannot be read. */
async function loadSamples(): Promise<Sample[]> {
  try {
    return (await (await fetched('samples/index.json')).json()) as Sample[];
  } catch (err) {
    message(`Samples are not available: ${messageOf(err)}`, true);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Assistants through MCP (mcp.ts), in the desktop app

/** The largest side of an image `render_page` makes, in pixels. */
const MAX_RENDER_PX = 4000;
/** Above and below the staves an image of some of them shows, in engine units (half an inch). */
const RENDER_MARGIN = 2000;

/** The page, or staves `staves` of it, drawn as the window draws it at `zoom` percent (smaller where it would be too large), as a PNG (base64); throws when there are no such staves. */
async function renderPng(zoom: number, staves: [number, number] | null, withSelection: boolean) {
  await loadFaces(state.rust.texts);
  const paper = paperBox();
  const box = staves ? stavesBox(paper, layout(state.rust).staves, staves, RENDER_MARGIN) : paper;
  if (!box) throw new Error(`There are no staves from ${Math.min(...staves!)} to ${Math.max(...staves!)}`);
  const { width, height, transform } = frameOf(box, zoom, MAX_RENDER_PX);
  const canvas = element('canvas', { width, height });
  const highlights = withSelection ? selection().map((item) => ({ list: state.rust, item })) : [];
  paint(canvas.getContext('2d')!, { transform, paper, layers: layers(), highlights });
  return { data: canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, ''), width, height };
}

/** What assistants read and do of the window. */
const mcpHost: McpHost = {
  score: () => state.score,
  editor: () => state.editor,
  file: () => (state.page ? tabOf(state.page) : { name: '', path: null, modified: false }),
  pages: () => state.pages.map(tabOf),
  current: () => state.current,
  showPage: goToPage,
  closePage(index) {
    const page = state.pages[index];
    if (page) removePage(page);
  },
  busy,
  batch: asOneStep,
  select: (indices) => select(indices, true),
  undo: () => undo()?.label || null,
  redo: () => redo()?.label || null,
  facts,
  context(index) {
    const score = state.score;
    const info = score?.item(index);
    if (!score || !info) return { clef: null, symbolName, exact: () => 0 };
    const { code, params } = info;
    info.free();
    return contextOf(score, index, code, params);
  },
  nameOf,
  paramNames,
  staves: () => [...layout(state.rust).staves].sort((a, b) => a.number - b.number),
  paper() {
    const box = paperBox();
    return { width: box.x1 - box.x0, height: box.y1 - box.y0 };
  },
  render: renderPng,
  open: async (path, add) => void (await readPaths([path], add)),
  newScore: (add) => (add && state.page ? newPage() : openScore(Score.empty(), UNTITLED)),
  async save(path) {
    const page = state.page;
    const target = path ?? page?.path;
    if (!page || !target) throw new Error('The page has no file yet: give a path');
    await writePage(page, target);
    return target;
  },
  async saveAll() {
    const saved: string[] = [];
    const withoutFile: string[] = [];
    for (const page of state.pages.filter((p) => p.modified)) {
      if (!state.pages.includes(page)) continue; // closed while another was written
      if (page.path) {
        await writePage(page, page.path);
        saved.push(page.path);
      } else withoutFile.push(page.fileName);
    }
    return { saved, withoutFile };
  },
  async exportSvg(path) {
    if (!desktop || !state.score) throw new Error('No score to export');
    await desktop.write(path, new TextEncoder().encode(await embedFonts(state.score.exportSvg())));
  },
  notify: (text) => message(text),
  scripts: () => scriptsAllowed,
};

/** Whether assistants may run scripts in the page (run_script): the desktop app's setting, else allowed (tests). */
let scriptsAllowed = true;

/** Answers MCP messages: the desktop app's clients, and tests through `window.keaton.mcp`. */
const mcp = createMcpServer(mcpHost);

/** The desktop app's MCP dialog. */
async function showMcp() {
  if (!desktop) return;
  try {
    await showMcpDialog(ui.mcpDialog, desktop, (allowed) => (scriptsAllowed = allowed));
  } catch (err) {
    failed(err);
  }
}

// ---------------------------------------------------------------------------
// The desktop app

/** Whether the page has started, so files opened from outside can be taken. */
let started = false;

/** The files the system asked the desktop app to open (Finder, a drop): pages added to the score open, else opened together. */
async function takeOpened() {
  if (!desktop || !started) return;
  const paths = await desktop.openedFiles();
  if (paths.length > 0) await openPaths(paths, state.page !== null);
}

/** Takes the menu bar's commands, files opened from outside and closing, in the desktop app. */
function bindDesktop(app: NonNullable<typeof desktop>) {
  document.title = 'Keaton';
  const textFocused = () => isTextField(document.activeElement);
  const commands: Record<string, () => void> = {
    new: () => void newScore(),
    open: () => void chooseFiles(),
    'new-page': newPage,
    'add-pages': () => void chooseFiles(true),
    'close-page': () => void closePage(),
    'previous-page': () => !textFocused() && stepPage(-1),
    'next-page': () => !textFocused() && stepPage(1),
    save: () => void save(),
    'save-as': () => void save(true),
    'save-all': () => void saveAll(),
    'export-svg': () => void exportSvg(),
    print: () => void print(),
    // In a text field, and in a text typed on the page, Undo and Redo are its own.
    undo: () => (textEditor.active ? textEditor.undo() : textFocused() ? document.execCommand('undo') : undo()),
    redo: () => (textEditor.active ? textEditor.redo() : textFocused() ? document.execCommand('redo') : redo()),
    duplicate: () => !textFocused() && duplicate(),
    delete: () => {
      if (textFocused()) return;
      if (drawing.active) drawing.remove();
      else if (selection().length > 0) edit((editor) => editor.deleteSelection());
    },
    'zoom-in': () => state.score && zoomBy(1),
    'zoom-out': () => state.score && zoomBy(-1),
    'actual-size': () => state.score && view.setZoom(100),
    fit: () => state.score && view.fitWidth(),
    panel: () => state.score && setPanel(!state.panel),
    shortcuts: showShortcuts,
    mcp: () => void showMcp(),
    'default-app': () => void app.makeDefault().then((said) => message(said), failed),
  };
  app.onMenu((id) => {
    const modal = dialogOpen();
    if (modal && id !== 'undo' && id !== 'redo' && id !== 'mcp') return;
    commands[id]?.();
    if (!modal) settleFocus();
  });
  app.onOpened(() => void takeOpened());
  app.onDragging((over) => (ui.dropHint.hidden = !over));
  app.onCloseRequested(() => void mayDiscard().then((close) => close && app.close()));
  // Requests wait for the app's settings: whether scripts are allowed.
  const settled = app
    .mcpStatus()
    .then((status) => void (scriptsAllowed = status.scripts))
    .catch(() => void (scriptsAllowed = false));
  app.onMcpRequest((id, request) => void settled.then(() => mcp.handle(request)).then((response) => app.mcpRespond(id, response)));
  app.ready();
}

/** Starts the app: the desktop app's side, the WebAssembly module, the controls, then what the address asks for. */
async function main() {
  if (desktop) bindDesktop(desktop);
  try {
    await init();
  } catch (err) {
    fatal('The WebAssembly module could not be loaded, so scores cannot be opened. The browser or the hosting page may block WebAssembly.', err);
    return;
  }
  restoreDrawings();
  showZoom(view.zoom);
  samples = await loadSamples();
  setPanel(state.panel);
  bindControls();
  refreshStatus();
  renderSelection(ui.item, [], handlers, false);
  // For tests and the browser's console: items selected by number, as the panel numbers them.
  Object.assign(window, { keaton: { select: (items: number[]) => select(items, true), mcp: (message: unknown) => mcp.handle(message) } });
  await applyQuery();
  started = true;
  await takeOpened();
}

main().catch((err) => fatal('The app failed to start.', err));

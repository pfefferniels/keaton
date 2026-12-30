// The side panel: the selection, with buttons for what can be done to it and
// its settings (item-fields.ts), those seldom needed in groups to unfold.
// Several selected items are edited together: a setting shows their value where they agree
// and "Mixed" where they do not, and a change sets it in every one of them
// as one undo step.
import { splitFont } from './commands';
import { element } from './dom';
import { choose, formatParam, isSet, reader, sameValue, sharedSections } from './item-fields';
import type { Summary } from './items';
import { BETWEEN, BREAK, DIRECTION, FIT, INNER, type StemRow } from './stems';
import { fillFontMenu } from './text-dialog';
import type { Change, ChoiceSetting, ColourSetting, Context, NumberSetting, P, PairSetting, Section, Setting } from './item-fields';

/** What the panel shows of a selected item. */
export interface ItemDetails extends Summary {
  /** What its kind is called. */
  name: string;
  /** P1, P2, … */
  params: Float32Array;
  /** What its settings read from the rest of the score. */
  context: Context;
  /** A text item's characters, null for any other. */
  text: string | null;
  /** Whether the Rust renderer drew anything for this item; asked only when it is selected alone. */
  drawn?: boolean;
  /** Whether the drawing a user symbol shows is there; asked as `drawn` is. */
  drawing?: 'here' | 'missing';
}

/** The changes to one item, by index. */
export type ItemChanges = [index: number, changes: Change[]];

/** What the panel asks of the app. */
export interface PanelHandlers {
  /** Selects these items, the last one primary. */
  selectItems(items: number[]): void;
  /** Runs a SCORE command on the selection. */
  run(command: string): void;
  /** Sets parameters of items, each with changes of its own, as one undo step named after the setting `what`. */
  setParams(edits: ItemChanges[], what: string): void;
  /** Has a library symbol chosen in the symbol dialog, and hands it to `set`. */
  pickSymbol(set: (symbol: number) => void): void;
  /** Replaces a text item's characters. */
  setText(index: number, text: string): void;
  /** Gives text items one of WinScore's fonts (`_NN`). */
  setFont(items: number[], code: number): void;
  /** Runs a group command on what the selection spans; without a selection it asks for the area. */
  runArea(command: string): void;
  /** Transposes the selection or the page, as a dialog asks. */
  transpose(): void;
  /** Copies the selection, or staves, to other staves, as a dialog asks. */
  copyToStaves(): void;
  /** Selects all items of some kinds, as a dialog asks. */
  selectKinds(): void;
  /** Edits the drawing of a user symbol on the page. */
  editDrawing(index: number): void;
}

/** A selected item with its parameters as the settings read them. */
interface Member {
  item: ItemDetails;
  p: P;
}

/** What all `values` are, or null where they differ. */
function common<T>(values: T[], same: (a: T, b: T) => boolean = (a, b) => a === b): T | null {
  const [first] = values;
  return first !== undefined && values.every((v) => same(v, first)) ? first : null;
}

/** Equal values of a setting; one that cannot read an item gives NaN, equal to NaN. */
const sameNumber = (a: number, b: number) => sameValue(a, b) || (Number.isNaN(a) && Number.isNaN(b));

/** How a field shows a setting whose value differs between the selected items. */
function showMixed(input: HTMLInputElement) {
  input.placeholder = 'Mixed';
  input.classList.add('mixed');
}

/**
 * Sends, as one step of the setting `what`, what `edit` changes in each item
 * that changes something; false, sending nothing, when it cannot be read for one of them.
 */
function apply(what: string, members: Member[], edit: (p: P, ctx: Context) => Change[] | null, handlers: PanelHandlers): boolean {
  const edits: ItemChanges[] = [];
  for (const { item, p } of members) {
    const changes = edit(p, item.context);
    if (!changes) return false;
    const real = changes.filter(([n, v]) => Number.isFinite(v) && Math.fround(v) !== Math.fround(p(n)));
    if (real.length > 0) edits.push([item.index, real]);
  }
  if (edits.length > 0) handlers.setParams(edits, what);
  return true;
}

/** Rounds away the binary noise of stepping by tenths. */
const tidy = (v: number) => Math.round(v * 1e6) / 1e6;

/**
 * A text field that sets something on Enter or when left, steps with ↑/↓
 * (Shift: ten steps) and goes back to what it showed on Escape. Leaving it
 * sets the value after the keyboard has moved on, so the panel drawn anew
 * puts it in the next field.
 */
function editField(id: string, shown: string, set: (text: string) => boolean, step?: (delta: number) => void): HTMLInputElement {
  const input = element('input', { type: 'text', value: shown, id, spellcheck: false, autocomplete: 'off' });
  // The panel is drawn anew after a change; a blur of this field on its way out must not set it twice.
  let done = false;
  const commit = () => {
    if (done || input.value === shown) return;
    if (set(input.value)) done = true;
    else input.classList.add('invalid');
  };
  input.addEventListener('input', () => {
    input.classList.toggle('changed', input.value !== shown);
    input.classList.remove('invalid');
  });
  input.addEventListener('blur', () => setTimeout(commit));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commit();
    else if (e.key === 'Escape') {
      input.value = shown;
      input.classList.remove('changed', 'invalid');
      input.blur();
    } else if (step && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      step((e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1));
    } else return;
    e.stopPropagation();
  });
  return input;
}

/** A typed value goes to every item; ↑/↓ step each from its own. `what` names the setting it is part of. */
function numberInput(s: NumberSetting, members: Member[], handlers: PanelHandlers, what = s.label): HTMLInputElement {
  const value = common(members.map(({ p }) => s.get(p)), sameNumber);
  const input = editField(
    s.id,
    value === null ? '' : formatParam(value),
    (text) => {
      const parsed = Number.parseFloat(text);
      return Number.isFinite(parsed) && apply(what, members, (p) => s.set(parsed, p), handlers);
    },
    (delta) => apply(what, members, (p) => s.set(tidy(s.get(p) + delta * s.step), p), handlers),
  );
  input.inputMode = 'decimal';
  if (value === null) showMixed(input);
  return input;
}

/** The reading under a number field, where the items agree on it. */
function numberNote(s: NumberSetting, members: Member[]): string | null {
  return common(members.map(({ item, p }) => s.note?.(s.get(p), p, item.context) ?? null));
}

/** `text` as a note under a control; nothing for none. */
function note(text: string | null | undefined): HTMLElement[] {
  return text ? [element('span', { className: 'setting-note' }, [text])] : [];
}

/** A list or buttons; items that differ show none of the options. */
function choiceControl(s: ChoiceSetting, members: Member[], handlers: PanelHandlers): HTMLElement {
  const current = common(members.map(({ p }) => s.get(p)), sameNumber);
  const chosen = current === null ? -1 : s.options.findIndex((o) => sameValue(o.value, current));
  // What a value that is none of the options reads as, where the items agree on it.
  const other = current === null ? null : common(members.map(({ p }) => s.other?.(p) ?? null));
  const pick = (i: number) => apply(s.label, members, (p) => choose(s, s.options[i]!.value, p), handlers);
  if (s.buttons) {
    const buttons = s.options.map((o, i) => {
      const button = element('button', { type: 'button', id: `${s.id}-${i}`, textContent: o.label, className: i === chosen ? 'on' : '' });
      button.setAttribute('aria-pressed', String(i === chosen));
      button.addEventListener('click', () => pick(i));
      return button;
    });
    const group = element('div', { className: 'segmented' }, buttons);
    group.setAttribute('role', 'group');
    return element('div', { className: 'setting-control' }, [group, ...note(chosen >= 0 ? null : current === null ? 'Mixed' : other)]);
  }
  const select = element('select', { id: s.id });
  if (chosen < 0) {
    const shown = current === null ? 'Mixed' : (other ?? (s.other ? 'Mixed' : `Other (${formatParam(current)})`));
    select.append(new Option(shown, '', true, true));
  }
  select.append(...s.options.map((o, i) => new Option(o.label, String(i), false, i === chosen)));
  if (chosen < 0) select.options[0]!.disabled = true;
  select.addEventListener('change', () => pick(Number(select.value)));
  return select;
}

/**
 * Marks a control during whose use the selection shows its own colours, not
 * the selection's, and gives it the keyboard when it is pressed, which
 * Safari does not.
 */
function showsColours<E extends HTMLElement>(control: E): E {
  control.dataset.showsColours = '';
  control.addEventListener('pointerdown', () => control.focus());
  control.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') control.blur();
  });
  return control;
}

/** Whether such a control has the keyboard. */
export const showingColours = () => document.activeElement instanceof HTMLElement && 'showsColours' in document.activeElement.dataset;

/** A number's slider and its field, which follows it; letting go sets the value. */
function sliderControl(s: NumberSetting, [min, max]: [number, number], input: HTMLInputElement, members: Member[], handlers: PanelHandlers): HTMLElement {
  const value = common(members.map(({ p }) => s.get(p)), sameNumber);
  const slider = element('input', { type: 'range', id: `${s.id}-slider`, min: String(min), max: String(max), step: String(s.step) });
  slider.value = String(value ?? max);
  slider.setAttribute('aria-label', s.label);
  slider.addEventListener('input', () => {
    input.value = slider.value;
  });
  slider.addEventListener('change', () => apply(s.label, members, (p) => s.set(Number(slider.value), p), handlers));
  return element('div', { className: 'with-slider' }, [showsColours(slider), showsColours(input)]);
}

/** The control of one setting, and the element its label points at. */
function control(s: Exclude<Setting, PairSetting>, members: Member[], handlers: PanelHandlers): HTMLElement {
  switch (s.kind) {
    case 'number': {
      const input = numberInput(s, members, handlers);
      if (s.slider) return sliderControl(s, s.slider, input, members, handlers);
      const pick = s.pick === 'symbol' ? [chooseButton(s, members, handlers)] : [];
      const row = pick.length ? [element('div', { className: 'with-button' }, [input, ...pick])] : [input];
      return element('div', { className: 'setting-control' }, [...row, ...note(numberNote(s, members))]);
    }
    case 'choice':
      return choiceControl(s, members, handlers);
    case 'toggle': {
      const on = common(members.map(({ p }) => s.get(p)));
      const box = element('input', { type: 'checkbox', id: s.id, checked: on === true, indeterminate: on === null });
      box.addEventListener('change', () => apply(s.label, members, (p) => choose(s, box.checked, p), handlers));
      return element('div', { className: 'setting-control toggle' }, [box]);
    }
    case 'text': {
      const shown = common(members.map(({ item, p }) => s.show(p, item.context)));
      const { step } = s;
      const input = editField(
        s.id,
        shown ?? '',
        (text) => apply(s.label, members, (p, ctx) => s.parse(text, p, ctx), handlers),
        step && ((delta) => apply(s.label, members, (p, ctx) => step(delta, p, ctx), handlers)),
      );
      if (shown === null) showMixed(input);
      else if (s.placeholder) input.placeholder = s.placeholder;
      const reading = common(members.map(({ item, p }) => s.note?.(p, item.context) ?? null));
      return element('div', { className: 'setting-control' }, [input, ...note(reading)]);
    }
    case 'colour':
      return colourControl(s, members, handlers);
  }
}

/** The browser's colour field. */
function colourControl(s: ColourSetting, members: Member[], handlers: PanelHandlers): HTMLElement {
  const shown = common(members.map(({ p }) => s.get(p)));
  const input = element('input', { type: 'color', id: s.id, value: shown ?? '#000000' });
  input.addEventListener('change', () => apply(s.label, members, (p) => s.set(input.value, p), handlers));
  return element('div', { className: 'setting-control' }, [showsColours(input), ...note(shown === null ? 'Mixed' : null)]);
}

/** The button that picks the value of `s` in the symbol dialog. */
function chooseButton(s: NumberSetting, members: Member[], handlers: PanelHandlers): HTMLButtonElement {
  const button = element('button', { type: 'button', textContent: 'Choose…', title: 'Pick the symbol from the libraries' });
  button.addEventListener('click', () => handlers.pickSymbol((symbol) => apply(s.label, members, (p) => s.set(symbol, p), handlers)));
  return button;
}

/** Two number fields on one row. */
function pairControl(s: PairSetting, members: Member[], handlers: PanelHandlers): HTMLElement {
  const halves = s.fields.map((f) =>
    element('div', { className: 'pair-half' }, [
      numberInput(f, members, handlers, s.label),
      element('label', { htmlFor: f.id, className: 'setting-note' }, [[f.label, numberNote(f, members)].filter(Boolean).join(' · ')]),
    ]),
  );
  return element('div', { className: 'setting-control pair' }, halves);
}

/**
 * Label and control of one setting: a row of the settings grid. `of` is how
 * many items are selected; under the label, how many of them the setting
 * fits when not all.
 */
function settingRow(s: Setting, members: Member[], of: number, handlers: PanelHandlers): HTMLElement[] {
  const target = s.kind === 'pair' ? s.fields[0].id : s.kind === 'choice' && s.buttons ? '' : s.id;
  const some = members.length < of;
  const title = [s.help ?? s.label, some ? `Applies to the ${members.length} of the ${of} selected items it fits.` : ''].filter(Boolean).join(' ');
  const label = element('label', { className: 'setting-label', title }, [
    s.label,
    ...(some ? [element('span', { className: 'setting-some' }, [`${members.length} of ${of}`])] : []),
  ]);
  if (target) label.htmlFor = target;
  const body = s.kind === 'pair' ? pairControl(s, members, handlers) : control(s, members, handlers);
  if (s.help) body.title = s.help;
  return [label, body];
}

/** Where the browser keeps `unfoldedTitles`. */
const UNFOLDED_KEY = 'keaton.unfolded';

/** The titles of the groups left unfolded, for every item that has them. */
function unfoldedTitles(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(UNFOLDED_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

/** Keeps whether the group `title` is open. */
function rememberUnfolded(title: string, open: boolean) {
  const titles = unfoldedTitles();
  if (open) titles.add(title);
  else titles.delete(title);
  try {
    localStorage.setItem(UNFOLDED_KEY, JSON.stringify([...titles]));
  } catch {
    // The setting is a convenience; without storage it is not kept.
  }
}

/** A group under its title; a folded one marks its title when something in it is `changed`. */
function group(section: Section, changed: boolean, rows: HTMLElement[]): HTMLElement {
  const grid = element('div', { className: 'settings-grid' }, rows);
  if (!section.folded) return element('section', { className: 'settings' }, [element('h3', {}, [section.title]), grid]);
  const summary = element('summary', { title: changed ? 'Something here is not at its default' : '' }, [element('h3', { className: changed ? 'changed' : '' }, [section.title])]);
  const details = element('details', { className: 'settings', open: unfoldedTitles().has(section.title) }, [summary, grid]);
  // On the click (or key) rather than the later `toggle` event: a change right after it draws the panel anew.
  summary.addEventListener('click', () => rememberUnfolded(section.title, !details.open));
  return details;
}

/** The settings the selected items share, each for the items it fits. */
function sections(members: Member[], handlers: PanelHandlers): HTMLElement[] {
  const codes = [...new Set(members.map(({ item }) => item.code))];
  return sharedSections(codes).flatMap((section) => {
    let changed = false;
    const rows = section.settings.flatMap((s) => {
      const fit = members.filter(({ p }) => s.when?.(p) ?? true);
      changed ||= section.folded === true && fit.some(({ item, p }) => isSet(s, p, item.context));
      return fit.length > 0 ? settingRow(s, fit, members.length, handlers) : [];
    });
    return rows.length > 0 ? [group(section, changed, rows)] : [];
  });
}

/** WinScore's font menu, for text items. */
function fontMenu(items: number[], handlers: PanelHandlers): HTMLSelectElement {
  const font = element('select', { id: 'item-font', title: "WinScore's font menu (FNTnn)" });
  fillFontMenu(font, 'Font…');
  font.addEventListener('change', () => {
    if (Number(font.value) >= 0) handlers.setFont(items, Number(font.value));
  });
  return font;
}

/** The characters of a text item, editable, and a font menu for it, which shows the font code the text starts with. */
function textEditor(item: ItemDetails, stored: string, handlers: PanelHandlers): HTMLElement {
  // Without a font code of its own what is typed keeps the item's font.
  const { font: code, characters: text } = splitFont(stored);
  const input = element('input', { type: 'text', value: text, id: 'item-text', spellcheck: false, title: 'The text; Enter sets it' });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && input.value !== text) handlers.setText(item.index, input.value);
    if (e.key === 'Escape') input.value = text;
  });
  const font = fontMenu([item.index], handlers);
  if (code) {
    const value = String(Number(code.slice(1)));
    if (![...font.options].some((o) => o.value === value)) font.append(new Option(code, value));
    font.value = value;
  }
  return element('div', { className: 'text-editor' }, [input, font]);
}

/** A button that sends `command` to the selection. */
function commandButton(label: string, command: string, title: string, handlers: PanelHandlers, className = ''): HTMLButtonElement {
  const button = element('button', { type: 'button', textContent: label, title: `${title} (${command})`, className });
  button.dataset.command = command;
  button.addEventListener('click', () => handlers.run(command));
  return button;
}

/** What can be done to the selection: WinScore's edit-mode buttons. */
function actions(handlers: PanelHandlers): HTMLElement {
  const nudge = element('div', { className: 'nudge' }, [
    commandButton('←', 'L1', 'Left one step, also ←', handlers),
    commandButton('→', 'R1', 'Right one step, also →', handlers),
    commandButton('↑', 'U1', 'Up one step, also ↑', handlers),
    commandButton('↓', 'D1', 'Down one step, also ↓', handlers),
  ]);
  nudge.setAttribute('role', 'group');
  nudge.setAttribute('aria-label', 'Move');
  return element('div', { className: 'item-actions' }, [
    nudge,
    commandButton('Flip', 'FLI', 'Flip the stem, curve or symbol', handlers),
    commandButton('Center', 'CN', 'Center on the nearest note or rest', handlers),
  ]);
}

/** P1 of notes and beams. */
const NOTE = 1;
const BEAM = 6;
/** Whether the beam buttons count notes whose stems go against the beam too; kept while the app is open. */
let bothSides = false;

/** A row of command buttons after its name; `run` sends a command. */
function stemRow(row: StemRow, run: (command: string) => void): HTMLElement[] {
  const buttons = row.commands.map(({ label, title, command, both }) => {
    const button = element('button', { type: 'button', textContent: label });
    const sent = () => (bothSides && both ? both.command : command);
    button.title = `${title} (${sent()})`;
    button.dataset.command = sent();
    button.addEventListener('click', () => run(sent()));
    return button;
  });
  const group = element('div', { className: 'segmented' }, buttons);
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', row.label);
  return [element('span', { className: 'setting-label' }, [row.label]), element('div', { className: 'setting-control' }, [group])];
}

/** The commands for the beams and the stems of the selection; nothing where there are neither. */
function stemActions(members: Member[], handlers: PanelHandlers): HTMLElement[] {
  const count = (code: number) => members.filter(({ item }) => item.code === code).length;
  const [notes, beams] = [count(NOTE), count(BEAM)];
  if (notes + beams === 0) return [];
  const grid = element('div', { className: 'settings-grid' });
  const draw = () => {
    const box = element('input', { type: 'checkbox', id: 'both-sides', checked: bothSides });
    box.addEventListener('change', () => {
      bothSides = box.checked;
      draw();
      grid.querySelector<HTMLElement>('#both-sides')?.focus();
    });
    const help = 'The beam has notes above and below it: the stems that go against it count too';
    grid.replaceChildren(
      ...(notes > 1 ? stemRow(DIRECTION, handlers.runArea) : []),
      ...stemRow(FIT, handlers.run),
      ...(beams > 0 ? [...stemRow(INNER, handlers.run), ...stemRow(BREAK, handlers.run)] : []),
      element('label', { className: 'setting-label', htmlFor: 'both-sides', title: help }, ['Notes on both sides']),
      element('div', { className: 'setting-control toggle', title: help }, [box]),
      ...(beams > 0 && bothSides ? stemRow(BETWEEN, handlers.run) : []),
    );
  };
  draw();
  return [element('section', { className: 'settings stem-actions' }, [element('h3', {}, [beams > 0 ? 'Stems and beams' : 'Stems']), grid])];
}

/** A button that calls `run`. */
function plainButton(label: string, title: string, id: string, run: () => void): HTMLButtonElement {
  const button = element('button', { type: 'button', textContent: label, title });
  button.dataset.action = id;
  button.addEventListener('click', run);
  return button;
}

/** What can be done with a passage: the selection, or without one what the dialog asks for. */
function passageActions(codes: number[], handlers: PanelHandlers): HTMLElement {
  const none = codes.length === 0;
  return element('div', { className: 'item-actions' }, [
    ...(none || (codes.length > 1 && codes.includes(NOTE)) ? [plainButton('Transpose…', 'Notes, keys and chord names up or down by an interval', 'transpose', handlers.transpose)] : []),
    plainButton('Copy to staves…', none ? 'Copies of one or more staves on others' : 'Copies of the selection at the same place on other staves', 'copy-to-staves', handlers.copyToStaves),
    ...(none ? [plainButton('Change all of a kind…', 'Select all notes, slurs, texts … of the page or some staves, to change them together', 'select-kinds', handlers.selectKinds)] : []),
  ]);
}

/** What can be done to the page while nothing is selected. */
function pageActions(handlers: PanelHandlers): HTMLElement[] {
  const fit = commandButton('Fit all to beams', 'ADJ', 'Every stem of the page ends at its beam', handlers);
  return [
    element('section', { className: 'settings page-actions' }, [
      element('h3', {}, ['Page']),
      passageActions([], handlers),
      element('div', { className: 'settings-grid' }, [
        ...stemRow({ ...DIRECTION, label: 'Stems' }, handlers.runArea),
        element('span', { className: 'setting-label' }),
        element('div', { className: 'setting-control' }, [fit]),
      ]),
    ]),
  ];
}

const TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" /></svg>';

/** What the panel says when there is nothing to show. */
function emptyState(title: string, text: string): HTMLElement[] {
  return [element('h2', {}, [title]), element('p', { className: 'muted hint' }, [text])];
}

/**
 * What a selection of several items says of itself: how many, and when they
 * are of different kinds, a button per kind that selects only those.
 */
function selectionHead(members: Member[], step: HTMLElement, handlers: PanelHandlers): HTMLElement[] {
  const kinds = new Map<number, ItemDetails[]>();
  for (const { item } of members) kinds.set(item.code, [...(kinds.get(item.code) ?? []), item]);
  const only = kinds.size === 1 ? [element('span', { className: 'muted' }, [` · ${members[0]!.item.name}`])] : [];
  const head = element('header', { className: 'item-head' }, [element('h2', {}, [`${members.length} items`, ...only]), step]);
  if (kinds.size === 1) return [head];
  const chips = [...kinds.values()].map((items) => {
    const { name } = items[0]!;
    const button = element('button', { type: 'button', title: `Select only the ${items.length} of kind ${name}` }, [
      element('span', {}, [name]),
      element('span', { className: 'count' }, [String(items.length)]),
    ]);
    button.addEventListener('click', () => handlers.selectItems(items.map((item) => item.index)));
    return button;
  });
  const row = element('div', { className: 'item-kinds' }, chips);
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', 'Select only one kind');
  return [head, row];
}

/** Fills `section` with the panel for the selected items `items`, the primary one last; without a score or a selection with what to do for one. */
export function renderSelection(section: HTMLElement, items: ItemDetails[], handlers: PanelHandlers, hasScore = true) {
  if (!hasScore) {
    section.replaceChildren(...emptyState('No score open', 'Start a new score or open one from the start screen.'));
    return;
  }
  const members = items.map((item) => ({ item, p: reader(item.params) }));
  const item = members.length === 1 ? members[0]!.item : null;
  if (members.length === 0) {
    const touch = matchMedia('(pointer: coarse)').matches;
    section.replaceChildren(
      ...emptyState(
        'Nothing selected',
        touch
          ? 'Tap an item on the page. A long press adds to the selection; a long press and a drag select what is inside a box.'
          : 'Click an item on the page. Shift-click adds to the selection; dragging over empty paper selects what is inside.',
      ),
      ...pageActions(handlers),
    );
    return;
  }
  const notes: HTMLElement[] = item
    ? [
        ...(item.text !== null ? [textEditor(item, item.text, handlers)] : []),
        ...(item.drawing === 'here' ? [element('div', { className: 'item-actions' }, [plainButton('Edit drawing', 'Change its lines and shapes on the page; also a double click on it', 'edit-drawing', () => handlers.editDrawing(item.index))])] : []),
        ...(item.drawing === 'missing' ? [element('p', { className: 'muted' }, ['The .DRW file it is drawn from is missing: open that too, or drop it on the window.'])] : []),
        ...(item.drawn === false && !item.drawing ? [element('p', { className: 'muted' }, ['The Rust renderer does not draw this item yet.'])] : []),
      ]
    : [
        element('p', { className: 'muted hint batch-hint' }, ['A setting changed here changes in all of them; ↑/↓ step each from its own value.']),
        ...(items.every((i) => i.text !== null) ? [element('div', { className: 'text-editor' }, [fontMenu(items.map((i) => i.index), handlers)])] : []),
      ];
  const remove = commandButton('', 'DE', 'Delete, also Del', handlers, 'danger');
  remove.innerHTML = TRASH;
  remove.setAttribute('aria-label', 'Delete');
  const step = element('div', { className: 'item-step' }, [
    remove,
    commandButton('‹', 'B', 'Previous item, also Shift+Enter', handlers),
    commandButton('›', 'NEX', 'Next item, also Enter', handlers),
  ]);
  const head = item
    ? [element('header', { className: 'item-head' }, [element('h2', {}, [`Item ${item.index} · ${item.name}`]), step])]
    : selectionHead(members, step, handlers);
  const codes = members.map((m) => m.item.code);
  section.replaceChildren(...head, actions(handlers), passageActions(codes, handlers), ...notes, ...stemActions(members, handlers), ...sections(members, handlers));
}

/**
 * Under the page (a narrow screen), the panel's top edge is a grip: dragging
 * it sets how much of the height the panel takes, between a fifth and most.
 */
export function bindPanelGrip(panel: HTMLElement, grip: HTMLElement) {
  grip.addEventListener('pointerdown', (e) => {
    const area = panel.parentElement!.getBoundingClientRect();
    const offset = e.clientY - panel.getBoundingClientRect().top;
    grip.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => {
      const share = (area.bottom - (m.clientY - offset)) / area.height;
      panel.style.setProperty('--panel-share', `${(Math.min(0.85, Math.max(0.2, share)) * 100).toFixed(1)}%`);
    };
    const end = () => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', end);
      grip.removeEventListener('pointercancel', end);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
    e.preventDefault();
  });
}

// The dialogs for a passage (passage.ts): Transpose, Copy to staves and
// Change all of a kind. Each says where, then what, in one dialog element
// whose fields are made anew when it opens.
import { element } from './dom';
import type { Summary } from './items';
import { acrossStaves, CLEFS, INTERVALS, kindsOf, regionOf, stavesOf, within, type Region, type Transposition } from './passage';

/** What the dialogs read of the page shown. */
export interface PassageFacts {
  items: Summary[];
  /** The selected ones, by file index. */
  selected: number[];
  /** What items of a code are called. */
  nameOf(code: number): string;
}

/** The dialogs, each of which resolves with what was asked for, or null when cancelled. */
export interface PassageDialogs {
  transpose(facts: PassageFacts): Promise<{ region: Region; how: Transposition } | null>;
  /** The items to copy, and the staves their lowest one goes to. */
  copy(facts: PassageFacts): Promise<{ source: Summary[]; targets: number[] } | null>;
  /** The items of the kinds chosen, by file index. */
  kinds(facts: PassageFacts): Promise<number[] | null>;
}

/** Buttons side by side, of which one is on. */
function segments<T extends string>(label: string, options: { value: T; label: string; title?: string }[], start: T, changed: (value: T) => void) {
  let value = start;
  const buttons = options.map((o) => {
    const button = element('button', { type: 'button', textContent: o.label, title: o.title ?? '' });
    button.dataset.value = o.value;
    button.addEventListener('click', () => {
      value = o.value;
      show();
      changed(value);
    });
    return button;
  });
  const show = () =>
    buttons.forEach((button) => {
      const on = button.dataset.value === value;
      button.classList.toggle('on', on);
      button.setAttribute('aria-pressed', String(on));
    });
  show();
  const row = element('div', { className: 'segmented' }, buttons);
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', label);
  return {
    row,
    get value() {
      return value;
    },
  };
}

/** Buttons of which any number are on; `chosen` changes with them. */
function chips<T extends number>(label: string, options: { value: T; label: string; count?: number; title?: string; disabled?: boolean }[], chosen: Set<T>, changed: () => void): HTMLElement {
  const buttons = options.map((o) => {
    const button = element('button', { type: 'button', title: o.title ?? '', disabled: o.disabled ?? false }, [
      element('span', {}, [o.label]),
      ...(o.count === undefined ? [] : [element('span', { className: 'count' }, [String(o.count)])]),
    ]);
    button.dataset.value = String(o.value);
    button.setAttribute('aria-pressed', String(chosen.has(o.value)));
    button.addEventListener('click', () => {
      if (!chosen.delete(o.value)) chosen.add(o.value);
      button.setAttribute('aria-pressed', String(chosen.has(o.value)));
      changed();
    });
    return button;
  });
  const row = element('div', { className: 'item-kinds chips' }, buttons);
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', label);
  return row;
}

/** Where: the whole page, what is selected or some staves. */
function whereField(facts: PassageFacts, options: { page: boolean }, changed: () => void) {
  const staves = stavesOf(facts.items);
  const picked = facts.items.filter((item) => facts.selected.includes(item.index));
  type Where = 'page' | 'selection' | 'staves';
  const offered: { value: Where; label: string; title: string }[] = [
    ...(options.page ? [{ value: 'page' as const, label: 'Whole page', title: 'Every staff' }] : []),
    ...(picked.length > 0 ? [{ value: 'selection' as const, label: 'Selection', title: `The ${picked.length} selected items` }] : []),
    { value: 'staves', label: 'Staves', title: 'Staves by number; 1 is the lowest' },
  ];
  const list = (label: string, start: number | undefined) => {
    const select = element('select', { title: label });
    select.setAttribute('aria-label', label);
    select.append(...[...staves].reverse().map((n) => new Option(String(n), String(n), false, n === start)));
    select.addEventListener('change', changed);
    return select;
  };
  const from = list('From staff', options.page ? staves[0] : staves.at(-1));
  const to = list('To staff', staves.at(-1));
  const range = element('span', { className: 'staff-range' }, [from, 'to', to]);
  const start: Where = picked.length > 1 || (!options.page && picked.length > 0) ? 'selection' : options.page ? 'page' : 'staves';
  const show = () => (range.hidden = where.value !== 'staves');
  const where = segments<Where>('Where', offered, start, () => {
    show();
    changed();
  });
  show();
  const ends = (): Region => (where.value === 'staves' ? acrossStaves(Number(from.value), Number(to.value)) : acrossStaves(staves[0] ?? 1, staves.at(-1) ?? 1));
  return {
    field: element('div', { className: 'where' }, [where.row, range]),
    /** The passage chosen. */
    region: (): Region => (where.value === 'selection' ? (regionOf(picked) ?? ends()) : ends()),
    /** Its items: the selected ones alone, or all in it. */
    items: (): Summary[] => {
      if (where.value === 'selection') return picked;
      const { bottom, top } = ends();
      // Staves whole: what stands left of position 0 or right of 200 belongs to them.
      return within(facts.items, { bottom, top, left: -Infinity, right: Infinity });
    },
  };
}

/** A checkbox with its words. */
function check(label: string, title: string, on: boolean) {
  const box = element('input', { type: 'checkbox', checked: on });
  return { box, row: element('label', { className: 'check', title }, [box, ` ${label}`]) };
}

/** The dialogs, shown in `dialog`. */
export function createPassageDialogs(dialog: HTMLDialogElement): PassageDialogs {
  /** Shows a dialog of `rows` (a label and its control); resolves with whether `action` was pressed. */
  const ask = (title: string, hint: string, rows: [string, Node][], action: HTMLButtonElement): Promise<boolean> => {
    const cancel = element('button', { type: 'submit', value: 'cancel', textContent: 'Cancel', formNoValidate: true });
    Object.assign(action, { type: 'submit', value: 'go', className: 'primary' });
    const form = element('form', { method: 'dialog' }, [
      element('h2', {}, [title]),
      element('div', { className: 'text-fields' }, rows.flatMap(([label, control]) => [element('span', { className: 'field-label' }, [label]), control])),
      element('div', { className: 'dialog-actions' }, [element('span', { className: 'muted' }, [hint]), element('span', { className: 'spacer' }), cancel, action]),
    ]);
    dialog.replaceChildren(form);
    dialog.setAttribute('aria-label', title);
    dialog.returnValue = '';
    dialog.showModal();
    action.focus();
    return new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'go'), { once: true }));
  };

  return {
    async transpose(facts) {
      const action = element('button', { textContent: 'Transpose' });
      const way = segments('Direction', [{ value: 'up', label: '↑ Up' }, { value: 'down', label: '↓ Down' }], 'up', () => {});
      const interval = element('select', { id: 'transpose-interval' });
      interval.setAttribute('aria-label', 'Interval');
      interval.append(...INTERVALS.map(({ half, label }) => new Option(label, String(half), false, half === 2)));
      const clef = element('select', { id: 'transpose-clef' });
      clef.setAttribute('aria-label', 'Clef');
      clef.append(new Option('As it is', ''), ...CLEFS.map((name, p5) => new Option(name, String(p5))));
      const where = whereField(facts, { page: true }, () => {});
      const keys = check('Add key signatures where there are none', 'The new key on staves that have no key signature', false);
      const stems = check('Turn stems to normal', 'Up below the middle line, down from it on; leave it off for two voices on a staff', false);
      const cue = check('Cue notes too', 'Also the notes of cue size', true);
      const useful = () => {
        action.disabled = Number(interval.value) === 0 && clef.value === '' && !stems.box.checked;
      };
      [interval, clef, stems.box].forEach((control) => control.addEventListener('change', useful));
      const rows: [string, Node][] = [
        ['Where', where.field],
        ['By', element('div', { className: 'where' }, [way.row, interval])],
        ['Clef', clef],
        ['', element('div', { className: 'checks' }, [keys.row, stems.row, cue.row])],
      ];
      if (!(await ask('Transpose', 'Key signatures and chord names follow.', rows, action))) return null;
      const half = Number(interval.value) * (way.value === 'up' ? 1 : -1);
      const how = { half, clef: clef.value === '' ? null : Number(clef.value), keys: keys.box.checked, stems: stems.box.checked, cue: cue.box.checked };
      return { region: where.region(), how };
    },

    async copy(facts) {
      const action = element('button', { textContent: 'Copy' });
      const targets = new Set<number>();
      const staves = stavesOf(facts.items);
      const next = (staves.at(-1) ?? 0) + 1;
      const holder = element('div');
      const useful = () => (action.disabled = targets.size === 0 || where.items().length === 0);
      const offer = () => {
        const source = regionOf(where.items());
        if (source) targets.delete(source.bottom);
        const options = [...staves, next].map((n) => ({
          value: n,
          label: n === next ? `${n} (new)` : String(n),
          title: n === source?.bottom ? 'Where it comes from' : n === next ? 'A new staff above' : `Staff ${n}`,
          disabled: n === source?.bottom,
        }));
        holder.replaceChildren(chips('To staves', options, targets, useful));
        useful();
      };
      const where = whereField(facts, { page: false }, offer);
      offer();
      if (!(await ask('Copy to staves', 'Staff 1 is the lowest.', [['Copy', where.field], ['To staves', holder]], action))) return null;
      return { source: where.items(), targets: [...targets].sort((a, b) => a - b) };
    },

    async kinds(facts) {
      const action = element('button');
      const chosen = new Set<number>();
      const holder = element('div');
      const found = () => kindsOf(where.items()).filter((kind) => chosen.has(kind.code)).flatMap((kind) => kind.items);
      const useful = () => {
        const count = found().length;
        action.textContent = count === 0 ? 'Select' : `Select ${count}`;
        action.disabled = count === 0;
      };
      const offer = () => {
        const options = kindsOf(where.items()).map((kind) => ({ value: kind.code, label: facts.nameOf(kind.code), count: kind.items.length }));
        holder.replaceChildren(chips('Kinds', options, chosen, useful));
        useful();
      };
      const where = whereField(facts, { page: true }, offer);
      offer();
      const done = await ask('Change all of a kind', 'The side panel then changes all of them at once.', [['Where', where.field], ['What', holder]], action);
      return done ? found() : null;
    },
  };
}

// The palette beside the page, with the select tool and the insertion modes
// (tools.ts), each with its key, and the bar under the app bar with the
// options of the mode in force.
// Keys on the page choose a mode (N a note, S a slur …); the mode's own key
// again, V or Escape go back to selecting. In a mode, 1 … 9 pick from its
// first row of options (for notes and rests the value, from the 64th to the
// breve) and . sets a dot or takes it off.
import { dialogOpen, element, isField } from './dom';
import { SELECT, type Group, type Tool } from './tools';

/** What the toolbar asks of the app. */
export interface ToolbarHooks {
  /** Whether a score is open, so a mode can be chosen. */
  ready(): boolean;
  /** Whether a gesture on the page is in progress, or a symbol being drawn, which keeps its keys (Escape cancels it). */
  busy(): boolean;
  /** The mode changed; null is selecting. */
  changed(tool: Tool | null): void;
  /** An option of the mode changed. */
  optionChanged(tool: Tool): void;
  /** Opens the chooser of a `choose` option (the symbol library); resolves with the value and its name. */
  choose(group: Group): Promise<{ value: string; label: string } | null>;
  /** A control of the toolbar was used: the keyboard goes back to the page. */
  done(): void;
}

/** The palette and the options bar. */
export interface Toolbar {
  /** The insertion mode in force; null while selecting. */
  readonly tool: Tool | null;
  /** Chooses a mode by its id; null or `select` goes back to selecting. */
  choose(id: string | null): void;
  /** Shows `controls` in place of the mode's options (while a text is typed); null puts those back. */
  showInstead(controls: Node[] | null): void;
  /** Shows the toolbar for a score, or hides it. */
  setVisible(shown: boolean): void;
}

/** The key as the button shows it. */
const keyName = (key: string) => key.toUpperCase();

/** The first row of buttons of a mode, which the keys 1 … 9 pick from. */
const digitGroup = (t: Tool) => t.groups.find((g) => g.kind === 'buttons');

/** What a key does to the modes: chooses one (null: selecting), or sets an option of the one in force. */
export type ToolKey = { choose: string | null } | { set: Group; value: string };

/** What `key` (as KeyboardEvent.key names it) does with the modes `tools` while `tool` is in force; null when it is not the toolbar's. */
export function toolKey(key: string, tool: Tool | null, tools: Tool[]): ToolKey | null {
  const pressed = key.length === 1 ? key.toLowerCase() : key;
  if ((pressed === 'Escape' && tool) || pressed === SELECT.key) return { choose: null };
  const chosen = tools.find((t) => t.key === pressed);
  if (chosen) return { choose: chosen === tool ? null : chosen.id };
  if (!tool) return null;
  if (/^[1-9]$/.test(pressed)) {
    const group = digitGroup(tool);
    const option = group?.options[Number(pressed) - 1];
    return group && option ? { set: group, value: option.value } : null;
  }
  const dots = pressed === '.' ? tool.groups.find((g) => g.id === 'dots') : undefined;
  return dots ? { set: dots, value: dots.value === '0' ? '1' : '0' } : null;
}

/** What to do with the pointer in a mode, for the options bar. */
const HINTS: Record<Tool['shape'], string> = {
  span: 'Drag from start to end',
  reach: 'Click a staff, or drag across the staves it joins',
  text: 'Click and type',
  staff: 'Click at its height',
  draw: 'Draw on the page',
  point: 'Click on a staff',
};

/** The toolbar of the modes `tools`: the palette in `toolRow`, their options in `options`. It starts out selecting. */
export function createToolbar(toolRow: HTMLElement, options: HTMLElement, tools: Tool[], hooks: ToolbarHooks): Toolbar {
  let tool: Tool | null = null;
  let instead: Node[] | null = null;
  toolRow.setAttribute('role', 'toolbar');
  toolRow.setAttribute('aria-label', 'Insertion modes');
  toolRow.setAttribute('aria-orientation', 'vertical');
  options.setAttribute('aria-label', 'Options of the mode');

  /** The palette's button for a mode. */
  const toolButton = (id: string, key: string, label: string, title: string, icon: string) => {
    const button = element('button', { type: 'button', className: 'tool', title: `${title} (${keyName(key)})` });
    button.dataset.tool = id;
    button.setAttribute('aria-label', label);
    button.innerHTML = icon;
    button.append(element('kbd', { textContent: keyName(key) }));
    button.addEventListener('click', () => {
      choose(id === tool?.id ? null : id);
      hooks.done();
    });
    return button;
  };
  toolRow.append(toolButton(SELECT.id, SELECT.key, SELECT.label, SELECT.title, SELECT.icon), element('span', { className: 'tool-sep' }));
  tools.forEach((t) => toolRow.append(toolButton(t.id, t.key, t.label, t.title, t.icon)));

  /** Sets an option of mode `t`. */
  const set = (t: Tool, g: Group, value: string) => {
    g.value = value;
    renderOptions();
    hooks.optionChanged(t);
  };

  /** The control of option `g` of mode `t`. */
  function control(t: Tool, g: Group): HTMLElement {
    const first = g === digitGroup(t);
    if (g.kind === 'buttons') {
      const row = element('span', { className: 'segmented' });
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', g.label);
      g.options.forEach((o, i) => {
        const digit = first && i < 9 ? ` (${i + 1})` : '';
        const button = element('button', { type: 'button', title: `${o.title ?? o.label}${digit}` });
        button.dataset.option = `${g.id}:${o.value}`;
        if (o.icon) {
          button.innerHTML = o.icon;
          button.setAttribute('aria-label', o.label);
          button.classList.add('has-icon');
        } else button.textContent = o.label;
        button.setAttribute('aria-pressed', String(o.value === g.value));
        button.addEventListener('click', () => {
          set(t, g, o.value);
          hooks.done();
        });
        row.append(button);
      });
      return row;
    }
    if (g.kind === 'select') {
      const select = element('select', { title: g.label });
      select.dataset.option = g.id;
      select.append(...g.options.map((o) => new Option(o.label, o.value, false, o.value === g.value)));
      select.addEventListener('change', () => {
        set(t, g, select.value);
        hooks.done();
      });
      return select;
    }
    if (g.kind === 'number') {
      const input = element('input', { type: 'number', min: '1', step: '1', value: g.value, title: g.label });
      input.dataset.option = g.id;
      input.addEventListener('change', () => set(t, g, input.value));
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter' || e.key === 'Escape') hooks.done();
      });
      return input;
    }
    const button = element('button', { type: 'button', className: 'choose', textContent: g.options[0] ? `${g.options[0].label} · Choose…` : 'Choose…' });
    button.dataset.option = g.id;
    button.addEventListener('click', () => void pick(t, g));
    return button;
  }

  /** Opens a `choose` option's chooser and takes what is chosen. */
  async function pick(t: Tool, g: Group) {
    const chosen = await hooks.choose(g);
    if (chosen) {
      g.options = [{ value: chosen.value, label: chosen.label }];
      set(t, g, chosen.value);
    }
    hooks.done();
  }

  /** Draws the options bar anew. */
  function renderOptions() {
    if (instead) {
      options.replaceChildren(...instead);
      return;
    }
    if (!tool) {
      options.replaceChildren(
        element('span', { className: 'tool-name', textContent: 'Select' }),
        element('span', { className: 'tool-hint', textContent: 'Click an item to edit it, drag a box for several. The buttons at the left, or their keys, choose what a click puts on the page.' }),
      );
      return;
    }
    const t = tool;
    options.replaceChildren(
      element('span', { className: 'tool-name', textContent: t.label }),
      ...t.groups.map((g) => element('span', { className: 'tool-group' }, [element('span', { className: 'tool-group-label', textContent: g.label }), control(t, g)])),
      element('span', { className: 'tool-hint', textContent: `${HINTS[t.shape]} · Esc ends` }),
    );
  }

  /** `Toolbar.choose`. */
  function choose(id: string | null) {
    const next = id === null || id === SELECT.id ? null : (tools.find((t) => t.id === id) ?? null);
    if (next === tool) return;
    tool = next;
    toolRow.querySelectorAll<HTMLButtonElement>('.tool').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === (tool?.id ?? SELECT.id))));
    renderOptions();
    hooks.changed(tool);
    // A symbol tool without a symbol asks for one at once.
    const empty = tool?.groups.find((g) => g.kind === 'choose' && g.value === '');
    if (tool && empty) void pick(tool, empty);
  }

  // The mode's keys, before the page's own (Escape there deselects).
  window.addEventListener(
    'keydown',
    (e) => {
      if (!hooks.ready() || isField(e.target) || dialogOpen() || e.metaKey || e.ctrlKey || e.altKey || hooks.busy()) return;
      const action = toolKey(e.key, tool, tools);
      if (!action) return;
      e.preventDefault();
      // Escape ends the mode only: the page's own would deselect too.
      if (e.key === 'Escape') e.stopImmediatePropagation();
      if ('choose' in action) choose(action.choose);
      else if (tool) set(tool, action.set, action.value);
    },
    true,
  );

  toolRow.querySelector(`[data-tool="${SELECT.id}"]`)?.setAttribute('aria-pressed', 'true');
  renderOptions();
  return {
    get tool() {
      return tool;
    },
    choose,
    showInstead(controls) {
      instead = controls;
      renderOptions();
    },
    setVisible(shown) {
      toolRow.hidden = !shown;
      options.hidden = !shown;
      if (!shown) choose(null);
    },
  };
}

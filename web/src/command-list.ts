// The `?` dialog: every command of the menus as a button, as they are when
// it opens, then the keys and gestures, which index.html holds.
import { element } from './dom';
import { labelOf, type Action, type Entry, type Menu } from './menu';

/** Opens `dialog` with the commands of `menus` in `list`, unless it is open; a command chosen closes it, runs and then calls `done`. */
export function showCommands(dialog: HTMLDialogElement, list: HTMLElement, menus: Menu[], done: () => void) {
  if (dialog.open) return;
  const run = (action: Action) => {
    dialog.close();
    action.run();
    done();
  };
  list.replaceChildren(...menus.map((menu) => element('section', {}, [element('h3', {}, [menu.label]), ...menu.entries().flatMap((entry) => commandRow(entry, run))])));
  dialog.showModal();
  // Opened on its Close button, the dialog would start scrolled to the end on a small screen.
  dialog.scrollTop = 0;
}

/** A menu's entry in the list: a button, or a row of small ones after its name. */
function commandRow(entry: Entry, run: (action: Action) => void): HTMLElement[] {
  if (entry === 'separator') return [];
  if ('heading' in entry) return [element('span', { className: 'command-heading' }, [entry.heading])];
  if ('row' in entry) {
    const buttons = entry.actions.map((action) => commandButton(action, run, true));
    return [element('div', { className: 'command-row' }, [element('span', { className: 'command-row-label' }, [entry.row]), ...buttons])];
  }
  return [commandButton(entry, run)];
}

/** The button of `action`; a `small` one leaves its hint out. */
function commandButton(action: Action, run: (action: Action) => void, small = false): HTMLButtonElement {
  const button = element('button', { type: 'button', className: small ? 'command small' : 'command', title: action.title ?? '', disabled: !(action.enabled?.() ?? true) }, [
    element('span', { className: 'command-label' }, [labelOf(action)]),
    ...(action.hint && !small ? [element('span', { className: 'command-hint' }, [action.hint])] : []),
  ]);
  if (action.id) button.dataset.action = action.id;
  if (action.checked) button.setAttribute('aria-pressed', String(action.checked()));
  button.addEventListener('click', () => run(action));
  return button;
}

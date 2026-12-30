// Which command a key pressed gives: of the app (files, pages, help) and of
// the page (WinScore's edit-mode keys, undo). The insertion modes have keys
// of their own (toolbar.ts), as has a text while it is typed (text-edit.ts).

/** What of a KeyboardEvent tells its command. */
export type Key = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

/** Whether ⌘ or Ctrl is held: either, on any system. */
export function withCommand(key: Pick<Key, 'metaKey' | 'ctrlKey'>): boolean {
  return key.metaKey || key.ctrlKey;
}

/** A command on the app as a whole. */
export type AppCommand = 'help' | 'previous-page' | 'next-page' | 'open' | 'save' | 'save-all' | 'print';

const APP_KEYS: Record<string, AppCommand> = { o: 'open', s: 'save', p: 'print' };

/** The app command of `key`: F1, F2 and F3 (SCORE's NB and NX), ⌘O, ⌘S, ⌥⌘S and ⌘P; null for none. */
export function appCommand(key: Key): AppCommand | null {
  if (key.key === 'F1') return 'help';
  if (!withCommand(key)) {
    if (key.altKey) return null;
    return key.key === 'F2' ? 'previous-page' : key.key === 'F3' ? 'next-page' : null;
  }
  if (key.shiftKey) return null;
  // With ⌥ the key gives another character, so it is told by its place.
  if (key.altKey) return key.code === 'KeyS' ? 'save-all' : null;
  return APP_KEYS[key.key.toLowerCase()] ?? null;
}

/** A command on the page: on its history, its selection or a gesture in progress ('escape'). */
export type PageCommand =
  | { kind: 'undo' | 'redo' | 'select-all' | 'delete' | 'next' | 'previous' | 'escape' }
  /** Moves the selection by P3 spaces and P4 scale steps. */
  | { kind: 'move'; by: [p3: number, p4: number] }
  /** Moves it a staff up (1) or down (−1). */
  | { kind: 'staff'; by: 1 | -1 };

/** WinScore's edit-mode keys: steps in P3 spaces and P4 scale steps. */
const MOVES: Record<string, [p3: number, p4: number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, 1],
  ArrowDown: [0, -1],
  PageUp: [0, 4],
  PageDown: [0, -4],
  Home: [-10, 0],
  End: [10, 0],
};

/** The page command of `key`; null for none. */
export function pageCommand(key: Key): PageCommand | null {
  if (key.key === 'Escape') return { kind: 'escape' };
  if (withCommand(key)) {
    const letter = key.key.toLowerCase();
    if (letter === 'z') return { kind: key.shiftKey ? 'redo' : 'undo' };
    if (letter === 'y') return { kind: 'redo' };
    return letter === 'a' && !key.shiftKey && !key.altKey ? { kind: 'select-all' } : null;
  }
  const by = MOVES[key.key];
  if (by) return { kind: 'move', by };
  switch (key.key) {
    case 'Delete':
    case 'Backspace':
      return { kind: 'delete' };
    case '[':
      return { kind: 'staff', by: 1 };
    case ']':
      return { kind: 'staff', by: -1 };
    case 'Enter':
      // WinScore: Enter ends the edit and moves on to the next item.
      return { kind: key.shiftKey ? 'previous' : 'next' };
    default:
      return null;
  }
}

/** The zoom step of `key`: + (or = without Shift) in, _ out; null for none. */
export function zoomStep(key: Key): 1 | -1 | null {
  if (withCommand(key)) return null;
  return key.key === '+' || key.key === '=' ? 1 : key.key === '_' ? -1 : null;
}

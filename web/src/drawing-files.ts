// The .DRW files behind user symbols (code 11). A score names them and does
// not hold them, so each travels beside it, as SCORE looks for it. The
// renderer keeps those it was given (score-web's drawing.rs); the browser
// remembers them too, so that a score opened again finds its drawings.
import { fromBase64, toBase64 } from './files';
import { addDrawingFile, drawingFile, type Score } from './wasm/score_web.js';

/** Where the browser keeps the file `name`. */
const KEY = 'keaton.drawing:';

/** Gives the renderer every file the browser remembers. */
export function restoreDrawings() {
  try {
    for (const key of Object.keys(localStorage).filter((k) => k.startsWith(KEY))) {
      try {
        addDrawingFile(key.slice(KEY.length), fromBase64(localStorage.getItem(key) ?? ''));
      } catch {
        // Not a drawing any more: nothing can come of it.
        localStorage.removeItem(key);
      }
    }
  } catch {
    // Without storage the files last until the page is left.
  }
}

/** Has the browser remember the files of `names` that the renderer has. */
export function rememberDrawings(names: string[]) {
  for (const name of names) {
    const bytes = drawingFile(name);
    try {
      if (bytes) localStorage.setItem(KEY + name, toBase64(bytes));
    } catch {
      // A full or missing storage: the file itself is what counts.
    }
  }
}

/** Takes the .DRW file `bytes` called `name`; throws when it is none. */
export function takeDrawing(name: string, bytes: Uint8Array) {
  addDrawingFile(name, bytes);
  rememberDrawings([name.toUpperCase()]);
}

/** Whether `name` is that of a .DRW file. */
export const isDrawingFile = (name: string) => /\.drw$/i.test(name);

/** The files that `scores` name and nobody has given. */
export function missingDrawings(scores: Score[]): string[] {
  return [...new Set(scores.flatMap((score) => score.drawingFiles()))].filter((name) => !drawingFile(name));
}

/** What to do about the files `names`, which are missing. */
export function missingLine(names: string[]): string {
  const files = names.length === 1 ? `The drawing ${names[0]} is` : `The drawings ${names.join(', ')} are`;
  return `${files} missing: open ${names.length === 1 ? 'it' : 'them'} too`;
}

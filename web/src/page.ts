// One page of the score as the window holds it: its score and editor, its
// file, and whether it changed since that was written.
import { scoreEditor, type Editor } from './editor';
import type { Score } from './wasm/score_web.js';

/** One page of the score: a .mus file of its own (pages.ts). It owns its score: whoever closes the page frees it. */
export interface Page {
  readonly score: Score;
  readonly editor: Editor;
  fileName: string;
  /** Where its file is on disk, in the desktop app; null for a new page or a sample. */
  path: string | null;
  /** Whether it was edited since it was opened or last saved. */
  readonly modified: boolean;
  /** Counts an edit. */
  edited(): void;
  /** The page as a .mus file now; `saved` says that this was written, which leaves edits made meanwhile unsaved. */
  file(): { bytes: Uint8Array<ArrayBuffer>; saved(): void };
  /** Where the view was when another page was shown: the zoom and the scroll offsets. */
  view: { zoom: number; left: number; top: number } | null;
}

/** A page showing `score`, unchanged so far. */
export function createPage(score: Score, fileName: string, path: string | null = null): Page {
  let edits = 0;
  let saved = 0;
  return {
    score,
    editor: scoreEditor(score),
    fileName,
    path,
    view: null,
    get modified() {
      return edits !== saved;
    },
    edited: () => void (edits += 1),
    file() {
      const now = edits;
      return { bytes: score.save() as Uint8Array<ArrayBuffer>, saved: () => void (saved = Math.max(saved, now)) };
    },
  };
}

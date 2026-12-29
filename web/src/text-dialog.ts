// Text items (code 16): a dialog that creates them, as SCORE's quick entry
// `"text" staff P3 P4` does. A font from WinScore's font menu goes in front
// of the text as its `_NN` code. Typing on the page is text-edit.ts.
import { fontCodes, fontPrefix } from './commands';
import type { Place } from './editor';

export interface NewText {
  text: string;
  /** P2, P3, P4. */
  params: number[];
}

export interface TextDialog {
  /** Asks for a new text at `place`; resolves with it, or null when cancelled. */
  create(place: Place): Promise<NewText | null>;
}

/** A leading font code `_NN`, as SCORE reads it. */
const FONT_CODE = /^_\d\d/;

/** `text` in font `code` (−1 leaves it as typed). */
export function withFont(text: string, code: number): string {
  return code < 0 ? text : fontPrefix(code) + text.replace(FONT_CODE, '');
}

/** Fills a font menu: "as typed" first, then WinScore's fonts by number. */
export function fillFontMenu(select: HTMLSelectElement, label = 'Font as typed') {
  select.replaceChildren(new Option(label, '-1'), ...fontCodes().map((f) => new Option(`${fontPrefix(f.code)} ${f.name}`, String(f.code))));
}

export function createTextDialog(dialog: HTMLDialogElement): TextDialog {
  const field = <T extends HTMLElement>(id: string) => dialog.querySelector<T>(`#${id}`)!;
  const text = field<HTMLInputElement>('text-value');
  const font = field<HTMLSelectElement>('text-font');
  const staff = field<HTMLInputElement>('text-staff');
  const p3 = field<HTMLInputElement>('text-p3');
  const p4 = field<HTMLInputElement>('text-p4');
  const insert = field<HTMLButtonElement>('text-insert');
  fillFontMenu(font);

  text.addEventListener('input', () => (insert.disabled = text.value.trim() === ''));

  return {
    create(place) {
      text.value = '';
      insert.disabled = true;
      staff.value = String(place.staff);
      p3.value = String(place.p3);
      p4.value = String(place.p4);
      dialog.returnValue = '';
      dialog.showModal();
      text.focus();
      return new Promise((resolve) => {
        dialog.addEventListener(
          'close',
          () => {
            const done = dialog.returnValue === 'insert' && text.value.trim() !== '';
            resolve(done ? { text: withFont(text.value, Number(font.value)), params: [staff, p3, p4].map((f) => Number(f.value)) } : null);
          },
          { once: true },
        );
      });
    },
  };
}

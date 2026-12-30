// A group command's question (WinScore's line-by-line dialogue of Move area,
// Copy to staves, Line up …) over the page while it waits for the answer.
// The mouse answers most of them: a box drawn for an area or a system, a
// click on a staff for a destination. Those that ask for numbers (staff
// numbers to copy to, the parameters Alter area changes) take them in the
// bar's field. A question for an area or a system also has a button that
// answers with every staff. Cancel, or Escape, ends the command without a change.

import { dialogOpen, element } from './dom';

/** What the question asks of the app. */
export interface QuestionHooks {
  /** Sends a typed answer, as WinScore's dialogue takes it. */
  answer(line: string): void;
  /** The answer to `question` that takes in the whole page; null when it asks for something else. */
  wholePage(question: string): string | null;
  /** Ends the group command without a change. */
  cancel(): void;
  /** The keyboard goes back to the page. */
  left(): void;
}

/** The bar with a group command's question. */
export interface Question {
  /** Shows the question waiting (null: none), giving its field the keyboard with `focus`. */
  ask(question: string | null, focus: boolean): void;
  /** Whether a question waits. */
  readonly open: boolean;
}

/** The question bar in `host`, hidden until something is asked. */
export function createQuestion(host: HTMLElement, hooks: QuestionHooks): Question {
  const text = element('span', { className: 'question-text' });
  const input = element('input', { className: 'question-answer', type: 'text', placeholder: 'Draw on the page, or type the answer', autocomplete: 'off', spellcheck: false });
  input.setAttribute('aria-label', 'Answer');
  const cancel = element('button', { type: 'button', className: 'question-cancel', textContent: 'Cancel', title: 'End the command without a change (Esc)' });
  const all = element('button', { type: 'button', className: 'question-all', textContent: 'Whole page', title: 'Every staff, from margin to margin' });
  const bar = element('div', { className: 'question', hidden: true }, [text, input, all, cancel]);
  bar.setAttribute('role', 'dialog');
  bar.setAttribute('aria-label', 'Group command');
  host.append(bar);
  /** The question shown. */
  let current: string | null = null;

  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && input.value.trim()) {
      const line = input.value.trim();
      input.value = '';
      hooks.answer(line);
    } else if (e.key === 'Escape') {
      hooks.cancel();
      hooks.left();
    }
  });
  cancel.addEventListener('click', () => {
    hooks.cancel();
    hooks.left();
  });
  all.addEventListener('click', () => {
    const line = current === null ? null : hooks.wholePage(current);
    if (line === null) return;
    input.value = '';
    hooks.answer(line);
    if (current === null) hooks.left();
  });
  // Escape on the page ends it too.
  window.addEventListener('keydown', (e) => {
    if (current === null || e.key !== 'Escape' || dialogOpen() || e.target === input) return;
    e.preventDefault();
    hooks.cancel();
  });

  return {
    ask(question, focus) {
      if (question === current) return;
      const had = current !== null;
      current = question;
      bar.hidden = question === null;
      text.textContent = question ?? '';
      all.hidden = question === null || hooks.wholePage(question) === null;
      if (question === null) {
        input.value = '';
        if (had && document.activeElement === input) hooks.left();
        return;
      }
      if (focus) input.focus();
    },
    get open() {
      return current !== null;
    },
  };
}

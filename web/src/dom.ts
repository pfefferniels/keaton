// What the app's parts ask of the document.

/** A new element with `props` set on it, holding `children`. */
export function element<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string | number | boolean> = {}, children: (Node | string)[] = []): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

/** Whether `target` is a field, which keeps the keys pressed in it from the page. */
export function isField(target: EventTarget | null): boolean {
  return target instanceof HTMLSelectElement || isTextField(target);
}

/** Whether `target` is typed in: an input, a text area or an editable element, with an undo of its own. */
export function isTextField(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable);
}

/** Whether a dialog is open over the page, which keeps the keys to itself. */
export function dialogOpen(): boolean {
  return document.querySelector('dialog[open]') !== null;
}

/** Device pixels to a CSS pixel. */
export function pixelRatio(): number {
  return window.devicePixelRatio || 1;
}

// Pointer and keyboard gestures on the page, turned into editor calls:
// click and shift-click select, dragging a selected item moves it (Shift
// keeps one axis, Escape cancels), dragging over empty paper draws a box
// (WinScore's mouse-drawn area), Ctrl/⌘-drag or the middle button pans, a
// double click opens an item, ⌘A (Ctrl+A) selects every item, and
// WinScore's edit-mode keys move or delete the selection. A handle of the
// selected item (its ends, size, rotation, curve …) is dragged instead of
// the item when the press is on it; moves and handle drags snap onto guides
// unless ⌘/Ctrl is held.
//
// In an insertion mode (toolbar.ts) a press puts a new item on the page
// instead: where the button comes up, or for a span from where it went down
// to there, with a preview following the pointer; Escape cancels it. A tap
// does the same on a touch screen, where a drag still pans. Slurs and texts
// snap as they are placed, unless ⌘/Ctrl is held: with it a click puts one
// where the pointer is.
//
// While a symbol is drawn (drawing.ts) the pointer, or one finger, is its
// pen; panning and zooming stay as they are.
//
// Touch: a tap selects, a finger dragged pans (and glides on), except from
// an item already selected, which it moves, or from one of its handles; two
// fingers pinch to zoom; a long press adds or removes an item, and dragging
// on from it draws a box; a double tap opens an item. While a group command
// waits for its area, one finger draws the box and a tap answers it.
import { dialogOpen, isField } from './dom';
import type { DrawPointer } from './drawing';
import type { Change, Editor } from './editor';
import { distance, glideSpeed, picked, toggled, type Client, type Sample } from './gestures';
import { pageCommand, withCommand } from './keys';
import type { Point } from './view';

/** What the gestures ask of the app. Positions are client pixels unless called page points. */
export interface Hooks {
  /** The editor of the page shown; null while no score is open. */
  editor(): Editor | null;
  /** The item under a client position, if any; `coarse` for a finger, which picks from further away. */
  itemAt(clientX: number, clientY: number, coarse?: boolean): number | null;
  /** The page point under a client position. */
  pageAt(clientX: number, clientY: number): Point;
  /** The zoom in percent. */
  zoom(): number;
  /** Zooms so that page point `at` lies under the client position (a pinch). */
  zoomAt(zoom: number, at: Point, clientX: number, clientY: number): void;
  /** After a selection change. */
  selected(): void;
  /** ⌘A: selects every item of the score. */
  selectAll(): void;
  /** After an edit; `live` while a drag is still in progress. */
  edited(change: Change | null, live: boolean): void;
  /** An edit could not be made. */
  failed(err: unknown): void;
  /** Runs a SCORE command line on the selection. */
  command(line: string): void;
  /** A box drawn over the page, corners in page coordinates. */
  box(from: Point, to: Point): void;
  /** A click on empty paper, for placing new items. */
  clickedPaper(at: Point): void;
  /** A click or tap that became neither a drag nor a box, on an item or not: where a paste goes. */
  clicked(at: Point): void;
  /** A double click; `item` is what lies under it. */
  open(item: number | null, clientX: number, clientY: number): void;
  /** The handle of the selected item under a client position, if any; `coarse` for a finger. */
  handleAt(clientX: number, clientY: number, coarse?: boolean): number | null;
  /** Takes hold of a handle at a client position; false if it cannot be dragged. */
  handleBegin(handle: number, clientX: number, clientY: number): boolean;
  /** Drags the handle held; `constrain` is Shift, `free` (⌘/Ctrl) leaves the guides out. */
  handleTo(clientX: number, clientY: number, constrain: boolean, free: boolean): void;
  /** Lets go of it: as one undo step, or (`commit` false) with the item as it was. */
  handleEnd(commit: boolean): void;
  /** A move of the selection takes hold at a page point. */
  moveBegin(at: Point): void;
  /** Where the selection goes for the cursor at `at`: onto a guide nearby unless `free`. */
  moveTo(at: Point, free: boolean): Point;
  /** The move is over, one way or the other. */
  moveEnd(): void;
  /** The mouse or pen moved over the page with no gesture in progress. */
  hover(clientX: number, clientY: number): void;
  /** The drawing on the page, which takes what the pointer does; null when nothing is being drawn. */
  drawing(): DrawPointer | null;
  /** Whether an insertion mode is on: a press puts a new item on the page. */
  inserting(): boolean;
  /** Where the pointer is in an insertion mode (client), and where the press began while it is down; `at` null takes the preview away. `free` (⌘/Ctrl) leaves the guides out. */
  insertPreview(at: Client | null, from: Client | null, free?: boolean): void;
  /** Puts a new item: pressed at `from`, released at `to` (client positions); `dragged` when it moved between, `free` as above. */
  insert(from: Client, to: Client, dragged: boolean, free: boolean): void;
}

/** The mouse moves this far before a press becomes a drag or a box. */
const DRAG_THRESHOLD_PX = 4;
/** A finger moves this far before a touch becomes a pan, drag or box. */
const TOUCH_SLOP_PX = 8;
/** A finger that rests this long is a long press; two taps within this time, at one place, are a double tap. */
const LONG_PRESS_MS = 450;
const DOUBLE_TAP_MS = 350;
const DOUBLE_TAP_PX = 3 * TOUCH_SLOP_PX;
/** A pan glides on after the finger lifts, slowing with this time constant (as a native scroll does). */
const GLIDE_MS = 325;

/** A glide slower than this, in pixels a millisecond, has ended. */
const GLIDE_END = 0.02;
/** How many of a pan's last positions are kept for the speed it glides on with. */
const PAN_SAMPLES = 8;

/** What the pointer or the fingers are doing; `x` and `y` where it began. */
type Gesture =
  /** The mouse button went down on an item, which stayed or became selected (`onItem`). */
  | { kind: 'press'; x: number; y: number; onItem: boolean }
  /** A press in an insertion mode, from where it went down. */
  | { kind: 'insert'; x: number; y: number }
  /** A press on a drawing. */
  | { kind: 'draw'; x: number; y: number }
  /** The selection moves. */
  | { kind: 'drag' }
  /** One of its handles moves. */
  | { kind: 'handle' }
  /** A box over the page, `drawn` once it is more than a click. */
  | { kind: 'box'; x: number; y: number; drawn: boolean }
  /** The page moves, from where it was scrolled to; `samples` of a finger. `insert`: a ⌘-press in an insertion mode, which puts an item if it does not move. */
  | { kind: 'pan'; x: number; y: number; left: number; top: number; samples?: Sample[]; insert?: boolean }
  /** A finger down that has not moved yet; `held` after a long press. */
  | { kind: 'touch'; x: number; y: number; hit: number | null; handle: number | null; onSelected: boolean; held: boolean; timer: number }
  /** Two fingers, from their distance and the zoom then; `at` the page point between them. */
  | { kind: 'pinch'; distance: number; zoom: number; at: Point };

/** Fingers on the page. */
type Touch = Extract<Gesture, { kind: 'touch' }>;
/** A box being drawn. */
type BoxGesture = Extract<Gesture, { kind: 'box' }>;

/** A slider or a colour picker: a field with no typing of its own to undo. */
function isPicker(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement && (target.type === 'range' || target.type === 'color');
}

/** The client position of `e`. */
function clientOf(e: PointerEvent): Client {
  return { x: e.clientX, y: e.clientY };
}

/** Shows the box being drawn between client positions with `band`; `to` null hides it. */
function showBand(band: HTMLElement, from: Client, to: Client | null) {
  band.hidden = to === null;
  if (!to) return;
  const origin = (band.offsetParent ?? document.body).getBoundingClientRect();
  Object.assign(band.style, {
    left: `${Math.min(from.x, to.x) - origin.left}px`,
    top: `${Math.min(from.y, to.y) - origin.top}px`,
    width: `${Math.abs(to.x - from.x)}px`,
    height: `${Math.abs(to.y - from.y)}px`,
  });
}

/** Takes the gestures and keys of the page in `viewport`, a box drawn shown with `band`, for as long as the page lives. `busy` is whether a gesture is in progress. */
export function bindInteraction(viewport: HTMLElement, band: HTMLElement, hooks: Hooks): { busy(): boolean } {
  let gesture: Gesture | null = null;
  /** Where the selection or the handle held goes at the next frame. */
  let pending: { at: Point; constrain: boolean; free: boolean } | null = null;
  let pendingHandle: { x: number; y: number; constrain: boolean; free: boolean } | null = null;
  /** Fingers on the page, by pointer id. */
  const touches = new Map<number, Client>();
  /** The finger a one-finger touch gesture follows. */
  let finger = -1;
  /** The kind of pointer that was pressed last (PointerEvent.pointerType). */
  let lastPointer = '';
  let lastTap: Sample | null = null;
  /** The animation frames asked for, 0 for none. */
  let glide = 0;
  let pinchFrame = 0;

  /** Runs an edit and shows its outcome. */
  const run = (action: (editor: Editor) => Change | null) => {
    const editor = hooks.editor();
    if (!editor) return;
    try {
      hooks.edited(action(editor), false);
    } catch (err) {
      hooks.failed(err);
    }
  };

  /** Moves the selection to where the last pointer event put it. */
  const flushDrag = () => {
    const editor = hooks.editor();
    if (!pending || !editor) return;
    editor.dragTo(hooks.moveTo(pending.at, pending.free), pending.constrain);
    pending = null;
    hooks.edited(null, true);
  };

  /** Ends a move, if one is in progress. */
  const endDrag = (commit: boolean) => {
    if (gesture?.kind !== 'drag') return;
    flushDrag();
    gesture = null;
    hooks.moveEnd();
    run((editor) => editor.dragEnd(commit));
  };

  /** Moves the dragged selection to a client position at the next frame. */
  const dragTo = (clientX: number, clientY: number, constrain: boolean, free: boolean) => {
    const scheduled = pending !== null;
    pending = { at: hooks.pageAt(clientX, clientY), constrain, free };
    if (!scheduled) requestAnimationFrame(flushDrag);
  };

  /** Takes hold of the selection where a press began: a move with guides. */
  const beginDrag = (x: number, y: number) => {
    const at = hooks.pageAt(x, y);
    hooks.editor()?.dragBegin(at);
    hooks.moveBegin(at);
    gesture = { kind: 'drag' };
  };

  /** Drags the handle to where the last pointer event put it. */
  const flushHandle = () => {
    if (!pendingHandle) return;
    const { x, y, constrain, free } = pendingHandle;
    pendingHandle = null;
    hooks.handleTo(x, y, constrain, free);
  };

  /** Drags the handle held to a client position at the next frame. */
  const handleTo = (x: number, y: number, constrain: boolean, free: boolean) => {
    const scheduled = pendingHandle !== null;
    pendingHandle = { x, y, constrain, free };
    if (!scheduled) requestAnimationFrame(flushHandle);
  };

  /** Ends a handle's drag, if one is in progress. */
  const endHandle = (commit: boolean) => {
    if (gesture?.kind !== 'handle') return;
    if (commit) flushHandle();
    pendingHandle = null;
    gesture = null;
    hooks.handleEnd(commit);
  };

  /** Selects `items` and tells the app; they are returned. */
  const select = (editor: Editor, items: number[]) => {
    editor.select(items);
    hooks.selected();
    return items;
  };

  const pick = (editor: Editor, hit: number) => select(editor, picked(editor.selection(), hit));
  const toggle = (editor: Editor, hit: number) => select(editor, toggled(editor.selection(), hit));

  /** Selects nothing, if anything is selected. */
  const deselect = (editor: Editor) => {
    if (editor.selection().length > 0) select(editor, []);
  };

  /** Moves the page with a pan. */
  const panTo = (pan: Extract<Gesture, { kind: 'pan' }>, at: Client) => {
    viewport.scrollLeft = pan.left - (at.x - pan.x);
    viewport.scrollTop = pan.top - (at.y - pan.y);
  };

  /** Draws a box on to `at`, once that is `slop` away from where it began. */
  const boxTo = (box: BoxGesture, at: Client, slop: number) => {
    box.drawn ||= distance(box, at) >= slop;
    if (box.drawn) showBand(band, box, at);
  };

  /** A box drawn with the mouse or a finger is finished; a click answers a waiting group command too (WinScore reads it as a thin box). */
  const endBox = (box: BoxGesture, clientX: number, clientY: number) => {
    showBand(band, box, null);
    const editor = hooks.editor();
    if (box.drawn || editor?.prompt() != null) hooks.box(hooks.pageAt(box.x, box.y), hooks.pageAt(clientX, clientY));
  };

  viewport.addEventListener('pointerdown', (e) => {
    lastPointer = e.pointerType;
    if (e.pointerType === 'touch') {
      touchDown(e);
      return;
    }
    const editor = hooks.editor();
    const panning = e.button === 1 || (e.button === 0 && withCommand(e));
    if (panning) {
      e.preventDefault();
      const insert = e.button === 0 && hooks.inserting() && !hooks.drawing() && editor?.prompt() === null;
      gesture = { kind: 'pan', ...clientOf(e), left: viewport.scrollLeft, top: viewport.scrollTop, insert };
      viewport.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0 || !editor) return;
    const drawing = hooks.drawing();
    if (drawing) {
      gesture = { kind: 'draw', ...clientOf(e) };
      drawing.down(hooks.pageAt(e.clientX, e.clientY), e.shiftKey, false);
      viewport.setPointerCapture(e.pointerId);
      return;
    }
    if (hooks.inserting() && editor.prompt() === null) {
      gesture = { kind: 'insert', ...clientOf(e) };
      hooks.insertPreview(clientOf(e), clientOf(e));
      viewport.setPointerCapture(e.pointerId);
      return;
    }
    // A handle takes the press even with Shift, which then constrains its drag.
    const handle = editor.prompt() === null ? hooks.handleAt(e.clientX, e.clientY) : null;
    if (handle !== null && hooks.handleBegin(handle, e.clientX, e.clientY)) {
      gesture = { kind: 'handle' };
      viewport.setPointerCapture(e.pointerId);
      return;
    }
    const hit = editor.prompt() === null ? hooks.itemAt(e.clientX, e.clientY) : null;
    if (hit === null) {
      if (!e.shiftKey && editor.prompt() === null) deselect(editor);
      hooks.clickedPaper(hooks.pageAt(e.clientX, e.clientY));
      gesture = { kind: 'box', ...clientOf(e), drawn: false };
    } else {
      const next = e.shiftKey ? toggle(editor, hit) : pick(editor, hit);
      gesture = { kind: 'press', ...clientOf(e), onItem: next.includes(hit) };
    }
    viewport.setPointerCapture(e.pointerId);
  });

  viewport.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') {
      touchMove(e);
      return;
    }
    const drawing = hooks.drawing();
    if (!gesture) {
      if (drawing) drawing.hover(hooks.pageAt(e.clientX, e.clientY), e.shiftKey);
      else if (hooks.inserting()) hooks.insertPreview(clientOf(e), null, withCommand(e));
      else hooks.hover(e.clientX, e.clientY);
      return;
    }
    if (gesture.kind === 'draw') {
      drawing?.move(hooks.pageAt(e.clientX, e.clientY), e.shiftKey);
      return;
    }
    if (gesture.kind === 'insert') {
      hooks.insertPreview(clientOf(e), { x: gesture.x, y: gesture.y }, withCommand(e));
      return;
    }
    if (gesture.kind === 'handle') {
      handleTo(e.clientX, e.clientY, e.shiftKey, withCommand(e));
      return;
    }
    if (gesture.kind === 'pan') {
      panTo(gesture, clientOf(e));
      return;
    }
    if (gesture.kind === 'box') {
      boxTo(gesture, clientOf(e), DRAG_THRESHOLD_PX);
      return;
    }
    if (gesture.kind === 'press') {
      if (!gesture.onItem || distance(gesture, clientOf(e)) < DRAG_THRESHOLD_PX) return;
      beginDrag(gesture.x, gesture.y);
    }
    if (gesture.kind === 'drag') dragTo(e.clientX, e.clientY, e.shiftKey, withCommand(e));
  });

  /** The button or the finger came up: the gesture takes its effect. */
  const release = (e: PointerEvent) => {
    if (e.pointerType === 'touch') {
      touchUp(e);
      return;
    }
    if (gesture?.kind === 'draw') {
      gesture = null;
      hooks.drawing()?.up(hooks.pageAt(e.clientX, e.clientY), e.shiftKey);
      return;
    }
    if (gesture?.kind === 'insert' || (gesture?.kind === 'pan' && gesture.insert)) {
      const from = { x: gesture.x, y: gesture.y };
      const dragged = distance(from, clientOf(e)) >= DRAG_THRESHOLD_PX;
      const panned = gesture.kind === 'pan';
      gesture = null;
      if (!panned || !dragged) hooks.insert(from, clientOf(e), dragged, panned || withCommand(e));
      hooks.insertPreview(clientOf(e), null, withCommand(e));
      return;
    }
    if (gesture?.kind === 'drag') endDrag(true);
    if (gesture?.kind === 'press' || (gesture?.kind === 'box' && !gesture.drawn)) hooks.clicked(hooks.pageAt(e.clientX, e.clientY));
    if (gesture?.kind === 'handle') endHandle(true);
    if (gesture?.kind === 'box') endBox(gesture, e.clientX, e.clientY);
    gesture = null;
  };
  viewport.addEventListener('pointerup', release);
  viewport.addEventListener('pointercancel', (e) => {
    // The browser took the touch over: every finger is gone as far as the page is concerned.
    if (e.pointerType === 'touch') touches.clear();
    if (gesture?.kind === 'touch') clearTimeout(gesture.timer);
    if (gesture?.kind === 'box') showBand(band, gesture, null);
    if (gesture?.kind === 'insert') hooks.insertPreview(null, null);
    if (gesture?.kind === 'draw') hooks.drawing()?.cancel();
    endDrag(false);
    endHandle(false);
    gesture = null;
  });
  viewport.addEventListener('dblclick', (e) => {
    // A double tap is told apart from two taps by the touch code itself.
    if (lastPointer === 'touch') return;
    const drawing = hooks.drawing();
    if (drawing) drawing.double(hooks.pageAt(e.clientX, e.clientY));
    else if (!hooks.inserting()) hooks.open(hooks.itemAt(e.clientX, e.clientY), e.clientX, e.clientY);
  });
  // A long press is a gesture of its own, not the browser's context menu or text selection.
  viewport.addEventListener('contextmenu', (e) => {
    if (lastPointer === 'touch') e.preventDefault();
  });
  // The page scrolls itself; without this a quick drag still ends in a fling of the browser's,
  // which swallows the click of the next tap anywhere (a tap that stops a fling is not a click).
  viewport.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });

  /** Ends a glide where it is. */
  const stopGlide = () => {
    cancelAnimationFrame(glide);
    glide = 0;
  };

  /** Lets a touch pan run on after the finger lifts, slowing down. */
  const startGlide = (samples: Sample[], now: number) => {
    const speed = glideSpeed(samples, now);
    if (!speed) return;
    let { x: vx, y: vy } = speed;
    let time = performance.now();
    const step = (frame: number) => {
      const dt = Math.min(50, frame - time);
      time = frame;
      viewport.scrollLeft -= vx * dt;
      viewport.scrollTop -= vy * dt;
      const decay = Math.exp(-dt / GLIDE_MS);
      vx *= decay;
      vy *= decay;
      glide = Math.hypot(vx, vy) > GLIDE_END ? requestAnimationFrame(step) : 0;
    };
    glide = requestAnimationFrame(step);
  };

  /** A pan by the finger `id`, from `at`. */
  const panFrom = (id: number, at: Client, t: number): Gesture => {
    finger = id;
    return { kind: 'pan', x: at.x, y: at.y, left: viewport.scrollLeft, top: viewport.scrollTop, samples: [{ ...at, t }] };
  };

  /** The first two fingers: their distance and the point between them. */
  const twoFingers = () => {
    const [a, b] = Array.from(touches.values());
    return { distance: Math.max(1, distance(a!, b!)), x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 };
  };

  /** Two fingers on the page: the page point between them stays between them as they move apart or together. */
  const startPinch = () => {
    const start = twoFingers();
    gesture = { kind: 'pinch', distance: start.distance, zoom: hooks.zoom(), at: hooks.pageAt(start.x, start.y) };
  };

  /** Zooms to where the two fingers are now. */
  const pinchTo = () => {
    pinchFrame = 0;
    if (gesture?.kind !== 'pinch' || touches.size < 2) return;
    const now = twoFingers();
    hooks.zoomAt((gesture.zoom * now.distance) / gesture.distance, gesture.at, now.x, now.y);
  };

  /** Ends what one finger started, without its effect, when a second finger turns it into a pinch. */
  const abandon = () => {
    if (gesture?.kind === 'touch') clearTimeout(gesture.timer);
    if (gesture?.kind === 'draw') hooks.drawing()?.cancel();
    if (gesture?.kind === 'box') showBand(band, gesture, null);
  };

  /** A finger came down: the first begins a touch (or a box, for a group command), the second a pinch. */
  const touchDown = (e: PointerEvent) => {
    // A pen or mouse gesture in progress keeps the page to itself.
    if (gesture && touches.size === 0) return;
    stopGlide();
    touches.set(e.pointerId, clientOf(e));
    viewport.setPointerCapture(e.pointerId);
    if (touches.size === 2 && gesture?.kind !== 'drag' && gesture?.kind !== 'handle') {
      abandon();
      startPinch();
      return;
    }
    if (touches.size > 1) return;
    finger = e.pointerId;
    const editor = hooks.editor();
    const drawing = hooks.drawing();
    if (drawing) {
      gesture = { kind: 'draw', ...clientOf(e) };
      drawing.down(hooks.pageAt(e.clientX, e.clientY), false, true);
      return;
    }
    if (editor?.prompt() != null) {
      gesture = { kind: 'box', ...clientOf(e), drawn: false };
      return;
    }
    const hit = editor ? hooks.itemAt(e.clientX, e.clientY, true) : null;
    const handle = editor ? hooks.handleAt(e.clientX, e.clientY, true) : null;
    const onSelected = hit !== null && editor!.selection().includes(hit);
    const touch: Touch = { kind: 'touch', ...clientOf(e), hit, handle, onSelected, held: false, timer: 0 };
    touch.timer = window.setTimeout(() => {
      if (gesture !== touch || !editor) return;
      touch.held = true;
      navigator.vibrate?.(10);
      if (hit !== null && !hooks.inserting()) toggle(editor, hit);
    }, LONG_PRESS_MS);
    gesture = touch;
  };

  /** A finger moved: a touch becomes the gesture it moved into. */
  const touchMove = (e: PointerEvent) => {
    if (!touches.has(e.pointerId) || !gesture) return;
    const at = clientOf(e);
    touches.set(e.pointerId, at);
    if (gesture.kind === 'pinch') {
      if (pinchFrame === 0) pinchFrame = requestAnimationFrame(pinchTo);
      return;
    }
    if (e.pointerId !== finger) return;
    if (gesture.kind === 'touch') {
      if (distance(gesture, at) < TOUCH_SLOP_PX) return;
      clearTimeout(gesture.timer);
      if (gesture.held) gesture = { kind: 'box', x: gesture.x, y: gesture.y, drawn: true };
      else if (gesture.handle !== null && hooks.handleBegin(gesture.handle, gesture.x, gesture.y)) gesture = { kind: 'handle' };
      else if (gesture.onSelected) beginDrag(gesture.x, gesture.y);
      else gesture = panFrom(e.pointerId, { x: gesture.x, y: gesture.y }, e.timeStamp);
    }
    if (gesture.kind === 'draw') hooks.drawing()?.move(hooks.pageAt(e.clientX, e.clientY), false);
    else if (gesture.kind === 'handle') handleTo(e.clientX, e.clientY, false, false);
    else if (gesture.kind === 'pan') {
      panTo(gesture, at);
      gesture.samples = [...(gesture.samples ?? []), { ...at, t: e.timeStamp }].slice(-PAN_SAMPLES);
    } else if (gesture.kind === 'box') boxTo(gesture, at, TOUCH_SLOP_PX);
    else if (gesture.kind === 'drag') dragTo(e.clientX, e.clientY, false, false);
  };

  /** Whether the tap of `e` follows on another at its place soon enough to be a double one; a third would begin anew. */
  const doubled = (e: PointerEvent): boolean => {
    const previous = lastTap;
    const double = previous !== null && e.timeStamp - previous.t < DOUBLE_TAP_MS && distance(previous, clientOf(e)) < DOUBLE_TAP_PX;
    lastTap = double ? null : { ...clientOf(e), t: e.timeStamp };
    return double;
  };

  /** A finger that came down and up in place: selects, puts a new item there, or opens what a second tap follows on. */
  const tap = (touch: Touch, e: PointerEvent) => {
    const editor = hooks.editor();
    if (!editor) return;
    // In an insertion mode a tap puts the new item there.
    if (hooks.inserting() && editor.prompt() === null) {
      hooks.insert(clientOf(e), clientOf(e), false, false);
      return;
    }
    // A tap on a handle keeps the selection it belongs to.
    if (touch.handle !== null) return;
    const double = doubled(e);
    hooks.clicked(hooks.pageAt(e.clientX, e.clientY));
    if (touch.hit === null) {
      deselect(editor);
      hooks.clickedPaper(hooks.pageAt(e.clientX, e.clientY));
    } else pick(editor, touch.hit);
    if (double) hooks.open(touch.hit, e.clientX, e.clientY);
  };

  /** A finger lifted: its gesture takes its effect; the one left of a pinch pans on. */
  const touchUp = (e: PointerEvent) => {
    if (!touches.delete(e.pointerId) || !gesture) return;
    if (gesture.kind === 'pinch') {
      if (touches.size >= 2) {
        startPinch();
        return;
      }
      const [rest] = Array.from(touches.entries());
      gesture = rest ? panFrom(rest[0], rest[1], e.timeStamp) : null;
      return;
    }
    if (e.pointerId !== finger) return;
    if (gesture.kind === 'draw') {
      const tapped = distance(gesture, clientOf(e)) < TOUCH_SLOP_PX;
      const at = hooks.pageAt(e.clientX, e.clientY);
      hooks.drawing()?.up(at, false);
      if (tapped && doubled(e)) hooks.drawing()?.double(at);
    } else if (gesture.kind === 'touch') {
      clearTimeout(gesture.timer);
      if (!gesture.held) tap(gesture, e);
    } else if (gesture.kind === 'pan' && gesture.samples) startGlide(gesture.samples, e.timeStamp);
    else if (gesture.kind === 'box') endBox(gesture, e.clientX, e.clientY);
    else if (gesture.kind === 'drag') endDrag(true);
    else if (gesture.kind === 'handle') endHandle(true);
    gesture = null;
  };

  /** Escape: cancels the gesture in progress, else deselects. */
  const escape = () => {
    switch (gesture?.kind) {
      case 'drag':
        return endDrag(false);
      case 'handle':
        return endHandle(false);
      case 'box':
        showBand(band, gesture, null);
        gesture = null;
        return;
      case 'insert':
        gesture = null;
        hooks.insertPreview(null, null);
        return;
      default: {
        const editor = hooks.editor();
        if (editor) deselect(editor);
      }
    }
  };

  window.addEventListener('keydown', (e) => {
    const command = pageCommand(e);
    if (!command || dialogOpen()) return;
    const history = command.kind === 'undo' || command.kind === 'redo';
    if (isField(e.target) && !(history && isPicker(e.target))) return;
    if (command.kind === 'escape') {
      escape();
      return;
    }
    if (history) {
      e.preventDefault();
      run((editor) => (command.kind === 'undo' ? editor.undo() : editor.redo()));
      return;
    }
    const editor = hooks.editor();
    if (command.kind === 'select-all') {
      if (!editor) return;
      // Not the browser's select-all of the page's text; a drag in progress keeps what it moves.
      e.preventDefault();
      if (!gesture) hooks.selectAll();
      return;
    }
    if (!editor || editor.selection().length === 0) return;
    e.preventDefault();
    switch (command.kind) {
      case 'move':
        return run((ed) => ed.moveSelection(...command.by));
      case 'staff':
        return run((ed) => ed.moveStaff(command.by));
      case 'delete':
        return run((ed) => ed.deleteSelection());
      case 'next':
        return hooks.command('NEX');
      case 'previous':
        return hooks.command('B');
    }
  });

  return { busy: () => gesture !== null };
}

// Drawing on the page: symbols of one's own, made of lines and filled areas
// and kept in .DRW files (score-web's drawing.rs). The bar above the page
// has the tools: a pen that follows the hand, lines from corner to corner,
// boxes, circles, and a pointer that moves shapes and their nodes. Every
// change is drawn at once by score-render as SCORE will print it, the
// nodes over it. What is drawn has an undo of its own, and goes on the page
// as one item when it is done.
import type { DisplayList } from './display';
import { dialogOpen, element, isField, pixelRatio } from './dom';
import { box, ellipse, encode, moved, nodeNear, outline, pathAt, penned, withNode, withNodeAt, type Ink, type Node as PathNode, type Path } from './drawing-shape';
import { pageCommand } from './keys';
import type { Overlay } from './paint';
import { toDevice, type Point, type Transform } from './view';

/** The tools of the bar. */
export type DrawTool = 'select' | 'pen' | 'line' | 'box' | 'circle';

/** What a drawing begins with and where it goes. */
export interface DrawingTarget {
  paths: Path[];
  /** By how many print pixels (1/600 inch) its lines are wider than SCORE's usual ones. */
  pixels: number;
  /** The step of its file's grid, in page units. */
  grid: number;
  /** The drawing of `points` (x, y, pen each) as it will look; null for none. */
  draw(points: number[], pixels: number): DisplayList | null;
  /** The drawing is over: its points, none when all of it was deleted, or null when it is as it was. */
  done(points: number[] | null, pixels: number): void;
}

/** What drawing asks of the app. */
export interface DrawingHooks {
  /** Shows the drawing's bar in place of the options of the mode; null puts those back. */
  showBar(controls: Node[] | null): void;
  /** Something of the drawing looks different now. */
  changed(): void;
  /** Page units to `px` CSS pixels. */
  units(px: number): number;
  /** Shows the pointer as `cursor` over the page. */
  cursor(cursor: string): void;
  /** A button of the bar was used: the keyboard goes back to the page. */
  left(): void;
  /** Ends the drawing (which calls `end`): keeping it, or not. */
  finish(keep: boolean): void;
}

/** What the pointer does to the drawing; points in page coordinates. */
export interface DrawPointer {
  /** `coarse` for a finger. */
  down(at: Point, shift: boolean, coarse: boolean): void;
  move(at: Point, shift: boolean): void;
  up(at: Point, shift: boolean): void;
  /** What the press began is given up. */
  cancel(): void;
  /** The pointer moved with nothing pressed. */
  hover(at: Point, shift: boolean): void;
  double(at: Point): void;
}

/** The drawing on the page. */
export interface Drawing extends DrawPointer {
  readonly active: boolean;
  /** The drawing as it looks now; null for none. */
  readonly drawn: DisplayList | null;
  /** The nodes and lines over it. */
  readonly overlay: Overlay;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  begin(target: DrawingTarget): void;
  /** Ends it: what was drawn goes to the target, or (`keep` false) is given up. */
  end(keep: boolean): void;
  undo(): void;
  redo(): void;
  /** Deletes the shape or node selected. */
  remove(): void;
}

/** What is pressed. */
type Press =
  | { kind: 'pen'; points: Point[] }
  | { kind: 'shape'; from: Point; to: Point }
  /** A corner of a line, which stands where the button comes up. */
  | { kind: 'corner' }
  /** A node, or the whole shape, being moved from what it was. */
  | { kind: 'node'; path: number; node: number; was: Path }
  | { kind: 'path'; path: number; from: Point; was: Path };

/** What undo goes back to. */
interface State {
  paths: Path[];
  pixels: number;
}

/** A node is taken, and a line closed, from this many CSS pixels away (a finger from further). */
const REACH_PX = 8;
const TOUCH_REACH_PX = 20;
/** A shape's line is taken from this far. */
const LINE_PX = 5;
/** The pen's shaking within this many CSS pixels is taken out. */
const PEN_PX = 2;
/** A drag shorter than this many CSS pixels makes no box or circle. */
const LEAST_PX = 4;

const INK = 'rgb(37 99 235)';
const FAINT = 'rgb(37 99 235 / 0.55)';

/** An icon of `body`, in a 24 × 24 box. */
const svg = (body: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;

const TOOLS: { id: DrawTool; label: string; title: string; icon: string; hint: string }[] = [
  { id: 'select', label: 'Select', title: 'Move shapes and their nodes', icon: svg('<path d="M6 3.5v15l4-4 2.6 6 2.4-1-2.6-6H18z" fill="currentColor" stroke="none" />'), hint: 'Drag a shape or a node · double-click a line to add a node' },
  { id: 'pen', label: 'Pen', title: 'Draw freehand; the line is smoothed', icon: svg('<path d="M4 20c1-5 3-8 5-8s0 5 2.5 5S15 8 20 5" />'), hint: 'Draw; come back to the start to close the line' },
  { id: 'line', label: 'Lines', title: 'Straight lines from corner to corner', icon: svg('<path d="M4 19 10 6l5 10 5-11" /><circle cx="10" cy="6" r="1.6" fill="currentColor" /><circle cx="15" cy="16" r="1.6" fill="currentColor" />'), hint: 'Click each corner · double-click ends, a click on the first corner closes' },
  { id: 'box', label: 'Box', title: 'A rectangle; Shift: a square', icon: svg('<rect x="4.5" y="6" width="15" height="12" />'), hint: 'Drag from corner to corner · Shift: square' },
  { id: 'circle', label: 'Circle', title: 'An ellipse; Shift: a circle', icon: svg('<ellipse cx="12" cy="12" rx="8" ry="7" />'), hint: 'Drag from corner to corner · Shift: circle' },
];

const INKS: { id: Ink; label: string; title: string; icon: string }[] = [
  { id: 'line', label: 'Outline', title: 'A line', icon: svg('<circle cx="12" cy="12" r="7" />') },
  { id: 'fill', label: 'Filled', title: 'A black area', icon: svg('<circle cx="12" cy="12" r="7" fill="currentColor" />') },
  { id: 'hole', label: 'Cut out', title: 'A hole in the filled area around it', icon: svg('<path d="M4 4h16v16H4zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z" fill="currentColor" fill-rule="evenodd" stroke="none" />') },
];

/** Line widths, as print pixels added to SCORE's usual pen of four. */
const WEIGHTS: [pixels: number, label: string][] = [
  [0, 'Thin line'],
  [4, 'Medium line'],
  [8, 'Bold line'],
  [16, 'Heavy line'],
  [32, 'Very heavy line'],
];

/** `at`, or (with Shift) the point as far from `from` in the nearest direction of every 45°. */
function straightened(from: Point | undefined, at: Point, shift: boolean): Point {
  if (!from || !shift) return at;
  const [dx, dy] = [at.x - from.x, at.y - from.y];
  const angle = (Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * Math.PI) / 4;
  const run = dx * Math.cos(angle) + dy * Math.sin(angle);
  return { x: from.x + run * Math.cos(angle), y: from.y + run * Math.sin(angle) };
}

/** The corner of a box from `from`, at `at` or (with Shift) where it makes a square. */
function squared(from: Point, at: Point, shift: boolean): Point {
  if (!shift) return at;
  const side = Math.max(Math.abs(at.x - from.x), Math.abs(at.y - from.y));
  return { x: from.x + Math.sign(at.x - from.x || 1) * side, y: from.y + Math.sign(at.y - from.y || 1) * side };
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** The drawing, not begun. */
export function createDrawing(hooks: DrawingHooks): Drawing {
  let target: DrawingTarget | null = null;
  let state: State = { paths: [], pixels: 0 };
  /** What it began with. */
  let first: State = state;
  let past: State[] = [];
  let future: State[] = [];
  let tool: DrawTool = 'pen';
  /** The ink of the next shape, or of the one selected. */
  let ink: Ink = 'line';
  let selected: { path: number; node: number | null } | null = null;
  let press: Press | null = null;
  /** The corners of a line not ended yet, and the pointer, to which its last piece goes. */
  let open: PathNode[] | null = null;
  let rubber: Point | null = null;
  let coarse = false;
  let drawn: DisplayList | null = null;
  let frame = 0;

  const reach = () => hooks.units(coarse ? TOUCH_REACH_PX : REACH_PX);

  /** The shape under the pointer that is not finished. */
  const unfinished = (): Path | null => {
    if (press?.kind === 'pen') return { ink, closed: false, nodes: press.points.map((p) => ({ ...p, corner: true })) };
    if (press?.kind === 'shape') return (tool === 'box' ? box : ellipse)(press.from, press.to, ink);
    if (!open) return null;
    return { ink, closed: false, nodes: rubber ? [...open, { ...rubber, corner: true }] : open };
  };

  /** Draws it anew at the next frame. */
  const changed = () => {
    if (frame === 0) frame = requestAnimationFrame(refresh);
  };
  const refresh = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    if (!target) return;
    const more = unfinished();
    const points = encode(more ? [...state.paths, more] : state.paths, target.grid);
    drawn = points.length > 0 ? target.draw(points, state.pixels) : null;
    hooks.changed();
  };

  /** Goes to `next`, from where undo comes back. */
  const step = (next: Partial<State>, before = state) => {
    past.push(before);
    future = [];
    state = { ...state, ...next };
  };

  /** A new shape. Only the pointer selects, so that an ink chosen after it is the next one's. */
  const add = (path: Path) => step({ paths: [...state.paths, path] });
  /** The shapes with `path` in place of number `i`. */
  const withPath = (i: number, path: Path) => state.paths.map((p, k) => (k === i ? path : p));

  /** Ends the line begun: its corners are a shape, if there are two. */
  const endLine = (closed: boolean) => {
    if (open && open.length > 1) add({ ink, closed: closed || ink !== 'line', nodes: open });
    open = null;
    rubber = null;
  };

  /** Leaves what is under way, a line with what it has. */
  const settle = () => {
    pointer.cancel();
    endLine(false);
  };

  const choose = (next: DrawTool) => {
    settle();
    tool = next;
    if (next !== 'select') selected = null;
    hooks.cursor(next === 'select' ? 'default' : 'crosshair');
    render();
    changed();
  };

  const setInk = (next: Ink) => {
    ink = next;
    const path = selected && state.paths[selected.path];
    if (path && path.ink !== next && !open) step({ paths: withPath(selected!.path, { ...path, ink: next, closed: path.closed || (next !== 'line' && path.nodes.length > 2), points: path.closed ? path.points : undefined }) });
    render();
    changed();
  };

  const setCorner = (corner: boolean) => {
    const path = selected && state.paths[selected.path];
    if (!path || selected?.node == null) return;
    const { node } = selected;
    step({ paths: withPath(selected.path, { ...path, points: undefined, nodes: path.nodes.map((n, i) => (i === node ? { ...n, corner } : n)) }) });
    render();
    changed();
  };

  /** Deletes the node selected, or the shape; of a line under way its last corner. */
  const remove = () => {
    if (open) {
      open = open.length > 1 ? open.slice(0, -1) : null;
    } else if (selected) {
      const { path: at, node } = selected;
      const path = state.paths[at];
      const least = path?.closed ? 3 : 2;
      if (path && node !== null && path.nodes.length > least) {
        step({ paths: withPath(at, { ...path, points: undefined, nodes: path.nodes.filter((_, i) => i !== node) }) });
        selected = { path: at, node: null };
      } else {
        step({ paths: state.paths.filter((_, i) => i !== at) });
        selected = null;
      }
    }
    render();
    changed();
  };

  /** Goes one step back in `from`, which `to` keeps for the way forth. */
  const travel = (from: State[], to: State[]) => {
    pointer.cancel();
    if (open) {
      // The corners of a line under way are steps too.
      if (from === past) remove();
      return;
    }
    const next = from.pop();
    if (!next) return;
    to.push(state);
    state = next;
    selected = null;
    render();
    changed();
  };

  const pointer: DrawPointer = {
    down(at, shift, finger) {
      coarse = finger;
      if (tool === 'pen') press = { kind: 'pen', points: [at] };
      else if (tool === 'line') {
        press = { kind: 'corner' };
        rubber = straightened(open?.at(-1), at, shift);
      } else if (tool !== 'select') press = { kind: 'shape', from: at, to: at };
      else {
        const shape = selected && state.paths[selected.path];
        const node = shape ? nodeNear(shape, at, reach()) : null;
        if (shape && node !== null) {
          selected = { path: selected!.path, node };
          press = { kind: 'node', path: selected.path, node, was: shape };
        } else {
          const path = pathAt(state.paths, at, hooks.units(coarse ? TOUCH_REACH_PX : LINE_PX));
          selected = path === null ? null : { path, node: null };
          press = path === null ? null : { kind: 'path', path, from: at, was: state.paths[path]! };
          if (path !== null) ink = state.paths[path]!.ink;
        }
        render();
      }
      changed();
    },
    move(at, shift) {
      if (!press) return;
      if (press.kind === 'pen') press.points.push(at);
      else if (press.kind === 'shape') press.to = squared(press.from, at, shift);
      else if (press.kind === 'corner') rubber = straightened(open?.at(-1), at, shift);
      else if (press.kind === 'node') state = { ...state, paths: withPath(press.path, withNodeAt(press.was, press.node, straightened(press.was.nodes[press.node], at, shift))) };
      else {
        const to = straightened(press.from, at, shift);
        state = { ...state, paths: withPath(press.path, moved(press.was, to.x - press.from.x, to.y - press.from.y)) };
      }
      changed();
    },
    up(at, shift) {
      const was = press;
      if (!was) return;
      if (was.kind !== 'node' && was.kind !== 'path') pointer.move(at, shift);
      press = null;
      if (was.kind === 'pen') {
        const path = penned(was.points, ink, hooks.units(PEN_PX), reach());
        if (path) add(path);
      } else if (was.kind === 'shape') {
        const least = hooks.units(LEAST_PX);
        if (Math.abs(was.to.x - was.from.x) >= least && Math.abs(was.to.y - was.from.y) >= least) add((tool === 'box' ? box : ellipse)(was.from, was.to, ink));
      } else if (was.kind === 'corner') {
        const corner = rubber ?? at;
        if (open && open.length > 2 && distance(open[0]!, at) <= reach()) endLine(true);
        // The second click of a double one stays where the first was.
        else if (!open || distance(open.at(-1)!, corner) > hooks.units(LEAST_PX)) open = [...(open ?? []), { ...corner, corner: true }];
      } else if (state.paths[was.path] !== was.was) step({}, { ...state, paths: withPath(was.path, was.was) });
      render();
      changed();
    },
    cancel() {
      if (press?.kind === 'node' || press?.kind === 'path') state = { ...state, paths: withPath(press.path, press.was) };
      if (press?.kind === 'corner') rubber = null;
      if (press) changed();
      press = null;
    },
    hover(at, shift) {
      coarse = false;
      if (tool === 'select') {
        const shape = selected && state.paths[selected.path];
        const over = (shape && nodeNear(shape, at, reach()) !== null) || pathAt(state.paths, at, hooks.units(LINE_PX)) !== null;
        hooks.cursor(over ? 'move' : 'default');
        return;
      }
      if (!open) return;
      rubber = straightened(open.at(-1), at, shift);
      changed();
    },
    double(at) {
      if (open) endLine(false);
      else if (tool === 'select' && selected) {
        const path = state.paths[selected.path];
        const node = path ? nodeNear(path, at, reach()) : null;
        if (path && node !== null) {
          selected = { path: selected.path, node };
          setCorner(!path.nodes[node]!.corner);
          return;
        }
        if (path && pathAt([{ ...path, ink: 'line' }], at, reach()) !== null) {
          const added = withNode(path, at);
          step({ paths: withPath(selected.path, added.path) });
          selected = { path: selected.path, node: added.node };
        }
      }
      render();
      changed();
    },
  };

  /** Buttons side by side, of which `value` is on. */
  const segments = <T extends string>(label: string, options: { id: T; label: string; title: string; icon?: string }[], value: T | null, pick: (id: T) => void, keys = false) => {
    const row = element('span', { className: 'segmented' });
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', label);
    options.forEach((o, i) => {
      const button = element('button', { type: 'button', title: `${o.label}: ${o.title}${keys ? ` (${i + 1})` : ''}` });
      button.dataset.draw = o.id;
      if (o.icon) {
        button.innerHTML = o.icon;
        button.classList.add('has-icon');
        button.setAttribute('aria-label', o.label);
      } else button.textContent = o.label;
      button.setAttribute('aria-pressed', String(o.id === value));
      button.addEventListener('click', () => {
        pick(o.id);
        hooks.left();
      });
      row.append(button);
    });
    return row;
  };

  /** A button of the bar. */
  const button = (label: string, title: string, run: () => void, className = '') => {
    const b = element('button', { type: 'button', textContent: label, title, className });
    b.addEventListener('click', run);
    return b;
  };

  /** Draws the bar. */
  const render = () => {
    const weight = element('select', { title: 'How thick lines and the edges of filled areas are' });
    weight.setAttribute('aria-label', 'Line');
    const known = WEIGHTS.some(([pixels]) => pixels === state.pixels);
    const weights = known ? WEIGHTS : [...WEIGHTS, [state.pixels, `Line + ${state.pixels} px`] as [number, string]];
    weight.append(...weights.map(([pixels, label]) => new Option(label, String(pixels), false, pixels === state.pixels)));
    weight.addEventListener('change', () => {
      step({ pixels: Number(weight.value) });
      changed();
      hooks.left();
    });
    const node = selected?.node == null ? null : (state.paths[selected.path]?.nodes[selected.node] ?? null);
    const nodeKinds = [
      { id: 'corner' as const, label: 'Corner', title: 'The line may turn sharply here' },
      { id: 'round' as const, label: 'Round', title: 'The line runs smoothly through here' },
    ];
    const remover = button('Delete', 'The shape or node selected (Del)', () => {
      remove();
      hooks.left();
    });
    remover.hidden = !selected && !open;
    hooks.showBar([
      element('span', { className: 'tool-name', textContent: 'Draw' }),
      segments('Tools', TOOLS, tool, choose, true),
      segments('Shape', INKS, ink, setInk),
      weight,
      ...(node && !open ? [segments('Node', nodeKinds, node.corner ? 'corner' : 'round', (kind) => setCorner(kind === 'corner'))] : []),
      remover,
      element('span', { className: 'tool-hint', textContent: TOOLS.find((t) => t.id === tool)!.hint }),
      element('span', { className: 'spacer' }),
      element('span', { className: 'draw-end' }, [
        button('Cancel', 'Leave the page as it was', () => hooks.finish(false), 'draw-cancel'),
        button('Done', 'Put the drawing on the page (Enter)', () => hooks.finish(true), 'primary draw-done'),
      ]),
    ]);
  };

  /** What a key does; false for one that is not the drawing's. */
  const onKey = (e: KeyboardEvent): boolean => {
    const command = pageCommand(e);
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
    const picked = plain && /^[1-5]$/.test(e.key) ? TOOLS[Number(e.key) - 1] : undefined;
    if (picked) choose(picked.id);
    else if (!command) return false;
    else if (command.kind === 'undo') travel(past, future);
    else if (command.kind === 'redo') travel(future, past);
    else if (command.kind === 'delete') remove();
    else if (command.kind === 'escape') {
      if (press) pointer.cancel();
      else if (open) endLine(false);
      else if (selected) selected = null;
      else {
        hooks.finish(true);
        return true;
      }
      render();
      changed();
    } else if (e.key === 'Enter') {
      if (!open) {
        hooks.finish(true);
        return true;
      }
      endLine(false);
      render();
      changed();
    } else if (command.kind === 'move' && selected && !open) {
      const path = state.paths[selected.path]!;
      const by = command.by.map((n) => n * hooks.units(1)) as [number, number];
      const node = selected.node === null ? null : path.nodes[selected.node]!;
      step({ paths: withPath(selected.path, node ? withNodeAt(path, selected.node!, { x: node.x + by[0], y: node.y + by[1] }) : moved(path, ...by)) });
      changed();
    }
    // Every other key of the page's would act on its items.
    return true;
  };
  window.addEventListener(
    'keydown',
    (e) => {
      if (!target || isField(e.target) || dialogOpen() || !onKey(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );

  return {
    ...pointer,
    get active() {
      return target !== null;
    },
    get drawn() {
      return drawn;
    },
    overlay: (ctx, t) => {
      const shape = open ? unfinished() : selected ? (state.paths[selected.path] ?? null) : null;
      if (target && shape && press?.kind !== 'pen') paintShape(ctx, t, shape, open ? { nodes: open, chosen: open.length > 2 && rubber && distance(open[0]!, rubber) <= reach() ? 0 : null } : { nodes: shape.nodes, chosen: selected!.node });
    },
    get canUndo() {
      return past.length > 0 || open !== null;
    },
    get canRedo() {
      return future.length > 0;
    },
    begin(next) {
      target = next;
      first = state = { paths: next.paths, pixels: next.pixels };
      past = [];
      future = [];
      selected = next.paths.length === 1 ? { path: 0, node: null } : null;
      ink = 'line';
      choose(next.paths.length > 0 ? 'select' : 'pen');
      refresh();
    },
    end(keep) {
      if (!target) return;
      settle();
      const { done, grid } = target;
      const same = state.paths === first.paths && state.pixels === first.pixels;
      const result = state;
      target = null;
      drawn = null;
      selected = null;
      cancelAnimationFrame(frame);
      frame = 0;
      hooks.showBar(null);
      done(keep && !same ? encode(result.paths, grid) : null, result.pixels);
    },
    undo: () => travel(past, future),
    redo: () => travel(future, past),
    remove,
  };
}

/** The line of `shape` with its nodes over the drawing: squares at corners, circles at round ones, the `chosen` one filled. */
function paintShape(ctx: CanvasRenderingContext2D, t: Transform, shape: Path, { nodes, chosen }: { nodes: PathNode[]; chosen: number | null }) {
  const dpr = pixelRatio();
  ctx.save();
  ctx.lineWidth = dpr;
  ctx.strokeStyle = FAINT;
  ctx.beginPath();
  outline(shape).forEach((p, i) => {
    const { x, y } = toDevice(t, p.x, p.y);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.lineWidth = 1.5 * dpr;
  ctx.strokeStyle = INK;
  const size = 3.5 * dpr;
  nodes.forEach((node, i) => {
    const { x, y } = toDevice(t, node.x, node.y);
    ctx.fillStyle = i === chosen ? INK : '#ffffff';
    ctx.beginPath();
    if (node.corner) ctx.rect(x - size, y - size, 2 * size, 2 * size);
    else ctx.arc(x, y, size, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
  });
  ctx.restore();
}

// The scrolling page view: a viewport-sized canvas behind a scroll container
// whose content div has the size of the zoomed page. Scrolling and zooming
// repaint the canvas; nothing is drawn outside the visible area.
import type { Box } from './display';
import { pixelRatio } from './dom';
import { paint, type Scene as Painted } from './paint';
import { contentSize, cssPerUnit, toDevice, toPage, transform, zoomToFit, type Point, type Transform } from './view';

/** What the page view shows. */
export interface Scene extends Omit<Painted, 'transform'> {
  /** The part of the page that can be scrolled to. */
  extent: Box;
}

/** The elements the page view is made of. */
export interface Elements {
  /** Holds the others, and gives the page view its size. */
  stage: HTMLElement;
  /** Scrolls, and takes the pointer. */
  viewport: HTMLElement;
  /** Takes the size of the zoomed page in the viewport, which gives it its scroll bars. */
  content: HTMLElement;
  canvas: HTMLCanvasElement;
}

/** The page view: its zoom and scroll, and where things of the page are on the screen. */
export interface PageView {
  /** In percent; 100 is physical size. */
  readonly zoom: number;
  /** Shows `scene` at the next frame, at the zoom and scroll as they are. */
  setScene(scene: Scene): void;
  /** Zooms, between 5 and 3200 %, keeping the page point under (`clientX`, `clientY`) in place; default the viewport centre. */
  setZoom(zoom: number, anchor?: { clientX: number; clientY: number }): void;
  /** Zooms and scrolls so that page point `at` lies under (`clientX`, `clientY`), as a pinch moves it. */
  zoomAt(zoom: number, at: Point, anchor: { clientX: number; clientY: number }): void;
  /** Zooms so that the page fills the viewport's width, and scrolls to its top. */
  fitWidth(): void;
  /** Scrolls so that page y `top` is at the top of the viewport. */
  scrollToTop(top: number): void;
  /** Scrolls `box` (page coordinates) into the middle of the view unless it is fully visible. */
  reveal(box: Box): void;
  /** Page coordinates under a client (mouse) position. */
  pageAt(clientX: number, clientY: number): Point;
  /** Where a box of the page lies in client coordinates. */
  clientRect(box: Box): DOMRect;
  /** Engine units spanned by `px` CSS pixels at the current zoom. */
  unitsPerCss(px: number): number;
  /** The part of the page the viewport shows, in page coordinates. */
  visibleBox(): Box;
  /** The page → device pixel transform of the canvas now. */
  transform(): Transform;
  /** Device pixels of the canvas under a client position. */
  deviceAt(clientX: number, clientY: number): Point;
  /** Paints the scene again at the next frame, once however often it is asked. */
  repaint(): void;
  /** Calls `listener` after every paint, for things placed over the page. */
  onPaint(listener: () => void): void;
}

/** What is shown before the first scene: a large sheet. */
const EMPTY_BOX: Box = { x0: 0, y0: 0, x1: 34000, y1: 56000 };

/** Zoom stays between these, in percent. */
const LEAST_ZOOM = 5;
const MOST_ZOOM = 3200;

/** The page view in `el`, at 100 % and empty; `onZoom` hears every change of the zoom. Throws where the browser has no canvas. */
export function createPageView(el: Elements, onZoom: (zoom: number) => void): PageView {
  const ctx = el.canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Canvas 2D is not available');
  let scene: Scene = { layers: [], paper: EMPTY_BOX, extent: EMPTY_BOX, highlights: [] };
  let zoom = 100;
  let frame = 0;
  const painted: (() => void)[] = [];

  /** Centering offsets when the page is smaller than the viewport. */
  const offsets = () => {
    const size = contentSize(zoom, scene.extent);
    return {
      left: Math.max(0, (el.viewport.clientWidth - size.width) / 2),
      top: Math.max(0, (el.viewport.clientHeight - size.height) / 2),
    };
  };

  const currentTransform = (): Transform =>
    transform({
      zoom,
      extent: scene.extent,
      ...offsets(),
      scrollLeft: el.viewport.scrollLeft,
      scrollTop: el.viewport.scrollTop,
      dpr: pixelRatio(),
    });

  /** Gives the content the size of the zoomed page. */
  const layout = () => {
    const size = contentSize(zoom, scene.extent);
    el.content.style.width = `${size.width}px`;
    el.content.style.height = `${size.height}px`;
  };

  const draw = () => {
    frame = 0;
    const width = el.viewport.clientWidth;
    const height = el.viewport.clientHeight;
    const ratio = pixelRatio();
    const deviceWidth = Math.round(width * ratio);
    const deviceHeight = Math.round(height * ratio);
    if (el.canvas.width !== deviceWidth || el.canvas.height !== deviceHeight) {
      el.canvas.width = deviceWidth;
      el.canvas.height = deviceHeight;
      el.canvas.style.width = `${width}px`;
      el.canvas.style.height = `${height}px`;
    }
    paint(ctx, { ...scene, transform: currentTransform() });
    painted.forEach((listener) => listener());
  };

  const repaint = () => {
    if (frame === 0) frame = requestAnimationFrame(draw);
  };

  const clientToViewport = (clientX: number, clientY: number) => {
    const rect = el.viewport.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  const pageAt = (clientX: number, clientY: number): Point => {
    const p = clientToViewport(clientX, clientY);
    const ratio = pixelRatio();
    return toPage(currentTransform(), p.x * ratio, p.y * ratio);
  };

  const clientRect = (box: Box): DOMRect => {
    const t = currentTransform();
    const ratio = pixelRatio();
    const origin = el.viewport.getBoundingClientRect();
    const a = toDevice(t, box.x0, box.y1);
    const b = toDevice(t, box.x1, box.y0);
    return new DOMRect(origin.left + a.x / ratio, origin.top + a.y / ratio, (b.x - a.x) / ratio, (b.y - a.y) / ratio);
  };

  const zoomAt = (next: number, fixed: Point, client: { clientX: number; clientY: number }) => {
    zoom = Math.min(MOST_ZOOM, Math.max(LEAST_ZOOM, next));
    layout();
    const { left, top } = offsets();
    const s = cssPerUnit(zoom);
    const local = clientToViewport(client.clientX, client.clientY);
    el.viewport.scrollLeft = left + (fixed.x - scene.extent.x0) * s - local.x;
    el.viewport.scrollTop = top + (scene.extent.y1 - fixed.y) * s - local.y;
    onZoom(zoom);
    repaint();
  };

  const setZoom = (next: number, anchor?: { clientX: number; clientY: number }) => {
    const rect = el.viewport.getBoundingClientRect();
    const client = anchor ?? { clientX: rect.left + el.viewport.clientWidth / 2, clientY: rect.top + el.viewport.clientHeight / 2 };
    zoomAt(next, pageAt(client.clientX, client.clientY), client);
  };

  const fitWidth = () => {
    setZoom(zoomToFit(scene.extent.x1 - scene.extent.x0, el.viewport.clientWidth - 2));
    el.viewport.scrollTop = 0;
  };

  el.viewport.addEventListener('scroll', repaint, { passive: true });
  new ResizeObserver(repaint).observe(el.stage);
  el.viewport.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom(zoom * Math.exp(-e.deltaY * 0.01), e);
    },
    { passive: false },
  );

  return {
    get zoom() {
      return zoom;
    },
    setScene(next: Scene) {
      scene = next;
      layout();
      repaint();
    },
    setZoom,
    zoomAt,
    fitWidth,
    scrollToTop(top: number) {
      el.viewport.scrollTop = offsets().top + (scene.extent.y1 - top) * cssPerUnit(zoom);
      repaint();
    },
    reveal(box: Box) {
      const s = cssPerUnit(zoom);
      const { left, top } = offsets();
      const x0 = left + (box.x0 - scene.extent.x0) * s;
      const x1 = left + (box.x1 - scene.extent.x0) * s;
      const y0 = top + (scene.extent.y1 - box.y1) * s;
      const y1 = top + (scene.extent.y1 - box.y0) * s;
      const { scrollLeft, scrollTop, clientWidth, clientHeight } = el.viewport;
      const visible = x0 >= scrollLeft && x1 <= scrollLeft + clientWidth && y0 >= scrollTop && y1 <= scrollTop + clientHeight;
      if (visible) return;
      el.viewport.scrollLeft = (x0 + x1) / 2 - clientWidth / 2;
      el.viewport.scrollTop = (y0 + y1) / 2 - clientHeight / 2;
      repaint();
    },
    pageAt,
    clientRect,
    unitsPerCss: (px: number) => px / cssPerUnit(zoom),
    transform: currentTransform,
    deviceAt(clientX: number, clientY: number) {
      const p = clientToViewport(clientX, clientY);
      return { x: p.x * pixelRatio(), y: p.y * pixelRatio() };
    },
    visibleBox() {
      const rect = el.viewport.getBoundingClientRect();
      const a = pageAt(rect.left, rect.top);
      const b = pageAt(rect.left + el.viewport.clientWidth, rect.top + el.viewport.clientHeight);
      return { x0: a.x, y0: b.y, x1: b.x, y1: a.y };
    },
    repaint,
    onPaint: (listener) => painted.push(listener),
  };
}

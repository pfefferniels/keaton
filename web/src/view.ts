// The mapping from page coordinates (engine units, y up) to device pixels.
//
// Zoom is a percentage as in WinScore. 100 % shows the page at physical size
// on a 96-dpi screen: WinScore's view uses MM_HIENGLISH (0.001 in per logical
// unit) scaled by zoom/256, and its 100 % (zoom 64) maps 4 engine units to
// one logical unit, i.e. engine units to inches 1:4000. One CSS pixel is
// 1/96 in, so at 100 % one CSS pixel spans 4000/96 ≈ 41.7 engine units.
import type { Box } from './display';

/** Engine units to an inch of paper. */
export const UNITS_PER_INCH = 4000;
/** CSS pixels to an inch, by CSS's definition. */
export const CSS_PX_PER_INCH = 96;
/** WinScore's zoom bar, then larger steps for inspecting details. */
export const ZOOM_LEVELS = [10, 25, 50, 75, 100, 125, 150, 200, 250, 300, 400, 500, 800, 1200, 1600];

/** WinScore keeps zoom as an integer with 64 = 100 %. */
const ZOOM_UNIT = 64;

/** CSS pixels to an engine unit at `zoom` percent. */
export function cssPerUnit(zoom: number): number {
  return ((zoom / 100) * CSS_PX_PER_INCH) / UNITS_PER_INCH;
}

/** Device pixels = page units × k + offset, with y flipped. */
export interface Transform {
  k: number;
  ox: number;
  oy: number;
}

/** `units` of the page in inches. */
export function inches(units: number): number {
  return units / UNITS_PER_INCH;
}

/** The zoom, in whole percents, at which `units` of the page take up at most `px` CSS pixels. */
export function zoomToFit(units: number, px: number): number {
  return Math.floor((px / (inches(units) * CSS_PX_PER_INCH)) * 100);
}

/** A position: on the page (engine units, y up), in device pixels or in client pixels (y down), as its owner says. */
export interface Point {
  x: number;
  y: number;
}

/** Page point (`x`, `y`) in device pixels. */
export function toDevice(t: Transform, x: number, y: number): Point {
  return { x: x * t.k + t.ox, y: t.oy - y * t.k };
}

/** Device pixel (`x`, `y`) in page coordinates; the inverse of `toDevice`. */
export function toPage(t: Transform, x: number, y: number): Point {
  return { x: (x - t.ox) / t.k, y: (t.oy - y) / t.k };
}

/** Where the page is in its viewport: what `transform` works out the canvas's transform from. */
export interface Placement {
  zoom: number;
  /** The part of the page that can be scrolled to, in page coordinates. */
  extent: Box;
  /** Where the extent's top-left corner sits in the scrolled content, in CSS pixels: past 0 while the page is smaller than the viewport, which centres it. */
  left: number;
  top: number;
  scrollLeft: number;
  scrollTop: number;
  /** Device pixels to a CSS pixel. */
  dpr: number;
}

/** The transform from the page to the device pixels of a canvas that fills the viewport. */
export function transform(p: Placement): Transform {
  const s = cssPerUnit(p.zoom);
  const k = s * p.dpr;
  return {
    k,
    ox: (p.left - p.scrollLeft - p.extent.x0 * s) * p.dpr,
    oy: (p.top - p.scrollTop + p.extent.y1 * s) * p.dpr,
  };
}

/** The size of `extent` at `zoom`, in whole CSS pixels that hold all of it. */
export function contentSize(zoom: number, extent: Box): { width: number; height: number } {
  const s = cssPerUnit(zoom);
  return { width: Math.ceil((extent.x1 - extent.x0) * s), height: Math.ceil((extent.y1 - extent.y0) * s) };
}

/**
 * WinScore's Zoom and Reduce: ± max(1, zoom/4) in its integer zoom units,
 * Reduce stopping at 1.
 */
export function stepZoom(zoom: number, step: 1 | -1): number {
  const units = Math.round((zoom * ZOOM_UNIT) / 100);
  const next = Math.max(1, units + step * Math.max(1, Math.trunc(units / 4)));
  return (next * 100) / ZOOM_UNIT;
}

/** What an image of a part of the page is: its size in pixels and the transform to them. */
export interface Frame {
  width: number;
  height: number;
  transform: Transform;
}

/** The image of `box` at `zoom`, drawn smaller where a side would be longer than `most` pixels; each side is at least one. */
export function frameOf(box: Box, zoom: number, most: number): Frame {
  const [width, height] = [box.x1 - box.x0, box.y1 - box.y0];
  const k = Math.min(cssPerUnit(zoom), most / width, most / height);
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)), transform: { k, ox: -box.x0 * k, oy: box.y1 * k } };
}

/** The transform that shows `box` in the middle of `width` × `height` pixels, as large as fits with `margin` of each side left free at least. */
export function fitted(box: Box, width: number, height: number, margin: number): Transform {
  const [w, h] = [box.x1 - box.x0, box.y1 - box.y0];
  const k = Math.min(width / (w || 1), height / (h || 1)) * (1 - 2 * margin);
  return { k, ox: (width - w * k) / 2 - box.x0 * k, oy: (height + h * k) / 2 + box.y0 * k };
}

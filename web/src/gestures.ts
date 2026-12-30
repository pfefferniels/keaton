// What gestures on the page come to (interaction.ts), apart from the events
// that make them.
import type { Point } from './view';

/** A position in client pixels. */
export type Client = Point;

/** The pointer's position at a time, in milliseconds. */
export interface Sample extends Client {
  t: number;
}

/** The selection after a plain click on `hit`: it alone, or, where it is selected already, all of `selected` with it as the primary (last) one. */
export function picked(selected: number[], hit: number): number[] {
  return selected.includes(hit) ? [...selected.filter((item) => item !== hit), hit] : [hit];
}

/** The selection after a Shift-click on `hit`: with it as the primary (last) one, or without it where it was selected. */
export function toggled(selected: number[], hit: number): number[] {
  return selected.includes(hit) ? selected.filter((item) => item !== hit) : [...selected, hit];
}

/** The distance between two positions. */
export function distance(a: Client, b: Client): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** A pan is as fast as over this long before the finger lifted. */
const SPEED_MS = 100;
/** Samples closer together than this say nothing of a speed. */
const LEAST_MS = 10;
/** A finger that rested this long before it lifted ends the pan there. */
const REST_MS = 60;
/** Slower than this, in pixels a millisecond, a pan ends where the finger lifts. */
const LEAST_SPEED = 0.2;

/**
 * How fast a pan runs on when the finger that made it lifts at time `now`,
 * in pixels a millisecond, from where the finger was (`samples`, oldest
 * first); null when it was at rest or too slow.
 */
export function glideSpeed(samples: Sample[], now: number): Point | null {
  const last = samples.at(-1);
  const first = samples.find((sample) => last && last.t - sample.t <= SPEED_MS);
  if (!first || !last || last.t - first.t < LEAST_MS || now - last.t > REST_MS) return null;
  const time = last.t - first.t;
  const speed = { x: (last.x - first.x) / time, y: (last.y - first.y) / time };
  return Math.hypot(speed.x, speed.y) < LEAST_SPEED ? null : speed;
}

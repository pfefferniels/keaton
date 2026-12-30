// What a press on the page in an insertion mode (tools.ts) comes to: what
// the mode reads of the score there, the preview it shows and the ends of
// the item it makes.
import type { Editor, Lies, Place } from './editor';
import { landing, usualEnd, type Landing, type SlurEnd } from './fitting';
import { placeGuides, snapText, type Guide, type ScoreFacts } from './guides';
import { clefInForce, type Summary } from './items';
import type { Sketch } from './preview';
import { BOTTOM_LINE, ledgerLevels, levelAt, levelY, linesOf, MIDDLE_LINE, NORMAL_STEP, outerLevels, TOP_LINE, type Staff } from './staves';
import { headWidthOf, type Facts, type Tool } from './tools';
import type { Box } from './display';
import type { Point } from './view';

/** What `factsOf` reads, asked for each time a tool reads it. */
export interface FactSource {
  staves(): Staff[];
  items(): Summary[];
  /** P1, P2, … of item `index`. */
  params(index: number): ArrayLike<number>;
  creation: Facts['creation'];
}

/** What the tools read of the score in `source`; a staff that is not there counts as an ordinary one of five lines. */
export function factsOf(source: FactSource): Facts {
  const staffOf = (number: number) => source.staves().find((staff) => staff.number === number);
  const lines = (number: number): [bottom: number, top: number] => {
    const staff = staffOf(number);
    return staff ? outerLevels(staff) : [BOTTOM_LINE, TOP_LINE];
  };
  return {
    creation: source.creation,
    clefAt(staff, p3) {
      const clef = clefInForce(source.items(), staff, p3);
      if (clef === null) return null;
      const params = source.params(clef);
      return { p4: params[3] ?? 0, p5: params[4] ?? 0 };
    },
    middle(staff) {
      const [bottom, top] = lines(staff);
      return (bottom + top) / 2;
    },
    headWidth: (staff) => headWidthOf(staffOf(staff)?.step ?? NORMAL_STEP),
    lines,
  };
}

/** What the preview reads of the page. */
export interface Page {
  editor: Pick<Editor, 'placeAt' | 'newStaffAt'>;
  staves: Staff[];
  facts: Facts;
  /** What new slurs and texts snap onto; without it, or with ⌘ held, they go where the pointer is. */
  snap?: Snapping;
}

/** What new slurs and texts snap onto. */
export interface Snapping {
  /** The places for the ends of a slur with these parameters. */
  slurEnds(params: number[]): SlurEnd[];
  score(): ScoreFacts;
  /** P3 of item `index`. */
  p3(index: number): number;
  /** How near (page units) something pulls. */
  tolerance: number;
  /** The part of the page in view. */
  view: Box;
}

/** A press this many times as far from a note as other things pull still means the note. */
const NOTE_REACH = 1.5;

/** An end of a new item: its place, where that is on the page, and for a slur what it landed on. */
interface End {
  place: Place;
  at: Point;
  landed: Landing | null;
}

/** The slur `tool` would draw from page point `down` to `up` (null: only pressed, or clicked), its ends at the notes near them; null when its ends do not go to notes, or there is no staff. */
function slurOf(tool: Tool, page: Page, down: Point, up: Point | null): { from: End; to: End | null } | null {
  const { snap, editor } = page;
  const start = editor.placeAt(down);
  if (!snap || tool.code !== 5 || !start) return null;
  const staff = staffNumbered(page, start.staff);
  // Where its ends belong does not depend on where they are: any place will do.
  const params = tool.make({ ...start, p3: 50, p4: 0 }, { ...start, p3: 70, p4: 0 }, page.facts);
  const ends = params ? snap.slurEnds(params) : [];
  if (ends.length === 0 || !staff) return null;
  const reach = NOTE_REACH * snap.tolerance;
  const endAt = (places: SlurEnd[], at: Point): End => {
    const landed = landing(places, at, reach);
    const p3 = landed?.end.p3 ?? editor.placeAt(at)?.p3 ?? start.p3;
    const p4 = landed?.level == null ? levelAt(staff, at.y) : Math.round(landed.level * 100) / 100;
    return { place: { staff: staff.number, p3, p4 }, at: { x: landed?.end.x ?? at.x, y: levelY(staff, p4) }, landed };
  };
  const right = !up || up.x >= down.x;
  const [near, far] = right ? (['start', 'end'] as const) : (['end', 'start'] as const);
  const from = endAt(ends.filter((e) => e.side === near), down);
  if (!up) return { from, to: null };
  const beyond = ends.filter((e) => e.side === far && (right ? e.p3 > from.place.p3 : e.p3 < from.place.p3));
  return { from, to: endAt(beyond, up) };
}

/** Where a new text begun at page point `at` goes, and how it lies there; null without a staff. */
export function textOf(page: Page, at: Point): { place: Place; lies: Lies; at: Point; guides: Guide[] } | null {
  const { editor, snap } = page;
  const place = editor.placeAt(at);
  const staff = place && staffNumbered(page, place.staff);
  if (!place || !snap || !staff) return place && { place, lies: 'started', at, guides: [] };
  const to = snapText(snap.score(), place.staff, at, snap.tolerance, snap.view);
  const there = editor.placeAt({ x: to.at.x, y: at.y }) ?? place;
  // At another item's height its level need not be a whole one.
  const p4 = to.level ? Math.round(((to.at.y - staff.y0) / staff.step) * 100) / 100 : place.p4;
  const p3 = to.note === null ? there.p3 : snap.p3(to.note);
  const lies = to.note !== null ? 'on-note' : to.centred ? 'centred' : 'started';
  return { place: { staff: place.staff, p3, p4 }, lies, at: to.at, guides: to.guides };
}

/** The page x of the ends of a new staff on a page without one. */
const NEW_STAFF = { left: 2000, right: 32000 };

/** What the preview draws for `tool` with the pointer at page point `at`, pressed at `from` (null: not pressed). */
export function sketchOf(tool: Tool, page: Page, at: Point, from: Point | null): Sketch {
  const { editor, facts } = page;
  if (tool.shape === 'staff') return staffSketch(tool, page, at);
  const here = editor.placeAt(at);
  if (!here) return sketch(at, { look: 'mark', from: at, label: 'No staff here: add one first (F)' });
  // Where nothing is pressed, or off the staves, it starts at the pointer.
  const pressed = from && editor.placeAt(from);
  const start = pressed ?? here;
  const { x } = from && pressed ? from : at;
  const step = staffNumbered(page, here.staff)?.step ?? NORMAL_STEP;
  const y = (staff: number, level: number) => {
    const found = staffNumbered(page, staff);
    return found ? levelY(found, level) : 0;
  };
  if (tool.shape === 'text') {
    const text = textOf(page, at);
    if (text) return sketch(at, { look: 'text', from: { x: text.at.x, y: y(text.place.staff, text.place.p4) }, step, label: tool.describe(text.place, facts), guides: text.guides });
  }
  switch (tool.shape) {
    case 'span': {
      const slur = slurOf(tool, page, from && pressed ? from : at, from && pressed ? at : null);
      if (slur) {
        const guidesAt = (end: End | null) => (end?.landed && page.snap ? placeGuides(page.snap.score(), end.landed.end, end.landed.level !== null, staffNumbered(page, start.staff) ?? null) : []);
        // The words are for the end the pointer is at.
        const guides = slur.to ? [...guidesAt(slur.from).map(({ label: _, ...guide }) => guide), ...guidesAt(slur.to)] : guidesAt(slur.from);
        return sketch(at, { look: tool.look(start, facts), from: slur.from.at, to: slur.to?.at ?? null, step, label: tool.describe(start, facts), guides });
      }
      const to = pressed ? { x: at.x, y: y(start.staff, spanLevel(tool, page, start, at)) } : null;
      return sketch(at, { look: tool.look(start, facts), from: { x, y: y(start.staff, start.p4) }, to, step, label: tool.describe(start, facts) });
    }
    case 'reach': {
      const [low, high] = [Math.min(start.staff, here.staff), Math.max(start.staff, here.staff)];
      const label = `${tool.describe({ ...start, staff: low }, facts)}${high > low ? ` to ${high}` : ''}`;
      return sketch(at, { look: 'barline', from: { x, y: y(low, facts.lines(low)[0]) }, to: { x, y: y(high, facts.lines(high)[1]) }, step, label });
    }
    default: {
      const level = tool.level === 'none' ? facts.middle(here.staff) : here.p4;
      const staff = staffNumbered(page, here.staff);
      const ledgers = staff && tool.look() === 'head' ? ledgerLevels(staff, here.p4).map((l) => levelY(staff, l)) : [];
      return sketch(at, { look: tool.look(), from: { x: at.x, y: y(here.staff, level) }, step, ledgers, label: tool.describe(here, facts) });
    }
  }
}

/** Where a slur of `tool` clicked at the note `from` landed on ends (see `usualEnd`). */
function usualEndOf(tool: Tool, page: Page, { place, landed }: End): Place | null {
  const params = tool.make(place, { ...place, p3: place.p3 + 20 }, page.facts);
  if (!params || !page.snap || !landed) return null;
  const end = usualEnd(page.snap.slurEnds(params), landed.end, (params[7] ?? 0) < -1);
  return end && { staff: place.staff, p3: end.p3, p4: Math.round((end.level ?? place.p4) * 100) / 100 };
}

/** A sketch with its label at `cursor`; what `more` leaves out is empty, and of a normal staff's size. */
function sketch(cursor: Point, more: Partial<Sketch> & Pick<Sketch, 'look' | 'from' | 'label'>): Sketch {
  return { to: null, step: NORMAL_STEP, ledgers: [], lines: [], x0: 0, x1: 0, cursor, guides: [], ...more };
}

/** A new staff's lines about the middle line of five, which the pointer at `at` places, as long as those of the staff nearest to it. */
function staffSketch(tool: Tool, page: Page, at: Point): Sketch {
  const { staff, p4 } = page.editor.newStaffAt(at);
  const place = { staff, p3: 0, p4 };
  const near = page.editor.placeAt(at);
  const { left, right } = (near && staffNumbered(page, near.staff)) ?? NEW_STAFF;
  const lines = linesOf(tool.make(place, null, page.facts)?.[6] ?? 0).map((level) => at.y + (level - MIDDLE_LINE) * NORMAL_STEP);
  return sketch(at, { look: 'staff', from: at, lines, x0: left, x1: right, label: tool.describe(place, page.facts) });
}

/** The staff numbered `number` on `page`, if it is there. */
function staffNumbered(page: Pick<Page, 'staves'>, number: number): Staff | undefined {
  return page.staves.find((staff) => staff.number === number);
}

/** The level at which a span of `tool` from `start` ends with the pointer at `at`: the pointer's on `start`'s staff, or `start`'s own where the tool keeps it. */
function spanLevel(tool: Tool, page: Pick<Page, 'staves'>, start: Place, at: Point): number {
  if (tool.level !== 'both') return start.p4;
  const staff = staffNumbered(page, start.staff);
  return staff ? levelAt(staff, at.y) : 0;
}

/**
 * The places `tool` makes its item at (Tool.make), pressed at page point
 * `down` and released at `up`: a span and a reach start where the button
 * went down and end, if `dragged`, where it came up; anything else goes where
 * it came up. The ends of a slur go to the notes near them, that of one
 * clicked at a note to a later one; `fitted` says that both are at notes or
 * at the ends of a line. Null when there is no staff to put it on.
 */
export function endsOf(tool: Tool, page: Page, down: Point, up: Point, dragged: boolean): { from: Place; to: Place | null; fitted?: true } | null {
  const { editor } = page;
  const slur = slurOf(tool, page, down, dragged ? up : null);
  if (slur) {
    const { from, to } = slur;
    if (to) return { from: from.place, to: to.place, ...(from.landed && to.landed ? { fitted: true } : {}) };
    const next = from.landed?.level == null ? null : usualEndOf(tool, page, from);
    return next ? { from: from.place, to: next, fitted: true } : { from: from.place, to: null };
  }
  if (tool.shape === 'staff') return { from: { p3: 0, ...editor.newStaffAt(up) }, to: null };
  const joins = tool.shape === 'span' || tool.shape === 'reach';
  const from = editor.placeAt(joins ? down : up);
  if (!from) return null;
  if (!joins || !dragged) return { from, to: null };
  const across = editor.placeAt(up);
  if (tool.shape === 'reach') return { from, to: across };
  return { from, to: { staff: from.staff, p3: across?.p3 ?? from.p3, p4: spanLevel(tool, page, from, up) } };
}

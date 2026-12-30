// What a press on the page in an insertion mode (tools.ts) comes to: what
// the mode reads of the score there, the preview it shows and the ends of
// the item it makes.
import type { Editor, Place } from './editor';
import { clefInForce, type Summary } from './items';
import type { Sketch } from './preview';
import { BOTTOM_LINE, ledgerLevels, levelAt, levelY, linesOf, MIDDLE_LINE, NORMAL_STEP, outerLevels, TOP_LINE, type Staff } from './staves';
import { headWidthOf, type Facts, type Tool } from './tools';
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
  switch (tool.shape) {
    case 'span': {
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

/** A sketch with its label at `cursor`; what `more` leaves out is empty, and of a normal staff's size. */
function sketch(cursor: Point, more: Partial<Sketch> & Pick<Sketch, 'look' | 'from' | 'label'>): Sketch {
  return { to: null, step: NORMAL_STEP, ledgers: [], lines: [], x0: 0, x1: 0, cursor, ...more };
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
 * it came up. Null when there is no staff to put it on.
 */
export function endsOf(tool: Tool, page: Pick<Page, 'editor' | 'staves'>, down: Point, up: Point, dragged: boolean): { from: Place; to: Place | null } | null {
  const { editor } = page;
  if (tool.shape === 'staff') return { from: { p3: 0, ...editor.newStaffAt(up) }, to: null };
  const joins = tool.shape === 'span' || tool.shape === 'reach';
  const from = editor.placeAt(joins ? down : up);
  if (!from) return null;
  if (!joins || !dragged) return { from, to: null };
  const across = editor.placeAt(up);
  if (tool.shape === 'reach') return { from, to: across };
  return { from, to: { staff: from.staff, p3: across?.p3 ?? from.p3, p4: spanLevel(tool, page, from, up) } };
}

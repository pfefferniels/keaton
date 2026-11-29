// The demo's second piece: the palm exercise A of Kurtág's Játékok
// ("tenyeres gyakorló"). Its staves have lines of their own above and
// below, three and two, for the ends of the keyboard; the clusters are
// circles, black on black keys and open on white ones, with pause signs
// over them and dashed curves from one hand's place to the next; it ends
// with bars across the whole keyboard under a rhythm of beams.
import { P3_UNIT, STEP, xy } from './kit.mjs';

/** Scale steps from the paper's top to its bottom, on legal paper (56000 page units). */
const PAPER = 56000;
/** The lines of a system from the top: scale steps below its top line, and whether it is a staff of five lines there. */
const LINES = [
  ['h3', 0, false],
  ['h2', 4, false],
  ['h1', 8, false],
  ['tr', 22, true],
  ['ba', 41, true],
  ['l1', 55, false],
  ['l2', 59, false],
];
/** Scale steps from the paper's top to the top line of each system. */
const SYSTEMS = [22, 96];

/**
 * The clusters that are made by hand, the others being copies of them:
 * black or open, the line they lie on, P3 and level of their middle. Four
 * in the first bar, which the next three repeat, and four in the last,
 * which the second system has twice more.
 */
const CLUSTERS = [
  ['black', 'h2', 17, 7],
  ['black', 'l1', 16, 7],
  ['open', 'tr', 33.5, 7],
  ['open', 'ba', 33.5, 9],
  ['open', 'h1', 170, 3],
  ['open', 'l1', 170, 9],
  ['black', 'tr', 193.6, 6],
  ['black', 'ba', 193.6, 6],
];

/**
 * The signs beside each cluster of CLUSTERS: where the middle of a sharp or
 * a natural lies from the cluster's, in P3 units and scale steps.
 */
const SIGNS = [
  { natural: [-6.9, -0.5], sharp: [-5.6, 3.6] },
  { natural: [-6.9, -0.5], sharp: [-5.6, 3.6] },
  { sharp: [-6, 2.7], natural: [-6.3, -2.9] },
  { sharp: [-6, 2.7], natural: [-6.3, -2.9] },
  { natural: [-6.1, -1.5] },
  { sharp: [-6.1, 0.8] },
  { sharp: [-6.6, -0.4] },
  { natural: [-6.5, 0] },
];
/** A sign is drawn left of where it is put: its middle that many P3 units left of its P3. */
const SIGN_RIGHT = { sharp: 1.92, natural: 1.75 };

/** The pause signs: the circle's size and its line; where the long one's middle lies over an open cluster, the short one's over a black. */
const PAUSE = { size: 5, thickness: 3 };
const LONG = [1.2, 6];
const SHORT = [0, 9];

/**
 * The dashed curves: the slur mode's kind, where it starts and ends (a
 * cluster of CLUSTERS, P3 units and scale steps from its middle), and its
 * curvature.
 */
const CURVES = [
  ['SLUR', [0, 2.8, 6.5], [2, 3.4, 5.5], 10],
  ['SLUR', [4, 3.5, 3.6], [6, 0.5, 5.2], 9],
  ['SLURD', [1, 2.8, -4.8], [3, 2.6, -5.2], -10],
  ['SLURD', [5, 3.5, -3.6], [7, 0.5, -5.2], -9],
];

/** P3 of the first bar's dashed barline; the box drawn around the bar, from and to (P3); how far right each copy goes. */
const BAR = 26;
const BOX = [8, 45];
const SHIFTS = [39, 77.5, 114];

/** The other dashed barlines of each system (P3). */
const BARS = [[162.4, 200], [51.6, 95.4]];
/** The box drawn around the last bar, from and to (P3), and how far each copy goes in the second system. */
const LAST_BOX = [163.6, 199.3];
const LAST_SHIFTS = [-153.4, -109];

/** The long pause signs between the staves: the circle's sizes and line; where each lies, and whether it is the under half. */
const LARGE = { width: 11, height: 15, thickness: 5 };
const LONG_PAUSES = [
  { staff: 'ba1', p3: 149.4, level: 12 },
  { staff: 'ba2', p3: 190, level: 12 },
  { staff: 'ba2', p3: 105.4, level: 21, under: true },
];

/**
 * The bars across the keyboard: P3 of the first, the levels of its top (on
 * the treble staff), of its bottom and of the beams under it (on the bass
 * staff), how heavy the line and its ends are and how far the ends reach
 * (P3 units to each side); how many there are, ten P3 units apart as
 * Duplicate puts them, and which of them a beam joins.
 */
const PILLAR = { p3: 119, top: 15, bottom: -13, beam: -20, thickness: 16, cap: 1.7, capThickness: 8, count: 7, groups: [[0, 1], [2, 4], [5, 6]] };

/** Texts: what is typed, where it begins, and what the side panel then sets. */
const TEXTS = [
  ['A', 'h31', 97.5, 21, [['#p6', '1.8']]],
  ['(tenyeres gyakorló)   (handflächenübung)   (palm exercise)', 'h31', 34, 15],
  ['(ma pesante)', 'tr1', 171.5, -3.6],
  ['Ped. al fine', 'l21', 1.5, -6],
  ['m.d.', 'tr2', 116.3, -9, [['#p6', '0.7'], ['#p9', '-90']]],
  ['m.s.', 'ba2', 116.3, -11, [['#p6', '0.7'], ['#p9', '-90']]],
];

/** A circle's size as the mode makes it (P6 = 10): its radius in scale steps. */
const DEFAULT_RADIUS = 5;
/** The clusters: a circle's size (P6, twice its radius in scale steps), filled, or open with a line this thick. */
const CLUSTER = { black: { size: 9 }, open: { size: 7, thickness: 12 } };

/** How fast the piece goes (kit.mjs: `pace`). */
const TEMPO = 1.35;

/** A staff's name: `tr1` the treble staff of the first system, `l22` the lowest line of the second. */
const on = (line, system) => `${line}${system}`;

/** Typesets the piece in the window `d` directs (kit.mjs). */
export default async function exercise(d) {
  const { page, at, calibrate, click, clickOn, drag, field, frames, key, leaveField, move, nameStaves, pace, paper, press, selected, step, type, view } = d;

  /** A point on a circle's line, up and to the right of its middle (client): where a click takes hold of an open one. */
  const rim = (middle, radius) => ({ x: middle.x + radius * STEP * view.scale * Math.SQRT1_2, y: middle.y - radius * STEP * view.scale * Math.SQRT1_2 });

  await step('new', async () => {
    await clickOn('#start-new', 8);
    await page.focus('#viewport');
    // The whole of both systems is to fit the window.
    await clickOn('#zoom-out', 8);
    await calibrate();
    // There is much to do: a little faster than the first piece.
    pace(TEMPO);
  });

  // The staves from the top: lines of their own for the ends of the keyboard, and the two of five lines.
  await step('staves', async () => {
    await key('f', ['F'], 'Staff');
    let five = true;
    for (const [index, top] of SYSTEMS.entries()) {
      for (const [, down, whole] of LINES) {
        if (whole !== five) await key(whole ? '1' : '2', [whole ? '1' : '2'], whole ? '5 lines' : '1 line', 3);
        five = whole;
        const middle = paper(2000 + (90 + 12 * index) * P3_UNIT, PAPER - (top + down) * STEP);
        await click(middle.x, middle.y, 3);
      }
    }
    await nameStaves(SYSTEMS.flatMap((_, index) => LINES.map(([line]) => on(line, index + 1))));
    // Their numbers, shown on the screen only, crowd one another here.
    await key('Escape', ['Esc'], 'Select');
    await key('Meta+a', ['⌘', 'A'], 'Select all', 8);
    await press('#f-staff-number');
    await click(...xy(paper(2000 + 100 * P3_UNIT, PAPER - 10 * STEP)), 4);
  });

  // Each system's line at the left and its brace, from the lowest line to the highest; the clefs.
  await step('systems', async () => {
    await key('b', ['B'], 'Barline');
    for (const system of [1, 2]) await drag(at(on('l2', system), 0, 7), at(on('h3', system), 0, 7));
    await clickOn('[data-option="barline:8"]');
    for (const system of [1, 2]) await drag(at(on('l2', system), 0, 7), at(on('h3', system), 0, 7));
    await key('c', ['C'], 'Clef');
    for (const system of [1, 2]) await click(...xy(at(on('tr', system), 3, 7)));
    await key('2', ['2'], 'Bass');
    for (const system of [2, 1]) await click(...xy(at(on('ba', system), 3, 7)));
  });

  // The clusters of the first bar and of the last, as circles; then the black ones filled, the open ones with a heavy line.
  await step('circles', async () => {
    await key('x', ['X'], 'Box, circle');
    await clickOn('[data-option="shape:CIRCLE"]');
    for (const [, line, p3, level] of CLUSTERS) await click(...xy(at(on(line, 1), p3, level)), 2);
    await key('Escape', ['Esc'], 'Select');
    for (const kind of ['black', 'open']) {
      for (const [index, [, line, p3, level]] of CLUSTERS.filter(([k]) => k === kind).entries()) {
        await click(...xy(rim(at(on(line, 1), p3, level), DEFAULT_RADIUS)), 2, index ? ['Shift'] : []);
      }
      await field('#p6', String(CLUSTER[kind].size));
      if (kind === 'black') await press('#f-fill');
      else await field('#p8', String(CLUSTER.open.thickness));
    }
    await click(...xy(at('h31', 100, 14)), 4);
  });

  // Sharps and naturals from the symbol library, beside the clusters: both on a cluster of all the keys.
  await step('accidentals', async () => {
    await key('y', ['Y'], 'Symbol');
    for (const sign of ['sharp', 'natural']) {
      if (sign === 'natural') await clickOn('[data-option="symbol"]', 3);
      await page.waitForSelector('#symbol-dialog[open]');
      await frames(6);
      await type(sign, 8);
      await key('Enter', ['↵'], '', 6);
      for (const [index, [, line, p3, level]] of CLUSTERS.entries()) {
        const beside = SIGNS[index][sign];
        if (beside) await click(...xy(at(on(line, 1), p3 + beside[0] + SIGN_RIGHT[sign], level + beside[1])), 2);
      }
    }
  });

  // The pause signs: a small circle of which half is drawn, copied from cluster to cluster.
  await step('pauses', async () => {
    const [blackTop, blackBottom, openTop, openBottom] = CLUSTERS;
    const over = ([, line, p3, level], [dx, dy]) => at(on(line, 1), p3 + dx, level + dy);
    await key('x', ['X'], 'Box, circle');
    await click(...xy(over(openTop, LONG)), 4);
    await field('#p6', String(PAUSE.size));
    await field('#p8', String(PAUSE.thickness));
    await field('#f-arc-from', '270');
    await field('#f-arc-to', '90');
    await leaveField();
    await key('Escape', ['Esc'], 'Select', 4);
    await key('ControlOrMeta+c', ['⌘', 'C'], 'Copy', 5);
    // On the bass staff its cluster lies two steps higher.
    await click(...xy(at(on(openBottom[1], 1), openBottom[2] + LONG[0], 7)), 3);
    await key('ControlOrMeta+v', ['⌘', 'V'], 'Paste', 5);
    for (let i = 0; i < openBottom[3] - openTop[3]; i++) await key('ArrowUp', ['↑'], '', 2);
    // Over the black ones the other half, a little higher.
    await click(...xy(at(on(blackTop[1], 1), blackTop[2] + SHORT[0], 7)), 3);
    await key('ControlOrMeta+v', ['⌘', 'V'], 'Paste', 5);
    await field('#f-arc-from', '90');
    await field('#f-arc-to', '270');
    await leaveField();
    for (let i = 0; i < SHORT[1] - LONG[1]; i++) await key('ArrowUp', ['↑'], '', 2);
    await key('ControlOrMeta+c', ['⌘', 'C'], 'Copy', 5);
    await click(...xy(at(on(blackBottom[1], 1), blackBottom[2] + SHORT[0], 7)), 3);
    await key('ControlOrMeta+v', ['⌘', 'V'], 'Paste', 6);
  });

  // The dashed curves from one hand's place to the next: slurs, curved further, then all of them dashed.
  await step('curves', async () => {
    await key('s', ['S'], 'Slur');
    let kind = 'SLUR';
    for (const [word, from, to, curvature] of CURVES) {
      if (word !== kind) await clickOn(`[data-option="slur:${(kind = word)}"]`, 3);
      const place = ([index, dx, dy]) => at(on(CLUSTERS[index][1], 1), CLUSTERS[index][2] + dx, CLUSTERS[index][3] + dy);
      await drag(place(from), place(to));
      await field('#p7', String(curvature));
      await leaveField();
    }
    await key('Escape', ['Esc'], 'Select', 3);
    await key('Meta+a', ['⌘', 'A'], 'Select all', 6);
    await clickOn('.item-kinds button:has-text("Slur")', 6);
    await press('#f-slur-line-1');
    await click(...xy(at('h31', 100, 14)), 4);
  });

  // The bar's dashed barline, through all the lines.
  await step('barline', async () => {
    await key('b', ['B'], 'Barline');
    await clickOn('[data-option="barline:7"]', 3);
    await drag(at('l21', BAR, 7), at('h31', BAR, 7));
  });

  // The bar three times more: a box around it, copied, and pasted where the lowest line is clicked.
  await step('repeat', async () => {
    await key('Escape', ['Esc'], 'Select');
    await drag(at('h31', BOX[0], 22), at('l21', BOX[1], -12), { steps: 14, pause: 4, hold: 8 });
    const left = Math.min(...(await selected()).map((item) => item.params[2]));
    await key('ControlOrMeta+c', ['⌘', 'C'], 'Copy', 6);
    for (const shift of SHIFTS) {
      await click(...xy(at('l21', left + shift, 7)), 3);
      await key('ControlOrMeta+v', ['⌘', 'V'], 'Paste', 8);
    }
    // The fourth bar has no open clusters: theirs go, with what belongs to them.
    const last = SHIFTS.at(-1);
    await drag(at('h11', BAR + 1.5 + last, 2), at('ba1', BOX[1] + last + 2, -2), { steps: 10, pause: 4, hold: 6 });
    await key('Delete', ['Del'], 'Delete', 8);
  });

  // The first system's other dashed barlines; then its last bar twice in the second system, and the barlines there.
  await step('second-system', async () => {
    await key('b', ['B'], 'Barline');
    for (const p3 of BARS[0]) await drag(at('l21', p3, 7), at('h31', p3, 7), { hold: 3 });
    await key('Escape', ['Esc'], 'Select');
    await drag(at('h31', LAST_BOX[0], 12), at('l21', LAST_BOX[1], -12), { steps: 12, pause: 4, hold: 8 });
    const left = Math.min(...(await selected()).map((item) => item.params[2]));
    await key('ControlOrMeta+c', ['⌘', 'C'], 'Copy', 6);
    // Its lowest items lie on the upper of the two low lines: that line is clicked.
    for (const shift of LAST_SHIFTS) {
      await click(...xy(at('l12', left + shift, 7)), 3);
      await key('ControlOrMeta+v', ['⌘', 'V'], 'Paste', 8);
    }
    await key('b', ['B'], 'Barline');
    for (const p3 of BARS[1]) await drag(at('l22', p3, 7), at('h32', p3, 7), { hold: 3 });
    // The end: a final barline through all the lines, and the repeat's dots on the two staves.
    await clickOn('[data-option="barline:2"]', 3);
    await drag(at('l22', 200, 7), at('h32', 200, 7), { hold: 3 });
    await clickOn('[data-option="barline:3"]', 3);
    await drag(at('ba2', 200, 7), at('tr2', 200, 7));
  });

  // The long pauses between the staves: the small sign, copied and made large; one of them turned over.
  await step('long-pauses', async () => {
    await key('Escape', ['Esc'], 'Select');
    const [, line, p3, level] = CLUSTERS[2];
    await click(...xy(at(on(line, 1), p3 + LONG[0], level + LONG[1] + PAUSE.size / 2)), 3);
    await key('ControlOrMeta+c', ['⌘', 'C'], 'Copy', 5);
    const [first, ...others] = LONG_PAUSES;
    await click(...xy(at(first.staff, first.p3, 7)), 3);
    await key('ControlOrMeta+v', ['⌘', 'V'], 'Paste', 5);
    await field('#p6', String(LARGE.width));
    await field('#p7', String(LARGE.height));
    await field('#p8', String(LARGE.thickness));
    await field('#p4', String(first.level));
    await leaveField();
    await key('ControlOrMeta+c', ['⌘', 'C'], 'Copy', 5);
    for (const pause of others) {
      await click(...xy(at(pause.staff, pause.p3, 7)), 3);
      await key('ControlOrMeta+v', ['⌘', 'V'], 'Paste', 5);
      if (!pause.under) continue;
      await field('#f-arc-from', '90');
      await field('#f-arc-to', '270');
      await field('#p4', String(pause.level));
      await leaveField();
    }
  });

  // The dynamics: fff from the symbol library, pp and mf from the dynamics.
  await step('dynamics', async () => {
    await key('y', ['Y'], 'Symbol');
    await clickOn('[data-option="symbol"]', 3);
    await page.waitForSelector('#symbol-dialog[open]');
    await frames(6);
    await type('fff', 8);
    await key('Enter', ['↵'], '', 6);
    await click(...xy(at('tr1', 8.5, -3)), 4);
    await key('d', ['D'], 'Dynamics');
    await clickOn('[data-option="symbol:PP"]', 3);
    await click(...xy(at('tr1', 164, -3.5)), 4);
    await clickOn('[data-option="symbol:MF"]', 3);
    await click(...xy(at('ba2', 109.5, -2)), 4);
  });

  // The bars across the whole keyboard: a heavy line straight down, its ends, the stem under it; then six copies, and beams.
  await step('bars', async () => {
    await key('l', ['L'], 'Line');
    const [top, bottom, beam] = [at('tr2', PILLAR.p3, PILLAR.top), at('ba2', PILLAR.p3, PILLAR.bottom), at('ba2', PILLAR.p3, PILLAR.beam)];
    await drag(top, bottom, { steps: 10 });
    await field('#p10', String(PILLAR.thickness));
    await leaveField();
    for (const end of [top, bottom]) {
      const half = PILLAR.cap * P3_UNIT * view.scale;
      await drag({ x: end.x - half, y: end.y }, { x: end.x + half, y: end.y }, { steps: 4 });
      await field('#p10', String(PILLAR.capThickness));
      await leaveField();
    }
    await drag(bottom, beam, { steps: 5 });
    await key('Escape', ['Esc'], 'Select');
    await drag(at('h32', PILLAR.p3 - 3, 13), at('l22', PILLAR.p3 + 3.5, -8), { steps: 12, pause: 4, hold: 6 });
    for (let i = 1; i < PILLAR.count; i++) await key('Meta+d', ['⌘', 'D'], 'Duplicate', 5);
    await key('g', ['G'], 'Beam');
    for (const [first, last] of PILLAR.groups) {
      await drag(at('ba2', PILLAR.p3 + 10 * first, PILLAR.beam), at('ba2', PILLAR.p3 + 10 * last, PILLAR.beam));
    }
  });

  await step('texts', async () => {
    await key('t', ['T'], 'Text');
    for (const [text, staff, p3, level, set] of TEXTS) {
      await click(...xy(at(staff, p3, level)), 3);
      await type(text, 3);
      await key('Enter', ['↵'], '', 4);
      for (const [selector, value] of set ?? []) await field(selector, value);
      if (set) await leaveField();
    }
  });

  await step('end', async () => {
    pace(1);
    await key('Escape', ['Esc'], 'Select');
    await click(...xy(at('l21', 207, -3)), 2);
    await move(1110, 420);
    await frames(75);
  });
}

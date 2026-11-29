// The demo's first piece: no. 8 of the pieces for the palms in Kurtág's
// Játékok ("tenyerek egymás mellett"), on two systems. The clusters are
// filled circles; each has a stem from its middle, a line straight down or
// up to the beam that joins it to its neighbours.
import { P3_UNIT, xy } from './kit.mjs';

/** The four staves by name: the upper and the lower one of each system. */
const U1 = 'u1';
const L1 = 'l1';
const U2 = 'u2';
const L2 = 'l2';
/** The clusters: a circle's size (P6, twice its radius in scale steps), filled. */
const CLUSTER = 7.5;
/** How heavy the stems are (a line's thickness, P10). */
const STEM = 3;

/**
 * The piece, a beam at a time: the staff the beam hangs on, whether it lies
 * above its clusters, the levels of the beam at its first and last stem
 * (the edge the stems end at), and its clusters, each [staff, P3 of its
 * middle, level], as the print has them to within a step.
 */
const GROUPS = [
  { on: L1, beam: [1, 1], clusters: [[U1, 15, 6], [L1, 27.7, 12], [U1, 39.2, 6], [L1, 53, 12]] },
  { on: L1, beam: [0, 0], clusters: [[U1, 73.9, 6], [L1, 87.7, 11], [U1, 100.7, 3], [L1, 111.3, 11]] },
  { on: L1, beam: [0, -2], clusters: [[U1, 135, 6], [L1, 152.5, 12], [U1, 166.5, 16], [L1, 180.8, 12]] },
  { on: L2, beam: [-1, -1], clusters: [[U2, 13.5, 6], [L2, 22.5, 12], [U2, 34, 18], [U2, 43.9, -2]] },
  { on: L2, beam: [-1, -1], clusters: [[U2, 59.7, 18], [L2, 71.2, 12], [U2, 83.3, 6], [L2, 95.2, 11]] },
  { on: U2, above: true, beam: [17, 15], clusters: [[U2, 113.6, 6], [L2, 125.1, 11], [U2, 137, 3], [L2, 146.8, -4]] },
  { on: U2, above: true, beam: [13, 14], clusters: [[U2, 158.8, -2], [L2, 167.7, -4], [U2, 178.9, 2], [L2, 190.2, 9]] },
];
/** Barlines by type (the Barline mode's option): [upper staff, lower staff, P3]. */
const BARS = [
  ['5', [[U1, L1, 63.5], [U1, L1, 125], [U2, L2, 104.5]]],
  ['3', [[U1, L1, 200], [U2, L2, 200]]],
  ['7', [[U2, L2, 51.8], [U2, L2, 152.8]]],
];
/** Clefs that change within the line. */
const CLEFS = [
  ['treble', L1, 42.5],
  ['treble', U1, 115.5],
  ['treble', L1, 142],
  ['bass', L1, 77.5],
  ['bass', U1, 90.5],
  ['bass', L2, 114.5],
  ['bass', U2, 127],
];
/** Octave signs: the mode's kind, staff, from and to (P3), level. */
const OTTAVAS = [
  ['OVA', U2, 39.5, 49, 4],
  ['OBA', L2, 154.5, 164, 11],
];
/** Texts: what is typed, and where it begins. */
const TEXTS = [
  ['(tenyerek egymás mellett)', U1, 73, 35],
  ['(handflächen nebeneinander)', U1, 29, 29],
  ['(one palm beside the other)', U1, 111, 29],
  ['8', U1, 0.5, 14],
  ['a)', U1, 7, 14],
  ['b)', U1, 66, 14],
  ['c)', U1, 127, 14],
  ['d)', U2, 8, 14],
  ['e)', U2, 106, 14],
];
/** A group's beam: P3 and level of its ends, at its first and last stem. */
const beamEnds = (group) => [0, 1].map((i) => [group.clusters.at(-i)[1], group.beam[i]]);

/**
 * The level on the beam's staff at which the stem of the cluster at `p3`
 * ends: a line's ends lie on whole levels, and the beam is one step thick
 * from the edge it was dragged at back towards its clusters, so the first
 * whole level inside it.
 */
function stemEnd(group, p3) {
  const [[x0, y0], [x1, y1]] = beamEnds(group);
  const edge = y0 + ((y1 - y0) * (p3 - x0)) / (x1 - x0);
  return group.above ? Math.floor(edge + 1e-6) : Math.ceil(edge - 1e-6);
}

/** Typesets the piece in the window `d` directs (kit.mjs). */
export default async function palms(d) {
  const { page, at, calibrate, click, clickOn, drag, field, frames, key, move, nameStaves, pace, paper, press, selected, step, type } = d;

  await step('new', async () => {
    await clickOn('#start-new', 8);
    await page.focus('#viewport');
    await calibrate();
  });

  // Four staves, from the top: the two systems.
  await step('staves', async () => {
    await key('f', ['F'], 'Staff');
    for (const [name, down] of [[U1, 6850], [L1, 10350], [U2, 15250], [L2, 18750]]) {
      const middle = paper(2000 + 100 * P3_UNIT, 56000 - down);
      await click(middle.x + (name === U1 ? 0 : 20), middle.y, 4);
    }
    await nameStaves([U1, L1, U2, L2]);
  });

  // Each system's line at the left and its brace, then the clefs.
  await step('systems', async () => {
    await key('b', ['B'], 'Barline');
    for (const [upper, lower] of [[U1, L1], [U2, L2]]) await drag(at(lower, 0, 7), at(upper, 0, 7));
    await clickOn('[data-option="barline:8"]');
    for (const [upper, lower] of [[U1, L1], [U2, L2]]) await drag(at(lower, 0, 7), at(upper, 0, 7));
  });

  await step('clefs', async () => {
    await key('c', ['C'], 'Clef');
    await click(...xy(at(U1, 3, 7)));
    await click(...xy(at(U2, 3, 7)));
    await click(...xy(at(L2, 3, 7)));
    await key('2', ['2'], 'Bass');
    await click(...xy(at(L1, 3, 7)));
  });

  // The clusters, as circles: all of them made the size of a palm and filled at once.
  await step('clusters', async () => {
    await key('x', ['X'], 'Box, circle');
    await clickOn('[data-option="shape:CIRCLE"]');
    for (const group of GROUPS) {
      for (const [staff, p3, level] of group.clusters) await click(...xy(at(staff, p3, level)), 2);
    }
    await key('Escape', ['Esc'], 'Select');
    await key('Meta+a', ['⌘', 'A'], 'Select all', 8);
    await clickOn('.item-kinds button:has-text("Box")', 8);
    await field('#p6', String(CLUSTER));
    await press('#f-fill', 10);
    await click(...xy(at(U1, 60, 26)), 6);
  });

  // A beam for each group, dragged where it is to lie: below the staves or above them.
  await step('beams', async () => {
    await key('g', ['G'], 'Beam');
    for (const group of GROUPS) {
      const [from, to] = beamEnds(group);
      await drag(at(group.on, from[0], from[1]), at(group.on, to[0], to[1]));
    }
  });

  // The stems: a line from the middle of each cluster straight to its beam.
  await step('stems', async () => {
    await key('l', ['L'], 'Line');
    for (const [index, group] of GROUPS.entries()) {
      // The first group at leisure, the others faster.
      pace(index === 0 ? 1 : 1.6);
      for (const [staff, p3, level] of group.clusters) {
        await drag(at(staff, p3, level), at(group.on, p3, stemEnd(group, p3)), { hold: 2 });
        const [made] = await selected();
        if (made?.code !== 4 || Math.abs(made.params[2] - made.params[5]) > 1e-6) throw new Error(`the stem of the cluster at ${staff} ${p3} is not a vertical line`);
      }
    }
    pace(1);
    // All of them a little heavier than the staff lines, as the print has them.
    await key('Escape', ['Esc'], 'Select');
    await key('Meta+a', ['⌘', 'A'], 'Select all', 8);
    await clickOn('.item-kinds button:has-text("Line, hairpin")', 8);
    await field('#p10', String(STEM));
    await click(...xy(at(U1, 60, 26)), 6);
  });

  // Repeat signs and dashed barlines through both staves, then the clefs that change on the way.
  await step('barlines', async () => {
    await key('b', ['B'], 'Barline');
    for (const [kind, bars] of BARS) {
      await clickOn(`[data-option="barline:${kind}"]`, 3);
      for (const [upper, lower, p3] of bars) await drag(at(lower, p3, 7), at(upper, p3, 7), { hold: 3 });
    }
  });

  await step('clef-changes', async () => {
    await key('c', ['C'], 'Clef');
    let kind = '';
    for (const [type, staff, p3] of CLEFS) {
      if (type !== kind) await key(type === 'treble' ? '1' : '2', [type === 'treble' ? '1' : '2'], type === 'treble' ? 'Treble' : 'Bass', 3);
      kind = type;
      await click(...xy(at(staff, p3, 7)), 3);
    }
  });

  // An octave higher, an octave lower.
  await step('ottavas', async () => {
    await key('o', ['O'], 'Ottava');
    for (const [kind, staff, from, to, level] of OTTAVAS) {
      await clickOn(`[data-option="kind:${kind}"]`, 3);
      await drag(at(staff, from, level), at(staff, to, level));
    }
  });

  await step('texts', async () => {
    await key('t', ['T'], 'Text');
    for (const [text, staff, p3, level] of TEXTS) {
      await click(...xy(at(staff, p3, level)), 3);
      await type(text, 3);
      await key('Enter', ['↵'], '', 4);
    }
  });

  await step('end', async () => {
    await key('Escape', ['Esc'], 'Select');
    await click(...xy(at(L2, 100, -12)), 2);
    await move(1110, 420);
    await frames(75);
  });
}

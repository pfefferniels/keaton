// The demo's first piece: no. 8 of the pieces for the palms in Kurtág's
// Játékok ("tenyerek egymás mellett"), clusters as large note heads with
// stems and beams, on two systems.
import { P3_UNIT, xy } from './kit.mjs';

/** The four staves by name: the upper and the lower one of each system. */
const U1 = 'u1';
const L1 = 'l1';
const U2 = 'u2';
const L2 = 'l2';
/** The clusters: notes of this size and width. */
const HEAD = { size: 3.5, width: 0.8 };
/** One step of a note's stem under its handle: half a step of the note's own size, in scale steps. */
const STEM_UNIT = HEAD.size / 2;
/** A cluster's width in P3 units: its stem stands at its left edge when down, at its right edge when up. */
const HEAD_WIDTH = (425 / P3_UNIT) * HEAD.size * HEAD.width;

/**
 * The piece, a beam at a time: the staff the beam hangs on, which way the
 * stems go, the levels of the beam at its first and last stem (the edge the
 * stems end at), and its clusters, each [staff, P3 of its left edge, level].
 * The levels are the print's to within a step, chosen so that each stem can
 * end in its beam.
 */
const GROUPS = [
  { on: L1, stems: 'down', beam: [1, 1], notes: [[U1, 11, 6], [L1, 24, 12], [U1, 35, 6], [L1, 49, 12]] },
  { on: L1, stems: 'down', beam: [0, 0], notes: [[U1, 70, 5], [L1, 84, 11], [U1, 97, 3], [L1, 107.5, 11]] },
  { on: L1, stems: 'down', beam: [0, -2], notes: [[U1, 131, 5], [L1, 148.5, 12], [U1, 162.5, 16], [L1, 177, 12]] },
  { on: L2, stems: 'down', beam: [-1, -1], notes: [[U2, 9, 6], [L2, 18, 12], [U2, 30, 18], [U2, 40, -1]] },
  { on: L2, stems: 'down', beam: [-1, -1], notes: [[U2, 56, 18], [L2, 67, 12], [U2, 79.5, 6], [L2, 91, 12]] },
  { on: U2, stems: 'up', beam: [17, 15], notes: [[U2, 110, 6], [L2, 119, 10], [U2, 133, 3], [L2, 143, -4]] },
  { on: U2, stems: 'up', beam: [13, 14], notes: [[U2, 155.5, -3], [L2, 164, -4], [U2, 175, 3], [L2, 186, 9]] },
];
/** Barlines by type (the Barline mode's option): [upper staff, lower staff, P3]. */
const BARS = [
  ['5', [[U1, L1, 63.5], [U1, L1, 125], [U2, L2, 104.5]]],
  ['3', [[U1, L1, 200], [U2, L2, 200]]],
  ['7', [[U2, L2, 52], [U2, L2, 153.2]]],
];
/** Clefs that change within the line. */
const CLEFS = [
  ['treble', L1, 42],
  ['treble', U1, 115.5],
  ['treble', L1, 141.5],
  ['bass', L1, 78],
  ['bass', U1, 91],
  ['bass', L2, 113],
  ['bass', U2, 127.7],
];
/** Octave signs: the mode's kind, staff, from and to (P3), level. */
const OTTAVAS = [
  ['OVA', U2, 37.5, 48, 4],
  ['OBA', L2, 154.5, 164, 10],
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
/** P3 of a note's stem in a group. */
const stemAt = (group, p3) => p3 + (group.stems === 'up' ? HEAD_WIDTH : 0);

/** A group's beam: P3 and level of its ends, at its first and last stem. */
function beamEnds(group) {
  return [0, 1].map((i) => [stemAt(group, group.notes.at(-i)[1]), group.beam[i]]);
}

/**
 * Where a note's stem is to end so that it ends in its group's beam: the
 * level on the note's staff, and the stem length (P8) that reaches it. The
 * handle sets P8 in halves, STEM_UNIT scale steps each for these heads; the
 * beam is one step thick, from the edge it was dragged at back towards the
 * notes. `above` gives the scale steps a staff's levels lie above another's.
 */
function stemFit(group, [staff, p3, level], above) {
  const [[x0, y0], [x1, y1]] = beamEnds(group);
  const edge = y0 + ((y1 - y0) * (stemAt(group, p3) - x0)) / (x1 - x0);
  const reach = Math.abs(edge - (level + above(staff, group.on)));
  const halves = Math.floor(reach / STEM_UNIT + 1e-6);
  const inside = reach - halves * STEM_UNIT;
  if (inside > 0.9) throw new Error(`the stem of the note at ${staff} ${p3} would end ${inside.toFixed(2)} steps inside its beam: move it or the beam`);
  const length = halves * STEM_UNIT;
  return { end: level + (group.stems === 'up' ? length : -length), p8: halves / 2 - 7, inside };
}

/** Typesets the piece in the window `d` directs (kit.mjs). */
export default async function palms(d) {
  const { page, above, at, calibrate, click, clickOn, drag, field, frames, handleOf, key, move, nameStaves, pace, paper, selected, step, type } = d;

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

  // The clusters, as ordinary notes first: stems down, in e) up.
  await step('notes', async () => {
    await key('n', ['N'], 'Note');
    let stems = '';
    for (const group of GROUPS) {
      if (group.stems !== stems) await clickOn(`[data-option="stem:${(stems = group.stems)}"]`);
      for (const [staff, p3, level] of group.notes) await click(...xy(at(staff, p3, level)), 2);
    }
  });

  // All the notes at once: large, a little narrower, and without ledger lines.
  await step('clusters', async () => {
    await key('Escape', ['Esc'], 'Select');
    await key('Meta+a', ['⌘', 'A'], 'Select all', 8);
    await clickOn('.item-kinds button:has-text("Note")', 8);
    await field('#p15', '3.5');
    await field('#p20', '0.8');
    await field('#p7', '-2');
    await click(...xy(at(U1, 60, 26)), 6);
  });

  // A beam for each group, dragged where it is to lie: below the staves stems go down, above them up.
  await step('beams', async () => {
    await key('g', ['G'], 'Beam');
    for (const group of GROUPS) {
      const [from, to] = beamEnds(group);
      await drag(at(group.on, from[0], from[1]), at(group.on, to[0], to[1]));
    }
  });

  // Each stem, by its handle, to its beam.
  await step('stems', async () => {
    await key('Escape', ['Esc'], 'Select');
    for (const [index, group] of GROUPS.entries()) {
      // The first group at leisure, the others faster.
      pace(index === 0 ? 1 : 1.6);
      for (const note of group.notes) {
        const [staff, p3, level] = note;
        const fit = stemFit(group, note, above);
        await click(...xy(at(staff, p3 + HEAD_WIDTH / 2, level)), 1);
        const handle = await handleOf('Stem', at(staff, stemAt(group, p3), level).x);
        await drag(handle, { x: handle.x, y: at(staff, 0, fit.end).y }, { hold: 2 });
        const [made] = await selected();
        const p8 = made?.settings?.['Stem length'];
        if (Math.abs(p8 - fit.p8) > 0.01) throw new Error(`the stem of the note at ${staff} ${p3} has length ${p8}, not ${fit.p8}`);
      }
    }
    pace(1);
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

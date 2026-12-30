// Slurs and texts that snap: the places for a slur's ends, new slurs that go to them, texts under notes and at barlines.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './load.mjs';

const { landing, readSlurEnds, usualEnd } = await load('fitting');
const { endsOf, factsOf, sketchOf, textOf } = await load('insertion');
const { buildField, moveProbes, snap, snapText, wantsForHandle, wantsForMove } = await load('guides');
const { createTools } = await load('tools');

/** Three notes at P3 10, 20 and 40 (page x 100 for each), their heads' middles 50 to the right at level 5, a slur clearing them at level 14; the line from 7 to 60. */
const words = [
  ...[10, 20, 40].flatMap((p3, i) => [0, 1].map((side) => [side, i, p3, 14, p3 * 100, 1410, p3 * 100 + 50, 500])),
  [0, -1, 7, NaN, 700, NaN, NaN, NaN],
  [1, -1, 60, NaN, 6000, NaN, NaN, NaN],
];
const ends = readSlurEnds(Float32Array.from(words.flat()));
const starts = ends.filter((e) => e.side === 'start');

const staff = { number: 1, left: 0, right: 8000, y0: 0, step: 100, lowest: 3, lines: 5 };
const note = (i) => [1, 1, [1000, 2000, 4000][i], 500, 5, [1050, 2050, 4050][i], NaN];
const text = [16, 1, 3000, -600, -6, 3200, 3350];
const score = {
  staves: [staff],
  anchors: Float32Array.from([...note(0), ...note(1), ...note(2), 14, 1, 6000, 300, 0, 6000, NaN, ...text].flat()),
  boxes: [1000, 2000, 4000].map((x0) => ({ x0, y0: 450, x1: x0 + 100, y1: 1200 })).concat({ x0: 5990, y0: 300, x1: 6010, y1: 1100 }, { x0: 3000, y0: -650, x1: 3500, y1: -500 }),
};
const everywhere = { x0: -1e5, y0: -1e5, x1: 1e5, y1: 1e5 };
const [tools, tool] = [createTools(), (id) => tools.find((t) => t.id === id)];
const facts = factsOf({ staves: () => [staff], items: () => [], params: () => [], creation: (word) => ({ SLUR: [5, 0, 100, 14, 14, 120, 3, -1], TIE: [5, 0, 100, 5, 5, 120, 3, -2] })[word] ?? null });
const page = {
  facts,
  staves: [staff],
  editor: { placeAt: ({ x, y }) => ({ staff: 1, p3: x / 100, p4: Math.round(y / 100) }), newStaffAt: () => ({ staff: 2, p4: 0 }) },
  snap: { slurEnds: (params) => (params[0] === 5 ? ends : []), score: () => score, p3: (i) => [10, 20, 40][i], tolerance: 100, view: everywhere },
};
const free = { ...page, snap: undefined };

test('places for a slur’s ends are read from numbers', () => {
  assert.equal(ends.length, 8);
  assert.deepEqual(ends[1], { side: 'end', item: 0, p3: 10, level: 14, x: 1000, y: 1410, head: { x: 1050, y: 500 } });
  assert.deepEqual(ends[6], { side: 'start', item: null, p3: 7, level: null, x: 700, y: null, head: null });
});

test('a press from a note’s head to where the slur clears it means that note', () => {
  for (const y of [450, 900, 1500]) assert.deepEqual([landing(starts, { x: 1080, y }, 100)?.end.p3, landing(starts, { x: 1080, y }, 100)?.level], [10, 14], `at ${y}`);
  assert.equal(landing(starts, { x: 1080, y: 2000 }, 100).level, null, 'far above, the height is free');
  assert.deepEqual([landing(starts, { x: 640, y: 0 }, 100).end.p3, landing(starts, { x: 640, y: 0 }, 100).level], [7, null], 'before the first note: the start of the line');
  assert.equal(landing(starts, { x: 1500, y: 900 }, 100), null);
});

test('a tie goes to the nearer note of a chord', () => {
  const chord = [5, 9].map((level, item) => ({ side: 'start', item, p3: 10, level, x: 1100, y: level * 100, head: { x: 1050, y: level * 100 } }));
  assert.deepEqual([420, 880].map((y) => landing(chord, { x: 1060, y }, 100).end.item), [0, 1]);
});

test('a slur clicked at a note ends at a later one, a tie at the next if it is the same', () => {
  assert.equal(usualEnd(ends, ends[0], false).p3, 20, 'the earlier of two as far from the usual length');
  assert.equal(usualEnd(ends.map((e) => (e.p3 === 40 ? { ...e, p3: 35 } : e)), ends[0], false).p3, 35);
  assert.equal(usualEnd(ends, ends[0], true).p3, 20);
  assert.equal(usualEnd(ends.map((e) => (e.p3 === 20 ? { ...e, level: 11 } : e)), ends[0], true), null);
  assert.equal(usualEnd(ends, ends[4], false), null, 'none after the last');
});

test('a new slur goes to the notes near its ends, either way it is drawn', () => {
  const at = (x, y) => ({ x, y });
  const joined = { from: { staff: 1, p3: 10, p4: 14 }, to: { staff: 1, p3: 40, p4: 14 }, fitted: true };
  assert.deepEqual(endsOf(tool('slur'), page, at(1070, 600), at(3950, 1200), true), joined);
  assert.deepEqual(endsOf(tool('slur'), page, at(3950, 1200), at(1070, 600), true), { ...joined, from: joined.to, to: joined.from });
  assert.deepEqual(endsOf(tool('slur'), page, at(1070, 600), at(5950, 1200), true).to, { staff: 1, p3: 60, p4: 12 }, 'to the end of the line at the height it was drawn');
  assert.deepEqual(endsOf(tool('slur'), page, at(1070, 600), at(3000, 1200), true), { from: joined.from, to: { staff: 1, p3: 30, p4: 12 } });
  assert.deepEqual(endsOf(tool('slur'), free, at(1070, 600), at(3950, 1200), true), { from: { staff: 1, p3: 10.7, p4: 6 }, to: { staff: 1, p3: 39.5, p4: 12 } });
  assert.equal(endsOf(tool('slur'), page, at(1070, 600), at(1070, 600), false).to.p3, 20);
  assert.equal(endsOf(tool('slur'), page, at(3000, 600), at(3000, 600), false).to, null);
});

test('its preview says so', () => {
  const sketch = sketchOf(tool('slur'), page, { x: 3950, y: 1200 }, { x: 1070, y: 600 });
  assert.deepEqual([sketch.from, sketch.to], [{ x: 1000, y: 1400 }, { x: 4000, y: 1400 }]);
  assert.deepEqual(sketch.guides.flatMap((g) => g.label ?? []), ['clear of the note']);
  assert.deepEqual(sketchOf(tool('slur'), page, { x: 640, y: 900 }, null).guides.map((g) => g.label), ['start of the line']);
  assert.deepEqual(sketchOf(tool('slur'), free, { x: 3950, y: 1200 }, { x: 1070, y: 600 }).guides, []);
});

test('an end dragged to a note takes the height there, before the staff’s lines', () => {
  const at = { x: 3000, y: 1000 };
  const wants = wantsForHandle(5, 'end', 'End', [], at.y, ends.filter((e) => e.side === 'end'));
  const span = { x0: at.x, x1: at.x, y0: at.y, y1: at.y };
  const field = buildField(score, { item: { code: 5, staff: 1 }, moving: new Set(), span }, wants, everywhere);
  const probes = { x: [{ value: at.x, kind: 'point' }], y: [{ value: at.y, kind: 'point' }] };
  const pull = (x, y) => snap(field, probes, { x, y }, 60, { x: true, y: true }, span);
  assert.deepEqual(pull(1040, 330).travel, { x: 1000, y: 410 });
  assert.deepEqual(pull(1040, 330).guides.flatMap((g) => g.label ?? []), ['clear of the note']);
  assert.deepEqual(pull(1040, 180).travel, { x: 1000, y: 200 }, 'further off, a line of the staff');
  assert.equal(pull(500, 330).travel.y, 300);
});

test('a text goes under a note, to the middle of the staff, or its end to a barline', () => {
  const own = score.boxes[4];
  const field = buildField(score, { item: 4, moving: new Set([4]), span: own }, wantsForMove(16), everywhere);
  const pull = (x) => snap(field, moveProbes(score, 4, own), { x, y: 0 }, 60, { x: true, y: false }, own);
  assert.equal(pull(830).travel.x, 850, 'the middle of its syllable to the note’s');
  assert.equal(pull(2620).travel.x, 2650);
  assert.deepEqual(pull(2620).guides.flatMap((g) => g.label ?? []), ['ends at the barline']);
  assert.deepEqual(moveProbes(score, 4, own, false).x.map((p) => p.value), [3000, 3500, 3250, 3000], 'with others, by its box alone');
});

test('a new text is centred on what it is begun at, or starts there', () => {
  const lies = (x, y) => { const t = textOf(page, { x, y }); return [t.lies, t.place.p3, t.place.p4]; };
  assert.deepEqual(lies(2070, -620), ['on-note', 20, -6]);
  assert.deepEqual(lies(3010, -250), ['started', 30, -2], 'under the start of the text there');
  assert.deepEqual(lies(3680, -350), ['started', 36.8, -3]);
  assert.deepEqual(snapText(score, 1, { x: 2070, y: -250 }, 100, everywhere).guides.map((g) => g.label), ['centred on the note']);
  assert.deepEqual(textOf(free, { x: 2070, y: -620 }), { place: { staff: 1, p3: 20.7, p4: -6 }, lies: 'started', at: { x: 2070, y: -620 }, guides: [] });
});

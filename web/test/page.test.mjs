// Where things are: staves and levels, items, the view, display lists.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './load.mjs';

const { ledgerLevels, levelAt, levelY, linesOf, outerLevels, readStaves, stavesBox } = await load('staves');
const { clefInForce, clefName, matching, readSummaries, settable } = await load('items');
const view = await load('view');
const { bounds, decode, drawnBy, elementsOf, itemBoxes, union } = await load('display');
const { stretches } = await load('paint');

const [five, one] = readStaves(new Float32Array([1, 0, 1000, 5000, 100, 3, 5, 2, 0, 1000, 9000, 100, 7, 1]));

test('staves are read seven numbers each', () => {
  assert.deepEqual(five, { number: 1, left: 0, right: 1000, y0: 5000, step: 100, lowest: 3, lines: 5 });
  assert.deepEqual(readStaves(new Float32Array(6)), []);
});

test('levels and page heights go both ways', () => {
  assert.equal(levelY(five, 7), 5700);
  assert.equal(levelAt(five, 5749), 7);
  assert.deepEqual([outerLevels(five), outerLevels(one)], [[3, 11], [7, 7]]);
});

test('ledger lines lead from the staff to the note', () => {
  assert.deepEqual([13, 15, 16, 12, 7, 2, 1, -2].map((level) => ledgerLevels(five, level)), [[13], [13, 15], [13, 15], [], [], [], [1], [1, -1]]);
});

test('P7 of a staff tells its lines', () => {
  assert.deepEqual([0, 2, 301, 103].map(linesOf), [[3, 5, 7, 9, 11], [3, 5], [7], [3, 5, 7]]);
});

test('the box of some staves stays on the paper', () => {
  const paper = { x0: 0, y0: 0, x1: 1000, y1: 9800 };
  assert.deepEqual(stavesBox(paper, [five, one], [2, 1], 300), { x0: 0, y0: 5000, x1: 1000, y1: 9800 });
  assert.equal(stavesBox(paper, [five, one], [3, 9], 300), null);
});

const items = readSummaries(new Float32Array([3, 1, 2, 1, 1, 20, 3, 1, 100, 3, 1, 100, 3, 2, 50]));

test('items are found by code, staff and position', () => {
  const found = (filter) => matching(items, filter).map((item) => item.index);
  assert.deepEqual([found({}), found({ staff: 1, codes: [3] }), found({ from: 20, to: 50 }), found({ codes: [] })], [[0, 1, 2, 3, 4], [0, 2, 3], [1, 4], []]);
});

test('the clef in force is the last one up to there', () => {
  assert.deepEqual([0, 2, 99, 99.5, 150].map((p3) => clefInForce(items, 1, p3)), [null, 0, 0, 3, 3]);
  assert.equal(clefInForce(items, 3, 10), null);
  assert.deepEqual([null, { p5: 1 }, { p5: 0.8 }, { p5: 9 }].map(clefName), ['treble', 'bass', 'treble', 'type 9']);
});

test('only P2 to P45 can be set', () => {
  assert.deepEqual(['5', 'P5', 'p45', 'P1', '46', '2.5', '', 'x'].map(settable), [5, 5, 45, null, null, null, null, null]);
});

test('page points and pixels go both ways', () => {
  const placement = { zoom: 100, extent: { x0: 100, y0: 200, x1: 4100, y1: 8200 }, left: 10, top: 20, scrollLeft: 5, scrollTop: 0, dpr: 2 };
  const t = view.transform(placement);
  assert.deepEqual(view.toDevice(t, 100, 8200), { x: 10, y: 40 });
  const there = view.toDevice(t, 1234, 567);
  const back = view.toPage(t, there.x, there.y);
  assert.ok(Math.abs(back.x - 1234) < 1e-6 && Math.abs(back.y - 567) < 1e-6);
  assert.deepEqual(view.contentSize(100, placement.extent), { width: 96, height: 192 });
});

test('zoom steps are a quarter of WinScore’s units, one at least', () => {
  assert.deepEqual([view.stepZoom(100, 1), view.stepZoom(100, -1), view.stepZoom(1.5625, -1), view.stepZoom(1.5625, 1)], [125, 75, 1.5625, 3.125]);
  assert.equal(view.zoomToFit(4000, 48), 50);
  assert.equal(view.inches(6000), 1.5);
});

test('an image is as large as asked, or as allowed', () => {
  const box = { x0: 4000, y0: 0, x1: 8000, y1: 2000 };
  assert.deepEqual(view.frameOf(box, 100, 1000), { width: 96, height: 48, transform: { k: 0.024, ox: -96, oy: 48 } });
  const small = view.frameOf(box, 100, 40);
  assert.deepEqual([small.width, small.height], [40, 20]);
  assert.deepEqual(view.frameOf({ ...box, y1: 1 }, 100, 40).height, 1);
});

test('a box is fitted into the middle', () => {
  const t = view.fitted({ x0: 0, y0: 0, x1: 100, y1: 50 }, 200, 200, 0.25);
  assert.deepEqual([view.toDevice(t, 0, 0), view.toDevice(t, 100, 50)], [{ x: 50, y: 125 }, { x: 150, y: 75 }]);
});

const text = { source: 1, height: 100, width: 0, strings: [{ text: 'ab', x: 10, y: 20 }] };
const list = decode({
  shapes: new Uint32Array([1, 0xff0000, 1, 250, 50, 2, 2, 1, 0, 0, 0, 0, 100, 1, 1]),
  coords: new Int32Array([0, 0, 10, 20, -5, 7, 100, 200]),
  texts: JSON.stringify([text]),
});

test('display lists are decoded path by path', () => {
  const [first, second] = list.shapes;
  assert.deepEqual({ ...first, paths: first.paths.map((path) => [...path]) }, { fill: true, colour: 0xff0000, source: 0, width: 2.5, opacity: 0.5, paths: [[0, 0, 10, 20], [-5, 7]] });
  assert.deepEqual([second.fill, second.source, [...second.paths[0]]], [false, null, [100, 200]]);
});

test('elements are kept by their items, and boxes hold what is drawn', () => {
  assert.equal(elementsOf(list, 0).shapes.length, 1);
  assert.equal(drawnBy(list, (source) => source === null).texts.length, 0);
  assert.deepEqual(itemBoxes(list, 3), [{ x0: -5, y0: 0, x1: 10, y1: 20 }, { x0: 10, y0: -5, x1: 110, y1: 100 }, null]);
  assert.deepEqual(bounds(list), { x0: -5, y0: -5, x1: 110, y1: 200 });
  assert.equal(bounds({ shapes: [], texts: [] }), null);
  assert.equal(union(null, null), null);
});

test('only what one item draws at one opacity is laid on as a whole', () => {
  const shapes = [[0, 0.5], [0, 0.5], [1, 0.5], [1, 0.4], [1, 1], [1, 1]].map(([source, opacity]) => ({ source, opacity }));
  assert.deepEqual(stretches(shapes).map((group) => group.length), [2, 1, 1, 1, 1]);
});

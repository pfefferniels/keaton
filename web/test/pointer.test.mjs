// What the keys and the pointer come to: selections, commands, tools and their previews, handles, guides.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './load.mjs';

const { glideSpeed, picked, toggled } = await load('gestures');
const { appCommand, pageCommand, zoomStep } = await load('keys');
const { toolKey } = await load('toolbar');
const { createTools } = await load('tools');
const { endsOf, factsOf, sketchOf } = await load('insertion');
const { cursorFor, decodeHandles, devicePoint, handleAt, visibleHandles } = await load('handles');
const { buildField, moveProbes, snap, wantsForHandle, wantsForMove } = await load('guides');

test('a click selects, or makes primary; with Shift it adds or takes away', () => {
  assert.deepEqual([picked([1, 2, 3], 2), picked([1, 2], 9)], [[1, 3, 2], [9]]);
  assert.deepEqual([toggled([1, 2], 1), toggled([1, 2], 9)], [[2], [1, 2, 9]]);
});

test('a pan runs on as fast as the finger was, unless it rested', () => {
  const samples = [0, 50, 100, 150].map((t) => ({ t, x: t, y: 0 }));
  assert.deepEqual(glideSpeed(samples, 160), { x: 1, y: 0 });
  assert.equal(glideSpeed(samples, 250), null, 'at rest');
  assert.equal(glideSpeed(samples.map((s) => ({ ...s, x: s.x / 10 })), 160), null, 'too slow');
  assert.deepEqual([glideSpeed([], 0), glideSpeed(samples.slice(0, 1), 0)], [null, null]);
});

/** A key pressed with the modifiers of `held` ("meta", "ctrl", "alt", "shift"). */
const key = (name, ...held) => ({ key: name, code: `Key${name.toUpperCase()}`, ...Object.fromEntries(['meta', 'ctrl', 'alt', 'shift'].map((m) => [`${m}Key`, held.includes(m)])) });

test('keys give the app’s commands', () => {
  assert.deepEqual([key('F1'), key('F2'), key('F3', 'alt'), key('s', 'meta'), key('S', 'ctrl'), key('s', 'ctrl', 'shift'), key('s')].map(appCommand), ['help', 'previous-page', null, 'save', 'save', null, null]);
  assert.equal(appCommand({ ...key('ß', 'meta', 'alt'), code: 'KeyS' }), 'save-all');
});

test('keys give the page’s commands', () => {
  assert.deepEqual([key('z', 'meta'), key('Z', 'meta', 'shift'), key('y', 'ctrl'), key('a', 'ctrl'), key('q', 'ctrl')].map(pageCommand), [{ kind: 'undo' }, { kind: 'redo' }, { kind: 'redo' }, { kind: 'select-all' }, null]);
  assert.deepEqual([key('ArrowUp'), key('['), key('Enter', 'shift'), key('Backspace'), key('q')].map(pageCommand), [{ kind: 'move', by: [0, 1] }, { kind: 'staff', by: 1 }, { kind: 'previous' }, { kind: 'delete' }, null]);
  assert.deepEqual([key('+'), key('='), key('_', 'shift'), key('-'), key('+', 'meta')].map(zoomStep), [1, 1, -1, null, null]);
});

/** Defaults for new items as SCORE's, cut short. */
const WORDS = {
  NOTE: [1, 0, 100, 5, 10, 0, 1],
  REST: [2, 0, 100, 0, 0, 0, 1],
  TREB: [3, 0, 1.5, 0, 0],
  'KSIG+1': [17, 0, 10, 0, 1],
  METER44: [18, 0, 20, 0, 4, 4],
  COMM: [18, 0, 20, 0, 99, 1],
  BAR: [14, 0, 100, 1],
  SLUR: [5, 0, 100, 14, 14, 120, 2],
  BEAM: [6, 0, 100, 8, 8, 120, 11],
  LINE: [4, 0, 100, 0, 0, 120],
  CRH: [4, 0, 100, -1, 999, 120],
  NUMB: [10, 0, 100, 5, 1],
  BOX: [12, 0, 100, 5, 0],
};
const five = { number: 1, left: 0, right: 30000, y0: 0, step: 100, lowest: 3, lines: 5 };
const three = { ...five, number: 2, y0: 3000, lines: 3 };
const source = {
  staves: () => [five, three],
  items: () => [{ index: 0, code: 3, staff: 1, p3: 1 }],
  params: () => [3, 1, 1, 0, 1],
  creation: (word) => WORDS[word]?.slice() ?? null,
};
const facts = factsOf(source);

test('tools read the staves and the clefs of the score', () => {
  assert.deepEqual([facts.middle(1), facts.middle(2), facts.middle(9), facts.lines(2)], [7, 5, 7, [3, 7]]);
  assert.deepEqual([facts.clefAt(1, 50), facts.clefAt(2, 50)], [{ p4: 0, p5: 1 }, null]);
});

const tools = createTools();
const tool = (id) => tools.find((t) => t.id === id);
/** What tool `id` makes with `options` in force, from `from` ([staff, P3, P4]) to `to`; the options go back to what they were. */
function made(id, options, from, to = null) {
  const place = (at) => at && { staff: at[0], p3: at[1], p4: at[2] };
  const groups = tool(id).groups.filter((g) => g.id in options);
  assert.equal(groups.length, Object.keys(options).length, `${id} has the options ${Object.keys(options)}`);
  const before = groups.map((g) => g.value);
  groups.forEach((g) => (g.value = options[g.id]));
  const params = tool(id).make(place(from), place(to), facts);
  groups.forEach((g, i) => (g.value = before[i]));
  return params;
}

test('every tool has a key of its own and makes what it says', () => {
  assert.equal(new Set(tools.map((t) => t.key)).size, tools.length);
  // Drawings are made on the page, not by a press.
  for (const t of tools.filter((t) => t.id !== 'draw')) {
    const params = t.make({ staff: 2, p3: 50, p4: 4 }, null, { ...facts, creation: () => [t.code, 0, 100, 5, 0, 120] });
    if (t.id === 'symbol') assert.equal(params, null, 'no symbol is chosen yet');
    else assert.deepEqual(params.slice(0, 2), [t.code, 2], t.id);
    assert.ok(t.describe({ staff: 2, p3: 50, p4: 4 }, facts).includes('2'), t.id);
    assert.equal(t.make({ staff: 2, p3: 50, p4: 4 }, null, { ...facts, creation: () => null }) === null, !['symbol', 'text', 'staff'].includes(t.id) || t.id === 'symbol', t.id);
  }
});

test('notes have their value, dots, stem and size', () => {
  assert.deepEqual(made('note', {}, [1, 50, 4]), [1, 1, 50, 4, 10, 0, 1, 0, 0]);
  assert.deepEqual(made('note', { value: '4', dots: '1', accidental: '2' }, [1, 50, 7]), [1, 1, 50, 7, 22, 0, 0.75, 0, 11]);
  assert.deepEqual(made('note', { value: '2', size: 'cue', stem: 'up' }, [1, 50, 9]), [1, 1, 50, 109, 10, 1, 2, 0, 0]);
  assert.deepEqual(made('note', { size: 'grace' }, [1, 50, -1]), [1, 1, 50, -101, 10, 0, 65, 101, 1]);
  assert.deepEqual(made('rest', { value: '3' }, [1, 50, 9]).slice(0, 4), [2, 1, 50, 0]);
});

test('signs follow their place', () => {
  assert.deepEqual(made('clef', { clef: '1' }, [1, 3, 0]), [3, 1, 1.5, 0, 1]);
  assert.deepEqual(made('clef', { clef: '1' }, [1, 80, 0]), [3, 1, 80, 100, 1]);
  assert.deepEqual(made('key', { key: '-3' }, [1, 10, 0]), [17, 1, 10, 0, -3, 1], 'in the bass clef in force');
  assert.deepEqual(made('meter', { meter: '12/8' }, [1, 20, 0]), [18, 1, 20, 0, 12, 8]);
  assert.deepEqual(made('meter', { meter: 'C' }, [1, 20, 0]), [18, 1, 20, 0, 99, 1]);
});

test('barlines join staves from the lowest, to their outer lines', () => {
  assert.deepEqual(made('barline', {}, [1, 60, 0]), [14, 1, 60, 1, 0]);
  assert.deepEqual(made('barline', { barline: '1' }, [2, 60, 0], [1, 60, 0]), [14, 1, 60, 2, 1, 0, 0, 0, 0, 3, 7]);
  assert.deepEqual(made('barline', { barline: '9' }, [2, 60, 0]).slice(9), [1, 9]);
});

test('spans go from left to right, or as far as usual after a click', () => {
  assert.deepEqual(made('slur', {}, [1, 60, 9], [1, 40, 8]).slice(0, 6), [5, 1, 40, 8, 9, 60]);
  assert.deepEqual(made('slur', {}, [1, 60, 9]).slice(2, 6), [60, 9, 9, 80]);
  assert.deepEqual(made('line', { style: 'wavy' }, [1, 60, 9], [1, 60, 2]), [4, 1, 60, 2, 9, 60, -1], 'straight down');
  assert.equal(made('hairpin', {}, [1, 60, -4], [1, 90, 3])[3], -4);
});

test('a beam is dragged where it is to be, a stem away from its notes', () => {
  const [, , left, start, end, right, stems] = made('beam', { beams: '2' }, [1, 60, 12], [1, 80, 13]);
  assert.ok(start < 12 && end - start === 1 && left < 60 && right < 80);
  assert.equal(stems, 12);
  assert.equal(made('beam', { stems: 'down' }, [1, 60, 12], [1, 80, 13])[6], 21);
});

test('numbers count on, letters up to Z', () => {
  const number = tool('number');
  number.placed();
  assert.equal(made('number', {}, [1, 5, 14])[4], 2);
  assert.deepEqual([made('number', { kind: 'letter', value: '30' }, [1, 5, 14])[4], made('number', { value: 'x' }, [1, 5, 14])[4]], [1026, 1]);
});

test('keys choose tools and their options', () => {
  const [note, slur] = [tool('note'), tool('slur')];
  assert.deepEqual(toolKey('N', null, tools), { choose: 'note' });
  assert.deepEqual([toolKey('n', note, tools), toolKey('Escape', note, tools), toolKey('v', null, tools)], [{ choose: null }, { choose: null }, { choose: null }]);
  assert.deepEqual(toolKey('5', note, tools), { set: note.groups[0], value: '3' });
  assert.deepEqual([toolKey('.', note, tools)?.value, toolKey('.', slur, tools), toolKey('9', slur, tools), toolKey('Escape', null, tools), toolKey('5', null, tools)], ['1', null, null, null, null]);
});

/** A page of the two staves: P3 is x / 100, on staff 2 from its bottom up. */
const page = {
  facts,
  staves: [five, three],
  editor: {
    placeAt: ({ x, y }) => (y < -1000 ? null : { staff: y < 2500 ? 1 : 2, p3: x / 100, p4: Math.round((y - (y < 2500 ? 0 : 3000)) / 100) }),
    newStaffAt: ({ y }) => ({ staff: 3, p4: y / 100 }),
  },
};

test('previews show what a press would make', () => {
  const head = sketchOf(tool('note'), page, { x: 500, y: 1510 }, null);
  assert.deepEqual([head.look, head.from, head.ledgers], ['head', { x: 500, y: 1500 }, [1300, 1500]]);
  const slur = sketchOf(tool('slur'), page, { x: 900, y: 690 }, { x: 500, y: 800 });
  assert.deepEqual([slur.look, slur.from, slur.to], ['arc-up', { x: 500, y: 800 }, { x: 900, y: 700 }]);
  const bar = sketchOf(tool('barline'), page, { x: 510, y: 3300 }, { x: 500, y: 700 });
  assert.deepEqual([bar.from, bar.to, bar.label], [{ x: 500, y: 300 }, { x: 500, y: 3700 }, 'Single barline · staff 1 to 2']);
  assert.match(sketchOf(tool('note'), page, { x: 0, y: -5000 }, null).label, /No staff here/);
  assert.equal(sketchOf(tool('staff'), page, { x: 0, y: 6000 }, null).lines.length, 5);
});

test('items go where the button came up, spans from where it went down', () => {
  const [down, up] = [{ x: 500, y: 700 }, { x: 900, y: 3400 }];
  assert.deepEqual(endsOf(tool('note'), page, down, up, true), { from: { staff: 2, p3: 9, p4: 4 }, to: null });
  assert.deepEqual(endsOf(tool('slur'), page, down, up, true), { from: { staff: 1, p3: 5, p4: 7 }, to: { staff: 1, p3: 9, p4: 34 } });
  assert.deepEqual(endsOf(tool('slur'), page, down, up, false).to, null);
  assert.equal(endsOf(tool('barline'), page, down, up, true).to.staff, 2);
  assert.equal(endsOf(tool('hairpin'), page, down, up, true).to.p4, 7, 'its height is kept');
  assert.equal(endsOf(tool('slur'), page, { x: 0, y: -5000 }, up, true), null);
  assert.deepEqual(endsOf(tool('staff'), page, down, up, false), { from: { staff: 3, p3: 0, p4: 34 }, to: null });
});

const handle = (kind, x, y, more = {}) => ({ kind, x, y, axis: 'both', turn: 0, label: kind, follows: true, ...more });
const square = [[0, 0], [100, 0], [100, 100], [0, 100]];
const set = decodeHandles(4, JSON.stringify({ frame: square, handles: [handle('scale', 100, 100), handle('scale', 100, 50, { axis: 'x' }), handle('rotate', 50, 100), handle('end', 100, 100)] }));
const plain = { k: 1, ox: 0, oy: 0 };

test('handles under the pointer: the nearest, ends before sizes', () => {
  assert.deepEqual(set.handles.map((h) => h.index), [0, 1, 2, 3]);
  assert.equal(handleAt(set, plain, 1, { x: 101, y: -99 }, 5)?.kind, 'end');
  assert.equal(handleAt(set, plain, 1, { x: 300, y: 0 }, 5), null);
  assert.deepEqual(devicePoint(set.handles[2], plain, 1), { x: 50, y: -124 }, 'the rotation handle stands off the frame');
});

test('a small frame has no side handles', () => {
  assert.equal(visibleHandles(set, plain, 1).length, 4);
  assert.deepEqual(visibleHandles(set, { ...plain, k: 0.3 }, 1).map((h) => h.index), [0, 2, 3]);
  assert.equal(visibleHandles({ ...set, frame: null }, { ...plain, k: 0.3 }, 1).length, 4);
});

test('cursors point along what they resize', () => {
  const [corner, side, rotate, end] = set.handles;
  assert.deepEqual([corner, side, { ...side, turn: 90 }, end].map((h) => cursorFor(h, set)), ['nesw-resize', 'ew-resize', 'ns-resize', 'move']);
  assert.match(cursorFor(rotate, set), /grab$/);
});

// A note (its head's middle at 1050) and a dynamic on staff 1, a dynamic on staff 2, and the dynamic dragged.
const score = {
  staves: [five, three],
  anchors: new Float32Array([1, 1, 1000, 700, 7, 1050, NaN, 9, 1, 3000, -300, -3, 3100, NaN, 9, 2, 5000, 2600, -4, 5100, NaN, 9, 1, 2000, -200, -2, 2050, NaN]),
  boxes: [{ x0: 1000, y0: 650, x1: 1100, y1: 1400 }, { x0: 3000, y0: -350, x1: 3200, y1: -250 }, { x0: 5000, y0: 2550, x1: 5200, y1: 2650 }, { x0: 2000, y0: -250, x1: 2100, y1: -150 }],
};
const everywhere = { x0: -1e5, y0: -1e5, x1: 1e5, y1: 1e5 };
const span = score.boxes[3];
const free = { x: true, y: true };

test('a mark snaps to the level of its like, on other staves too', () => {
  const field = buildField(score, { item: 3, moving: new Set([3]), span }, wantsForMove(9), everywhere);
  const probes = moveProbes(score, 3, span);
  const level = snap(field, probes, { x: 300, y: -95 }, 10, free, span);
  assert.deepEqual(level.travel, { x: 300, y: -100 });
  assert.deepEqual(level.guides.map((g) => g.value).sort((a, b) => a - b), [-350, -300, -250], 'and to its edges with that');
  const other = snap(field, probes, { x: 300, y: -205 }, 10, free, span);
  assert.equal(other.travel.y, -200);
  assert.match(other.guides.map((g) => g.label).join(), /level -4, as on staff 2/);
  assert.equal(snap(field, probes, { x: -995, y: -30 }, 10, free, span).travel.x, -1000, 'its middle under the note head’s');
});

test('nothing near, or an axis held, leaves the travel alone', () => {
  const field = buildField(score, { item: 3, moving: new Set([3]), span }, wantsForMove(9), everywhere);
  const probes = moveProbes(score, 3, span);
  assert.deepEqual(snap(field, probes, { x: 300, y: -145 }, 10, free, span), { travel: { x: 300, y: -145 }, guides: [] });
  assert.deepEqual(snap(field, probes, { x: 300, y: -95 }, 10, { x: true, y: false }, span).travel, { x: 300, y: -95 });
});

test('a line’s end snaps to the level of the other; a staff to even spacing', () => {
  const line = { ...score, anchors: score.anchors.with(21, 4) };
  const ends = wantsForHandle(4, 'end', 'End', [{ x: 0, y: -444 }], 0);
  const field = buildField(line, { item: 3, moving: new Set([3]), span }, ends, everywhere);
  const point = { x: [{ value: 9000, kind: 'point' }], y: [{ value: -450, kind: 'point' }] };
  assert.equal(snap(field, point, { x: 0, y: 0 }, 10, free, span).travel.y, 6);
  assert.deepEqual(wantsForHandle(8, 'adjust', 'Place', [], 5).spacing, { y: 5 });
});

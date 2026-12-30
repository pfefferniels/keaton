// Passages: areas for SCORE's group commands, transposing, copying to staves, picking kinds.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './load.mjs';

const { acrossStaves, copiesTo, INTERVALS, kindsOf, regionLine, regionOf, stavesOf, transposeLines, wholePageAnswer, within } = await load('passage');
const { BETWEEN, BREAK, DIRECTION, FIT, INNER } = await load('stems');
const { commandById } = await load('commands');

/** Items [code, staff, p3], numbered as in a file. */
const items = (...rows) => rows.map(([code, staff, p3], index) => ({ index, code, staff, p3 }));
const page = items([8, 1, 0], [8, 2, 0], [3, 1, 1.5], [1, 1, 20.25], [1, 2, 30], [6, 2, 30], [1, 2, 60]);

test('a region spans its items, and reads as an area is typed', () => {
  assert.deepEqual(regionOf(page.slice(3, 6)), { bottom: 1, top: 2, left: 20.25, right: 30 });
  assert.equal(regionLine(regionOf(page.slice(3, 6))), '1 20.25 30 2');
  assert.equal(regionOf([]), null);
  assert.equal(regionLine(acrossStaves(4, 2)), '2 0 200 4');
  assert.deepEqual(within(page, { bottom: 2, top: 2, left: 10, right: 40 }).map((i) => i.index), [4, 5]);
  assert.deepEqual(stavesOf([...page, ...items([16, 0, 5])]), [1, 2]);
});

test('the whole page answers questions for an area or a system only', () => {
  assert.equal(wholePageAnswer('Enter staff, left position, right position, [upper staff], [codes]', [2, 3, 7]), '2 0 200 7');
  assert.equal(wholePageAnswer('Enter Lowest Staff# of system and how many staves in system - or Draw Box.', [2, 3, 7]), '2 6');
  assert.equal(wholePageAnswer('Enter destination staff, [steps] or [left position, right position]', [1]), null);
  assert.equal(wholePageAnswer('Enter staff, left position', []), null);
});

test('intervals are named to the 30 half steps SCORE transposes by', () => {
  assert.equal(INTERVALS.length, 31);
  assert.deepEqual([0, 2, 12, 14, 24, 30].map((n) => INTERVALS[n].label), ['None', 'Major second', 'Octave', 'Octave + major second', '2 octaves', '2 octaves + tritone']);
});

test('a transposition is TR, its area and its values', () => {
  const how = { half: -3, clef: null, keys: true, stems: false, cue: true };
  assert.deepEqual(transposeLines(acrossStaves(1, 2), how), ['TR', '1 0 200 2', 'half=-3 clef=-1 key=1 stems=0 cue=1']);
  assert.deepEqual(transposeLines(acrossStaves(1, 1), { half: 0, clef: 0, keys: false, stems: false, cue: false })[2], 'half=0 clef=0 key=0 stems=0 cue=0');
  assert.deepEqual(transposeLines(acrossStaves(1, 1), { ...how, half: 0 }), []);
});

test('copies go to every staff asked for, a staff only where there is none', () => {
  assert.deepEqual(copiesTo(within(page, { ...acrossStaves(1, 1) }), [1, 2, 3], page), [
    { items: [2, 3], staff: 2, p3: 1.5 },
    { items: [0, 2, 3], staff: 3, p3: 0 },
  ]);
  // Two staves up by one: what lay on the lower one goes to the upper, which has its lines.
  assert.deepEqual(copiesTo([page[0], page[4]], [2], page), [{ items: [4], staff: 3, p3: 30 }]);
  assert.deepEqual(copiesTo([page[0]], [2], page), []);
  assert.deepEqual(copiesTo([], [2], page), []);
});

test('kinds are counted by code', () => {
  assert.deepEqual(kindsOf(page).map((k) => [k.code, k.items]), [[1, [3, 4, 6]], [3, [2]], [6, [5]], [8, [0, 1]]]);
});

test('the stem buttons send what WinScore’s menu entries send', () => {
  for (const { commands } of [FIT, INNER, BREAK, BETWEEN, DIRECTION]) {
    for (const { id, command, both } of commands) {
      assert.equal(commandById(id)?.command, command);
      if (both) assert.equal(commandById(both.id)?.command, both.command);
    }
  }
});

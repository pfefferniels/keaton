// Texts with their font codes, the clipboard, and what the side panel calls things.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './load.mjs';

const { covers, parseCodes, readLines, retyped, wordAt, writeCodes } = await load('text-edit');
const { fontCodes, splitFont, withFont } = await load('commands');
const { itemsIn, itemsText } = await load('clipboard');
const { keyNames, noteName, pitchLevel, staffPlace } = await load('item-fields');

test('font codes come out of a text and go back in', () => {
  const styled = parseCodes('a_02bc__05d', 0);
  assert.deepEqual(styled, { text: 'abcd', fonts: [0, 2, 2, 105], last: 105 });
  assert.deepEqual(writeCodes(styled, 0), { coded: '_00a_02bc__05d', at: [3, 7, 8, 13, 14] });
  assert.deepEqual(writeCodes({ text: '', fonts: [] }, 3), { coded: '_03', at: [3] });
  assert.equal(parseCodes('_x_1', 0).text, '_x_1', 'no codes');
});

test('typing keeps the fonts of what was there', () => {
  const old = { text: 'abab', fonts: [1, 2, 3, 4] };
  assert.deepEqual(retyped(old, 'abXab', 3, 9), { text: 'abXab', fonts: [1, 2, 9, 3, 4] });
  assert.deepEqual(retyped(old, 'ab', 0, 9), { text: 'ab', fonts: [3, 4] }, 'the first two deleted, as the cursor tells');
  assert.deepEqual(retyped(old, 'ab', 2, 9), { text: 'ab', fonts: [1, 2] });
  assert.deepEqual(retyped(old, '', 0, 9), { text: '', fonts: [] });
  assert.deepEqual(retyped({ text: '', fonts: [] }, 'xy', 2, 9), { text: 'xy', fonts: [9, 9] });
});

test('a double click takes the word there', () => {
  const at = (i) => wordAt("don't stop!", i);
  assert.deepEqual([0, 5, 6, 10, 11].map(at), [[0, 5], [0, 5], [6, 10], [6, 10], [10, 11]]);
  assert.deepEqual(wordAt('', 0), [0, 0]);
});

test('a line of text is hit on its characters, turned or not', () => {
  const [line] = readLines(new Float32Array([4, 0, 0, 1000, 0, 100, 0, 5, 0, 0, 1, 1, 1, 0]), new Map([[4, 'Times-Roman']]));
  assert.deepEqual([line.item, line.font, line.to], [4, 'Times-Roman', { x: 1000, y: 0 }]);
  assert.deepEqual([[500, 40], [500, -20], [500, 200], [1050, 40]].map(([x, y]) => covers(line, { x, y }, 0)), [true, true, false, false]);
  assert.equal(covers(line, { x: 1050, y: 40 }, 60), true);
});

test('fonts are WinScore’s, by number', () => {
  const fonts = fontCodes();
  assert.deepEqual(fonts[1], { code: 1, name: 'Times-Bold' });
  assert.deepEqual(fonts.map((f) => f.code), [...new Set(fonts.map((f) => f.code))].sort((a, b) => a - b));
  assert.deepEqual([withFont('_01abc', 5), withFont('abc', 12), withFont('_01abc', -1)], ['_05abc', '_12abc', '_01abc']);
  assert.deepEqual(splitFont('_1abc'), { font: '', characters: '_1abc' });
});

test('copied items are told from any other text', () => {
  const items = new Uint8Array([0, 255, 7]);
  assert.deepEqual(itemsIn(itemsText(items)), items);
  assert.deepEqual(['hello', 'keaton-items:%%%'].map(itemsIn), [null, null]);
});

test('pitches read as they are named, in the clef in force', () => {
  const bass = { p4: 0, p5: 1 };
  assert.deepEqual([pitchLevel('C4', null), pitchLevel('F#4', null), pitchLevel('Bb3', bass)], [{ level: 1, accidental: 0 }, { level: 4, accidental: 2 }, { level: 12, accidental: 1 }]);
  assert.deepEqual([pitchLevel('C', null), pitchLevel('H4', null)], [null, null]);
  for (const clef of [null, bass]) for (let level = -9; level < 20; level++) assert.deepEqual(pitchLevel(noteName(level, 2, clef), clef), { level, accidental: 2 });
});

test('keys and places have their names', () => {
  assert.deepEqual([-7, 0, 1, 7].map(keyNames), [{ major: 'C♭', minor: 'A♭' }, { major: 'C', minor: 'A' }, { major: 'G', minor: 'E' }, { major: 'C♯', minor: 'A♯' }]);
  assert.deepEqual([3, 7, 11].map(staffPlace), ['bottom line', 'middle line', 'top line']);
});

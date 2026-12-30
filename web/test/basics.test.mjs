// What is remembered, bytes and names of files, the names of pages, and edits counted.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './load.mjs';

const { memoLast, memoEach } = await load('memo');
const { baseName, folderOf, fromBase64, toBase64, withExtension } = await load('files');
const { byName, listed, nextName, savedLine, shownAfterClosing } = await load('pages');
const { createPage } = await load('page');
const { messageOf } = await load('errors');

test('memoLast works again only for other arguments', () => {
  const calls = [];
  const work = memoLast((...args) => calls.push(args));
  assert.deepEqual([work(1, 'a'), work(1, 'a'), work(1, 'b'), work(1, 'a'), work(1), work(NaN), work(NaN)], [1, 1, 2, 3, 4, 5, 5]);
});

test('memoEach works once for each key, whatever the result', () => {
  let calls = 0;
  const work = memoEach(() => void (calls += 1));
  ['a', 'b', 'a', 'b'].forEach((key) => assert.equal(work(key), undefined));
  assert.equal(calls, 2);
});

test('base64 keeps every byte, of long files too', () => {
  const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => (i * 7) % 256);
  assert.deepEqual(fromBase64(` ${toBase64(bytes)}\n`), bytes);
  assert.equal(toBase64(new Uint8Array()), '');
  assert.throws(() => fromBase64('no base64!'));
});

test('paths of either kind come apart', () => {
  assert.deepEqual(['a/b/c.mus', 'C:\\music\\c.mus', 'c.mus'].map(baseName), ['c.mus', 'c.mus', 'c.mus']);
  assert.deepEqual(['a/b/c.mus', 'C:\\music\\c.mus', '/c.mus', 'c.mus', null].map(folderOf), ['a/b', 'C:\\music', '/', null, null]);
  assert.deepEqual([withExtension('page.01.mus', 'svg'), withExtension('page', 'svg')], ['page.01.svg', 'page.svg']);
});

test('names are in the order of their numbers', () => {
  assert.deepEqual(['p10.mus', 'P2.mus', 'p1.mus'].sort(byName), ['p1.mus', 'P2.mus', 'p10.mus']);
});

test('a new page counts on from the name before', () => {
  assert.equal(nextName('sonata01.mus', []), 'sonata02.mus');
  assert.equal(nextName('sonata09.mus', ['SONATA10.MUS', 'sonata11.mus']), 'sonata12.mus');
  assert.equal(nextName('sonata', []), 'sonata2.mus');
  assert.equal(nextName('99.mus', []), '100.mus');
  assert.equal(nextName('a99999999999999999999.mus', ['a100000000000000000000.mus']), 'a100000000000000000001.mus');
});

test('names are listed as in a sentence', () => {
  assert.deepEqual([[], ['a'], ['a', 'b'], ['a', 'b', 'c']].map(listed), ['', 'a', 'a and b', 'a, b and c']);
  assert.equal(savedLine(['a', 'b'], 0), 'Saved a and b');
  assert.equal(savedLine(['a'], 1), 'Saved a; 1 page has unsaved changes still');
  assert.equal(savedLine([], 2), 'Saved nothing; 2 pages have unsaved changes still');
});

test('the page shown stays shown when another closes', () => {
  assert.equal(shownAfterClosing(0, 2, 2), 1);
  assert.equal(shownAfterClosing(2, 0, 2), 0);
  assert.equal(shownAfterClosing(1, 1, 2), 1);
  assert.equal(shownAfterClosing(2, 2, 2), 1, 'the last page gives way to the one before it');
});

test('edits made while a file is written stay unsaved', () => {
  const page = createPage({ save: () => new Uint8Array([1]) }, 'a.mus');
  assert.equal(page.modified, false);
  page.edited();
  const file = page.file();
  assert.equal(page.modified, true);
  page.edited();
  file.saved();
  assert.equal(page.modified, true);
  page.file().saved();
  assert.equal(page.modified, false);
  file.saved();
  assert.equal(page.modified, false, 'an older file written late takes nothing back');
});

test('whatever is thrown has a message', () => {
  assert.deepEqual([new Error('a'), 'b', null].map(messageOf), ['a', 'b', 'null']);
});

// What an assistant sends: the protocol's messages, the tools' arguments, an item's settings, scripts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './load.mjs';

const args = await load('mcp-args');
const { answer, json } = await load('mcp-rpc');
const { readSettings, settingChanges, summary, trimmed } = await load('mcp-settings');
const { stateLine } = await load('mcp-dialog');

test('arguments are taken or named in an error', () => {
  assert.deepEqual([args.num(' 2.5 ', 'x'), args.numOr(7, null, 'x'), args.count(3, undefined, 'x'), args.count(0, -4.7, 'x', 1), args.oneOf(['a', 'b'], null, 'x')], [2.5, 7, 3, 1, 'a']);
  const faulty = { text: [''], num: ['', true, NaN, [], {}, 'x'], list: ['a', {}], record: [[], null, 'a'] };
  for (const [reader, values] of Object.entries(faulty)) for (const value of values) assert.throws(() => args[reader](value, 'here'), /^Error: here must be/, `${reader} ${value}`);
  assert.throws(() => args.count(0, 200, 'staves', 0, 99), /staves must be 99 at most/);
  assert.throws(() => args.oneOf(['a', 'b'], 'c', 'x'), /x must be one of a, b/);
});

test('parameters to set go by number', () => {
  assert.deepEqual(args.parametersFrom({ 5: 20, P6: '1' }, 'set'), [[5, 20], [6, 1]]);
  assert.throws(() => args.parametersFrom({ P1: 2 }, 'set'), /"P1" cannot be set/);
});

const facts = {
  creation: (word) => ({ NOTE: [1, 0, 100, 5, 10, 0, 1], REST: [2, 0, 100, 0, 0, 0, 1], FER: [9, 0, 50, 14, 31, 0.25] })[word]?.slice() ?? null,
  clefAt: () => null,
  middle: () => 7,
};

test('note values go by name or number', () => {
  assert.deepEqual(['quarter', 'Eighth note', 4, '8', undefined].map((v) => args.valueIndex(v)), [3, 4, 3, 4, 3]);
  assert.throws(() => args.valueIndex('long'), /duration "long"/);
});

test('notes are made as they are described', () => {
  const note = (entry) => args.noteFrom(facts, 2, entry, 'notes[0]');
  assert.deepEqual(note({ position: 30, pitch: 'F#4', duration: 8 }), [1, 2, 30, 4, 12, 0, 0.5, 0, 1]);
  assert.deepEqual(note({ position: 30, pitch: 'F#4', accidental: 'none', stem: 'down', dots: 1 }).slice(4), [20, 0, 1.5, 0, 10]);
  assert.deepEqual(note({ position: 30, pitch: 'rest' }).slice(0, 4), [2, 2, 30, 0]);
  const faulty = [{ position: 30 }, { pitch: 'C4' }, { position: 30, pitch: 'C' }, { position: 30, pitch: 'C4', dots: 9 }, { position: 30, pitch: 'C4', stem: 'left' }];
  faulty.forEach((entry) => assert.throws(() => note(entry), /notes\[0\]/));
});

test('items come from a word or from parameters', () => {
  const item = (entry) => args.itemFrom(facts.creation, entry, 'items[0]');
  assert.deepEqual(item({ word: 'fer', staff: 1, position: 60, set: { 8: 90 } }), { params: [9, 1, 60, 14, 31, 0.25, 0, 90], word: 'FER' });
  assert.deepEqual(item({ params: [9, 1, 60, 5] }), { params: [9, 1, 60, 5], word: null });
  [{ word: 'nope', staff: 1 }, { word: 'fer' }, { params: [9, 1] }, {}].forEach((entry) => assert.throws(() => item(entry), /items\[0\]/));
});

test('pages go by number or file, and keep their changes', () => {
  const pages = [{ name: 'A.mus', path: '/x/A.mus', modified: true }, { name: 'b.mus', path: null, modified: false }];
  assert.deepEqual([{ page: 2 }, { file: 'a.MUS' }, { file: '/x/a.mus' }].map((a) => args.pageIndex(pages, a)), [1, 0, 0]);
  [{ page: 3 }, { page: 0 }, {}, { file: 'c' }].forEach((a) => assert.throws(() => args.pageIndex(pages, a)));
  assert.throws(() => args.mayClose(pages, {}), /A\.mus has unsaved changes/);
  args.mayClose(pages, { discard_changes: true });
  args.mayClose(pages.slice(1), {});
});

/** A server with one tool that works, one that fails and one that is off. */
function server() {
  const clients = [];
  const tool = (name, run, enabled) => ({ name, title: name, description: '', inputSchema: {}, run, enabled });
  const tools = [tool('echo', (a) => json(a)), tool('fail', () => { throw new Error('too bad'); }), tool('off', () => json(1), () => false)];
  return { clients, info: { name: 'k', title: 'K', version: '1' }, instructions: '', tools, met: (name) => clients.push(name), off: (t) => `${t.name} is off` };
}

test('requests are answered, notifications are not', async () => {
  const s = server();
  const ask = async (method, params) => (await answer(s, { jsonrpc: '2.0', id: 7, method, params })) ?? null;
  assert.equal((await ask('initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'C' } })).result.protocolVersion, '2025-03-26');
  assert.equal((await ask('initialize', { protocolVersion: '1999' })).result.protocolVersion, '2025-11-25');
  assert.deepEqual(s.clients, ['C']);
  assert.deepEqual((await ask('tools/list')).result.tools.map((t) => t.name), ['echo', 'fail']);
  assert.deepEqual(JSON.parse((await ask('tools/call', { name: 'echo', arguments: { a: 1 } })).result.content[0].text), { a: 1 });
  assert.deepEqual((await ask('tools/call', { name: 'fail' })).result, { content: [{ type: 'text', text: 'too bad' }], isError: true });
  assert.equal((await ask('tools/call', { name: 'off' })).result.content[0].text, 'off is off');
  assert.deepEqual([(await ask('tools/call', { name: 'x' })).error.code, (await ask('nonsense')).error.code], [-32602, -32601]);
  assert.deepEqual([await answer(s, { method: 'notifications/initialized' }), await answer(s, null), await answer(s, 5), await answer(s, { id: 1 })], [null, null, null, null]);
});

const context = { clef: null, symbolName: () => null, exact: () => 0 };
const note = { code: 1, kind: 'note', params: [1, 1, 30, 4, 12, 0, 0.5, 0, 1] };

test('settings are read and written by the panel’s names', () => {
  const settings = readSettings(note, context);
  assert.deepEqual([settings.Pitch, settings.Value, settings.Stem], ['F♯4', 'Eighth', 'Up']);
  assert.equal(summary(1, settings, null), 'F♯4 Eighth');
  assert.equal(summary(16, {}, 'dolce'), 'dolce');
  const after = [...note.params];
  settingChanges(note, context, [['pitch', 'G4'], ['Stem', 'down']]).forEach(([n, v]) => (after[n - 1] = v));
  assert.deepEqual(after.slice(3, 5), [5, 20]);
});

test('settings that are not there, or cannot be so, are refused', () => {
  const wrong = [['Colour of money', 1], ['Pitch', 'H'], ['Stem', 'sideways'], ['Stem', '']];
  wrong.forEach((wanted) => assert.throws(() => settingChanges(note, context, [wanted])));
});

test('parameters are listed without the zeros at the end', () => {
  assert.deepEqual([trimmed([1, 1, 2, 0, 0.1 + 0.2, 0, 0]), trimmed([8, 1, 0, 0, 0])], [[1, 1, 2, 0, 0.3], [8, 1, 0, 0]]);
});

test('the dialog says whether assistants can reach the app', () => {
  const status = { enabled: true, url: 'http://127.0.0.1:1/mcp', error: null };
  assert.deepEqual([status, { ...status, enabled: false }, { ...status, error: 'port taken' }].map(stateLine), ['Listening at http://127.0.0.1:1/mcp', 'Off: assistants cannot reach Keaton.', 'Not available: port taken']);
});

test('what a script returns and logs is plain and short', async () => {
  const { clipped, lineOf, logText, plainData } = await load('mcp-script');
  assert.deepEqual([plainData(undefined), plainData({ a: 1n, b: () => 1 }), plainData([NaN])], [null, { a: 1 }, [null]]);
  assert.throws(() => plainData(Promise.resolve()), /synchronously/);
  const loop = {};
  loop.self = loop;
  assert.deepEqual([logText('a'), logText({ a: 1 }), logText(undefined), logText(loop)], ['a', '{"a":1}', 'undefined', '[object Object]']);
  assert.match(clipped('x'.repeat(100_010)), /10 more characters/);
  const thrown = (code) => {
    try {
      return new Function('score', 'console', code)();
    } catch (err) {
      return lineOf(err);
    }
  };
  assert.deepEqual([thrown('\n\nnull.x'), lineOf(new Error('elsewhere')), lineOf('text')], [3, null, null]);
});

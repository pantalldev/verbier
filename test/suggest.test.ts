import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accept, suggest } from '../server/suggest.ts';

const recording = [{ method: 'GET', path: '/posts' }];
const good = { method: 'GET', path: '/posts?draft=false', why: 'Filters on false' };

test('Claude’s suggestions are read from its answer, without repeats', async () => {
  let brief = '';
  const found = await suggest('.', recording, {
    read: async (_, b) => {
      brief = b;
      return `Here you go:\n${JSON.stringify([good, good, { ...recording[0], why: 'Already recorded' }])}`;
    },
  });
  assert.deepEqual(found, [good]);
  assert.match(brief, /"path":"\/posts"/);
});

test('anything that is not a plain request to the app is dropped', () => {
  const bad = [
    { ...good, path: 'http://example.com/' },
    { ...good, path: '//example.com' },
    { ...good, method: 'CONNECT' },
    { ...good, headers: { a: 'b\r\nc: d' } },
    { ...good, body: {} },
    null,
    'x',
  ];
  assert.deepEqual(accept(JSON.stringify([...bad, good]), recording, 60), [good]);
  assert.throws(() => accept(JSON.stringify(bad), recording, 60), /nothing new/);
  assert.throws(() => accept('Sorry, I can’t.', recording, 60), /wasn’t a list/);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare } from '../server/compare.ts';
import { headline, reach, sent } from '../web/src/plain.ts';

const one = (before: unknown, after: unknown, status = 200) =>
  compare(
    [{ method: 'POST', path: '/quote' }],
    [{ status: 200, body: before }],
    [{ status, body: after }],
    [],
    ['tax', 'shipping', 'total'],
  )[0];

test('each kind of difference is said in words anyone can follow', () => {
  assert.equal(headline(one({ tax: 900, total: 5000 }, { tax: 0, total: 4100 })), 'Tax becomes $0.00');
  assert.equal(
    headline(one({ shipping: 1900, total: 5000 }, { shipping: 3400, total: 6500 })),
    'Shipping and total go up',
  );
  assert.equal(
    headline(one({ shipping: 1900, tax: 100 }, { shipping: 3400, tax: 50 })),
    'Shipping and tax change',
    'mixed directions are not called up or down',
  );
  assert.equal(headline(one({ shipping: 1900 }, { shipping: 3400 })), 'Shipping goes from $19.00 to $34.00');
  assert.equal(headline(one({ a: 1 }, { a: 1, giftLabel: 'x' })), 'Gift label is new');
  assert.equal(headline(one({ a: 1, items: [{ name: 'Mug' }] }, { a: 1 })), 'Items name is missing');
  assert.equal(headline(one({ a: 1 }, { error: 'x' }, 500)), 'Something that works today would crash');
  assert.equal(headline(one({ a: 1 }, { error: 'x' }, 400)), 'Something that works today would be refused');
  assert.equal(
    headline(one('<html><p>Old words</p>', '<html><p>New words</p>')),
    'The page says “New words” instead of “Old words”',
  );
  const page = (words: string, script: string) => `<html><p>${words}</p><script>${script}</script>`;
  assert.equal(
    headline(one(page('Hi', 'a()'), page('Hi', 'b()'))),
    'The page does something different when someone uses it',
  );
  assert.match(
    one(page('Hi', 'a()'), page('Hello', 'b()')).fields[0].after,
    /^Hello\n\(What the page does/,
    'a script change is not hidden by a wording change',
  );
  assert.doesNotMatch(one(page('Hi', 'a()'), page('Hello', 'a()')).fields[0].after, /when used/);
  assert.equal(headline(one({ files: ['a', 'b'] }, { files: ['b', 'a'] })), 'The files come in a different order');
  assert.equal(
    reach(one({ shipping: 1900 }, { shipping: 3400 })),
    'Seen in 1 of 1 test requests. Added up, that is $15.00 more shipping.',
  );
});

test('a request is shown as names and values', () => {
  assert.deepEqual(sent({ items: [{ sku: 'mug', qty: 2 }], country: 'GB' }), [
    ['items', 'sku mug, qty 2'],
    ['country', 'GB'],
  ]);
  assert.deepEqual(sent(undefined), []);
});

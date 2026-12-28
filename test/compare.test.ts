import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare } from '../server/compare.ts';
import type { Reply } from '../server/replay.ts';
import { findRule } from '../server/rule.ts';

const req = (n: number) => ({ method: 'POST', path: '/quote', body: { n } });
const ok = (body: unknown): Reply => ({ status: 200, body });

test('identical replies produce nothing, and ignored fields are ignored', () => {
  assert.deepEqual(compare([req(1)], [ok({ a: 1, createdAt: 1 })], [ok({ a: 1, createdAt: 2 })], ['createdAt']), []);
});

test('finds the threshold that explains a difference', () => {
  const reqs = [1, 2, 3, 4, 5, 6].map(req);
  const [d] = compare(
    reqs,
    reqs.map(() => ok({ tax: 5 })),
    reqs.map((_, i) => ok({ tax: i >= 3 ? 0 : 5 })),
    [],
  );
  assert.equal(d.count, 3);
  assert.equal(d.when, 'n is 4 or more');
  assert.match(d.title, /drops to zero/);
});

test('claims no rule when none fits', () => {
  const reqs = [1, 2, 3, 4].map(req);
  const [d] = compare(
    reqs,
    reqs.map(() => ok({ a: 5 })),
    reqs.map((_, i) => ok({ a: i % 2 ? 6 : 5 })),
    [],
  );
  assert.equal(d.when, null);
});

test('a crash is reported as a crash and listed first', () => {
  const out = compare([req(1), req(2)], [ok({ a: 1 }), ok({ a: 1 })], [ok({ a: 2 }), { status: 500, body: {} }], []);
  assert.equal(out[0].broke, true);
});

test('reading back an order that already differs is not a second difference', () => {
  const reqs = [
    { method: 'POST', path: '/orders', body: { n: 1 } },
    { method: 'GET', path: '/orders/1' },
  ];
  const out = compare(
    reqs,
    [ok({ id: 1, total: 500 }), ok({ id: 1, total: 500 })],
    [ok({ id: 1, total: 900 }), ok({ id: 1, total: 900 })],
    [],
    ['total'],
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].count, 2);
  assert.deepEqual(out[0].fields[0], { field: 'total', before: '$5.00', after: '$9.00' });
});
test('a number that becomes text is shown as such', () => {
  const [d] = compare(
    [{ method: 'GET', path: '/posts/1' }],
    [{ status: 200, body: { id: 1 } }],
    [{ status: 200, body: { id: '1' } }],
    [],
  );
  assert.deepEqual(d.fields, [{ field: 'id', before: '1', after: '"1"' }]);
});
test('two conditions are named only when both are needed and there are enough cases', () => {
  const quote = (country: string, subtotal: number, shipping: number) => ({
    req: { method: 'POST', path: '/quote', body: { country } },
    reply: { status: 200, body: { subtotal, shipping } },
  });
  const cases = [
    ...[14, 14, 20, 28, 30].map((s) => quote('US', s, 7)),
    ...[68, 68, 70, 72, 90, 90].map((s) => quote('US', s, 7)),
    ...[136, 200, 245, 300, 600].map((s) => quote('US', s, 0)),
    ...[68, 70, 14, 90, 300].map((s) => quote('GB', s, 19)),
  ];
  const after = cases.map(({ req, reply }) =>
    req.body.country === 'US' && reply.body.subtotal >= 50 ? { ...reply, body: { ...reply.body, shipping: 0 } } : reply,
  );
  assert.equal(
    compare(
      cases.map((c) => c.req),
      cases.map((c) => c.reply),
      after,
      [],
    )[0].when,
    'country is US and subtotal is from 68 to 90',
  );
  assert.equal(
    compare(
      cases.slice(0, 14).map((c) => c.req),
      cases.slice(0, 14).map((c) => c.reply),
      after.slice(0, 14),
      [],
    )[0].when,
    null,
    'too few to be sure',
  );
});

test('of two patterns that both fit, the one with more evidence behind it is named', () => {
  const row = (sku: string, country: string, subtotal: number) =>
    new Map<string, unknown>([
      ['request.items.0.sku', sku],
      ['request.country', country],
      ['result.subtotal', subtotal],
    ]);
  const hit = Array.from({ length: 6 }, () => row('lamp', 'US', 68));
  const lamps = Array.from({ length: 6 }, () => row('lamp', 'GB', 136)),
    others = [...[14, 14, 28, 28, 245, 245, 619, 619].map((s) => row('mug', 'US', s)), row('lamp', 'US', 136)];
  assert.equal(findRule(hit, [...lamps, ...others]), 'country is US and subtotal is 68');
});

test('a list in a new order is one difference, not one for every field', () => {
  const [d] = compare(
    [{ method: 'GET', path: '/' }],
    [
      {
        status: 200,
        body: {
          files: [
            { base: 'a/', type: 'dir', size: 1 },
            { base: 'b.txt', type: 'file' },
            { base: 'c/', type: 'dir' },
          ],
        },
      },
    ],
    [
      {
        status: 200,
        body: {
          files: [
            { base: 'b.txt', type: 'file' },
            { base: 'c/', type: 'dir' },
            { base: 'a/', type: 'dir', size: 1 },
          ],
        },
      },
    ],
    [],
  );
  assert.deepEqual(d.fields, [{ field: 'files order', before: 'a/, b.txt, c/', after: 'b.txt, c/, a/' }]);
  assert.equal(d.serious, false);
  const swapped = compare(
    [{ method: 'GET', path: '/' }],
    [
      {
        status: 200,
        body: [
          { id: 1, n: 5 },
          { id: 2, n: 6 },
        ],
      },
    ],
    [
      {
        status: 200,
        body: [
          { id: 2, n: 0 },
          { id: 1, n: 5 },
        ],
      },
    ],
    [],
  )[0];
  assert.deepEqual(
    swapped.fields.map((f) => [f.field, f.after]),
    [
      ['list order', '2, 1'],
      ['1.n', '0'],
    ],
    'a change inside a moved item is still seen, on the right item',
  );
  assert.equal(swapped.serious, true);
});

test('a page in a new order is noticed, and a whole page is never used as a pattern', () => {
  const page = (...items: string[]) => `<html><ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul></html>`;
  const go = (b: string, a: string) =>
    compare([{ method: 'GET', path: '/' }], [{ status: 200, body: b }], [{ status: 200, body: a }], [])[0];
  assert.equal(go(page('a', 'b'), page('b', 'a')).title, 'The page is in a different order');
  assert.match(go(page('a', 'b', '9 B'), page('b', 'a')).fields[0].after, /The rest is in a different order/);
  assert.doesNotMatch(go(page('a', 'b', '9 B'), page('a', 'b')).fields[0].after, /order/);
  const long = 'x'.repeat(300),
    hit = Array.from({ length: 5 }, () => new Map([['result', long]])),
    miss = Array.from({ length: 5 }, () => new Map([['result', 'y']]));
  assert.equal(findRule(hit, miss), null);
});

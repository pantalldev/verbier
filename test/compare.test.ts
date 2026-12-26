import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare, type Reply } from '../server/compare.ts';

const req = (n: number) => ({ method: 'POST', path: '/quote', body: { n } });
const ok = (body: unknown): Reply => ({ status: 200, body });

test('identical replies produce nothing, and ignored fields are ignored', () => {
  assert.deepEqual(compare([req(1)], [ok({ a: 1, createdAt: 1 })], [ok({ a: 1, createdAt: 2 })], ['createdAt']), []);
});

test('finds the threshold that explains a difference', () => {
  const reqs = [1, 2, 3, 4, 5, 6].map(req);
  const [d] = compare(reqs, reqs.map(() => ok({ tax: 5 })), reqs.map((_, i) => ok({ tax: i >= 3 ? 0 : 5 })), []);
  assert.equal(d.count, 3);
  assert.equal(d.when, 'n is 4 or more');
  assert.match(d.title, /drops to zero/);
});

test('claims no rule when none fits', () => {
  const reqs = [1, 2, 3, 4].map(req);
  const [d] = compare(reqs, reqs.map(() => ok({ a: 5 })), reqs.map((_, i) => ok({ a: i % 2 ? 6 : 5 })), []);
  assert.equal(d.when, null);
});

test('a crash is reported as a crash and listed first', () => {
  const out = compare([req(1), req(2)], [ok({ a: 1 }), ok({ a: 1 })], [ok({ a: 2 }), { status: 500, body: {} }], []);
  assert.equal(out[0].broke, true);
});

test('reading back an order that already differs is not a second difference', () => {
  const reqs = [{ method: 'POST', path: '/orders', body: { n: 1 } }, { method: 'GET', path: '/orders/1' }];
  const out = compare(reqs, [ok({ id: 1, total: 500 }), ok({ id: 1, total: 500 })], [ok({ id: 1, total: 900 }), ok({ id: 1, total: 900 })], [], ['total']);
  assert.equal(out.length, 1);
  assert.equal(out[0].count, 2);
  assert.deepEqual(out[0].fields[0], { field: 'total', before: '$5.00', after: '$9.00' });
});
test('a number that becomes text is shown as such', () => {
  const [d] = compare([{ method: 'GET', path: '/posts/1' }], [{ status: 200, body: { id: 1 } }], [{ status: 200, body: { id: '1' } }], []);
  assert.deepEqual(d.fields, [{ field: 'id', before: '1', after: '"1"' }]);
});

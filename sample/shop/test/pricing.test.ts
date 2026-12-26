import assert from 'node:assert/strict';
import { test } from 'node:test';
import { price } from '../src/pricing.ts';

test('adds shipping and tax', () => {
  assert.deepEqual(price({ items: [{ sku: 'mug', qty: 2 }], country: 'US' }), {
    subtotal: 2800, shipping: 700, tax: 224, total: 3724,
  });
});

test('ships free in the US from $100', () => {
  assert.equal(price({ items: [{ sku: 'chair', qty: 1 }], country: 'US' }).shipping, 0);
});

test('rejects unknown products', () => {
  assert.throws(() => price({ items: [{ sku: 'boat', qty: 1 }], country: 'US' }), RangeError);
});

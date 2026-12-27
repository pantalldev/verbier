import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blockers } from '../server/gates.ts';
import { aim } from '../server/suggest.ts';
import { sample, setup } from './help.ts';

const quote = (body: object, why: string) => ({ method: 'POST', path: '/quote', body: { items: [{ sku: 'mug', qty: 1 }], ...body }, why });

test('requests written for a change find a crash before it is released', async (t) => {
  let brief = '';
  const { engine } = await setup(t, sample('uk-remote-shipping'), 20, undefined, undefined, async (_f, b) => { brief = b; return JSON.stringify([quote({ country: 'GB' }, 'A UK order without a postcode')]); });
  assert.ok(!engine.change('uk-remote-shipping').report!.differences.some((d) => d.broke), 'the recording alone misses it');
  engine.harder('uk-remote-shipping');
  assert.throws(() => engine.harder('uk-remote-shipping'), /already/);
  await engine.settled();
  const c = engine.change('uk-remote-shipping'), crash = c.report!.differences.find((d) => d.broke)!;
  assert.match(brief, /The change:[\s\S]*\+.*postcode/);
  assert.deepEqual([c.status, c.aiming, c.report!.aimed, crash.aim, crash.serious, crash.learned], ['ready', undefined, 1, 'A UK order without a postcode', true, false]);
  assert.throws(() => engine.decide(c.id, crash.key, 'expected'), /Say why/);
});

test('when Claude can’t write any, the earlier result stands', async (t) => {
  const { engine } = await setup(t, sample('faster-product-lookup'));
  engine.harder('faster-product-lookup');
  await engine.settled();
  const c = engine.change('faster-product-lookup');
  assert.deepEqual([c.status, c.aiming, c.report!.aimed], ['ready', undefined, 0]);
  assert.match(engine.snapshot().events[0].text, /could not write tests/);
});

test('a request that already fails today does not count against undoing', async (t) => {
  const { engine } = await setup(t, sample('faster-product-lookup'), 20, undefined, undefined, async () => JSON.stringify([{ method: 'POST', path: '/quote', body: 'null', why: 'An empty order' }]));
  engine.harder('faster-product-lookup');
  await engine.settled();
  const r = engine.change('faster-product-lookup').report!;
  assert.deepEqual([r.aimed, r.undo.safe, r.differences.length], [1, true, 0]);
});

test('a very long change is cut, and says so', async () => {
  let brief = '';
  await aim('.', 'x'.repeat(200_000), [], { read: async (_f, b) => { brief = b; return JSON.stringify([quote({}, 'x')]); } });
  assert.ok(brief.length < 160_000 && brief.includes('The rest is cut'));
});

test('edges are tested by themselves after the review, once for each version, and nothing is released meanwhile', async (t) => {
  let asked = 0;
  const { engine } = await setup(t, sample('uk-remote-shipping'), 20, undefined, undefined, async () => { asked++; return JSON.stringify([quote({ country: 'GB' }, 'A UK order without a postcode')]); }, { edges: true });
  await engine.settled();
  const c = engine.change('uk-remote-shipping');
  assert.deepEqual([c.status, c.aiming, c.report!.aimed, c.report!.differences.some((d) => d.broke), asked], ['ready', undefined, 1, true, 1]);
  engine.recheck(c.id);
  await engine.settled();
  assert.equal(asked, 1, 'the same code isn’t read twice');
  const settings = { staging: [], prod: [] }, stops = (aiming: boolean) => blockers({ ...c, aiming }, settings, undefined).some((b) => b.kind === 'edges' && b.gate === 'prod');
  assert.deepEqual([stops(true), stops(false)], [true, false]);
});

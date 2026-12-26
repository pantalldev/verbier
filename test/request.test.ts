import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { sample, setup, until } from './help.ts';

const edit = (folder: string, file: string, from: string, to: string) => writeFileSync(join(folder, file), readFileSync(join(folder, file), 'utf8').replace(from, to));

test('a request in plain words becomes a checked change', async (t) => {
  let asked = '', job = '';
  const { engine } = await setup(t, [], 20, async (folder, brief, _p, _s, kind) => {
    [asked, job] = [brief, kind];
    edit(folder, 'src/shipping.ts', ': 700', ': 900');
    edit(folder, 'test/pricing.test.ts', 'shipping: 700, tax: 224, total: 3724', 'shipping: 900, tax: 224, total: 3924');
    return 'Shipping in the US now costs $9.';
  });
  assert.throws(() => engine.ask('nothing', 'x'), /no change/);
  await assert.rejects(engine.request('hi'), /little more/);
  const id = await engine.request('Raise US shipping to $9. It has cost us more since May.');
  assert.equal(id, 'raise-us-shipping-to-9');
  await engine.settled();
  const c = engine.change(id);
  assert.equal(job, 'request');
  assert.match(asked, /cost us more since May/);
  assert.deepEqual([c.title, c.status, c.wrote, c.author], ['Raise US shipping to $9', 'ready', 'Shipping in the US now costs $9.', 'Claude']);
  assert.ok(c.report!.differences.length > 0);
  assert.equal(await engine.request('Raise US shipping to $9'), 'raise-us-shipping-to-9-2', 'the same words twice make a second change');
  await engine.settled();
});

test('when Claude needs to know more, its question reaches the person', async (t) => {
  let brief = '';
  const { engine } = await setup(t, [], 20, async (_f, b) => { brief = b; return 'Which country should be cheaper?'; });
  const id = await engine.request('Make shipping cheaper please');
  await engine.settled();
  assert.deepEqual([engine.change(id).status, engine.change(id).problem], ['sent_back', 'Which country should be cheaper?']);
  engine.fix(id, 'Germany');
  await engine.settled();
  assert.match(brief, /Make shipping cheaper please[\s\S]*Which country[\s\S]*Germany/);
});

test('a change can be tried next to the live version, on data that is thrown away', async (t) => {
  const { engine } = await setup(t, sample('discount-codes'));
  await engine.tryOut('discount-codes');
  const { before, after } = engine.snapshot().trials['discount-codes'];
  const body = JSON.stringify({ items: [{ sku: 'mug', qty: 1 }], country: 'US', code: 'SAVE10' });
  const total = async (port: number) => (await (await fetch(`http://127.0.0.1:${port}/quote`, { method: 'POST', body })).json() as { total: number }).total;
  assert.ok((await total(after)) < (await total(before)));
  await engine.stopTrial('discount-codes');
  assert.deepEqual(engine.snapshot().trials, {});
  await assert.rejects(fetch(`http://127.0.0.1:${after}/`));
});

test('questions are answered from the findings, and a failure is shown as one', async (t) => {
  let brief = '';
  const { engine } = await setup(t, sample('discount-codes'), 20, undefined, async (_f, b) => { brief = b; if (b.includes('break')) throw new Error('No answer today.'); return ' Yes. '; });
  engine.ask('discount-codes', 'Do big orders still pay tax?');
  assert.throws(() => engine.ask('discount-codes', 'And small ones?'), /still answering/);
  await engine.settled();
  assert.match(brief, /tax drops to zero[\s\S]*Do big orders still pay tax\?/);
  assert.equal(engine.answers('discount-codes')[0].answer, 'Yes.');
  engine.ask('discount-codes', 'What could break?');
  await until('the answer', () => !!engine.answers('discount-codes')[1].answer);
  assert.deepEqual([engine.answers('discount-codes')[1].failed, engine.change('discount-codes').status], [true, 'ready']);
});

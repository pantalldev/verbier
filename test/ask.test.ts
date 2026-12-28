import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sample, setup, until } from './help.ts';

test('a change can be tried next to the live version, on data that is thrown away', async (t) => {
  const { engine } = await setup(t, sample('discount-codes'));
  await engine.tryOut('discount-codes');
  const { before, after } = engine.snapshot().trials['discount-codes'];
  const body = JSON.stringify({ items: [{ sku: 'mug', qty: 1 }], country: 'US', code: 'SAVE10' });
  const total = async (port: number) =>
    ((await (await fetch(`http://127.0.0.1:${port}/quote`, { method: 'POST', body })).json()) as { total: number })
      .total;
  assert.ok((await total(after)) < (await total(before)));
  await engine.stopTrial('discount-codes');
  assert.deepEqual(engine.snapshot().trials, {});
  await assert.rejects(fetch(`http://127.0.0.1:${after}/`));
});

test('questions are answered from the findings, and a failure is shown as one', async (t) => {
  let brief = '';
  const { engine } = await setup(t, sample('discount-codes'), 20, undefined, async (_f, b) => {
    brief = b;
    if (b.includes('break')) throw new Error('No answer today.');
    return ' Yes. ';
  });
  engine.ask('discount-codes', 'Do big orders still pay tax?');
  assert.throws(() => engine.ask('discount-codes', 'And small ones?'), /still answering/);
  await engine.settled();
  assert.match(brief, /tax drops to zero[\s\S]*Do big orders still pay tax\?/);
  assert.equal(engine.answers('discount-codes')[0].answer, 'Yes.');
  engine.ask('discount-codes', 'What could break?');
  await until('the answer', () => !!engine.answers('discount-codes')[1].answer);
  assert.deepEqual(
    [engine.answers('discount-codes')[1].failed, engine.change('discount-codes').status],
    [true, 'ready'],
  );
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { changes } from '../sample/changes.ts';
import { applyChange } from '../server/seed.ts';
import { sample, setup } from './help.ts';

test('each sample change is judged on what it actually does', async (t) => {
  const { engine } = await setup(t, changes);
  const get = (id: string) => { const c = engine.change(id); return { ...c, r: c.report!, kinds: engine.blockers(c).map((b) => b.kind) }; };

  const words = get('home-page-wording');
  assert.equal(words.risk, 'low');
  assert.deepEqual(words.kinds, ['staging']);

  const lookup = get('faster-product-lookup');
  assert.equal(lookup.r.same, 200);
  assert.deepEqual(lookup.kinds, ['staging']);

  const discount = get('discount-codes');
  assert.equal(discount.risk, 'high');
  assert.ok(discount.kinds.includes('decide'));
  const tax = discount.r.differences.find((d) => d.title.includes('drops to zero'))!;
  assert.match(tax.when!, /^subtotal is/);

  const gift = get('gift-wrapping');
  assert.ok(gift.kinds.includes('setting'));
  assert.ok(gift.r.untested.some((u) => u.file === 'src/gift.ts'), 'gift code never ran in the replay');

  const rename = get('clearer-order-totals');
  assert.equal(rename.risk, 'irreversible');
  assert.ok(rename.kinds.includes('undo'));

  // This one gets past review. The rollout is what catches it.
  const uk = get('uk-remote-shipping');
  assert.ok(uk.r.undo.safe);
  assert.ok(!uk.r.differences.some((d) => d.broke));
});

test('failing tests, and code that won’t start, stop in dev', async (t) => {
  const { engine, data } = await setup(t, [
    { branch: 'bad-tests', title: 'Bad', says: '', edits: [{ file: 'src/pricing.ts', find: 'US: 0.08', put: 'US: 0.09' }] },
    { branch: 'no-start', title: 'No start', says: '', edits: [{ file: 'src/server.ts', find: 'const db = open(', put: "throw new Error('boom');\nconst db = open(" }] },
  ]);
  assert.match(engine.change('bad-tests').problem!, /tests fail/);
  assert.match(engine.change('no-start').problem!, /would not start/);
  await assert.rejects(engine.toStaging('bad-tests'));
  const running = execFileSync('pgrep', ['-f', join(data, 'builds')], { encoding: 'utf8' }).trim().split('\n');
  assert.equal(running.length, 2, 'only prod and staging are left running');
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { changes } from '../sample/changes.ts';
import { applyChange } from '../server/seed.ts';
import { sample, setup } from './help.ts';

test('gates hold: no skipping staging, decisions or settings', async (t) => {
  const { engine } = await setup(t, sample('discount-codes', 'gift-wrapping'));
  await assert.rejects(engine.ship('discount-codes'), /decision/);
  for (const d of engine.change('discount-codes').report!.differences) engine.decide('discount-codes', d.key, 'expected', 'Checked by the test');
  await assert.rejects(engine.ship('discount-codes'), /staging first/);
  await engine.toStaging('gift-wrapping');
  await assert.rejects(engine.ship('gift-wrapping'), /GIFT_PARTNER_KEY/);
  engine.setSetting('prod', 'GIFT_PARTNER_KEY', 'super-secret-value');
  assert.ok(!JSON.stringify(engine.snapshot()).includes('super-secret-value'), 'values are never sent to the page');
  await engine.ship('gift-wrapping');
  assert.throws(() => engine.setSetting('prod', 'NODE_OPTIONS', 'x'), /allowed/);
});

test('a serious difference can’t be waved through without a reason', async (t) => {
  const { engine } = await setup(t, sample('discount-codes'));
  const [tax, discount] = engine.change('discount-codes').report!.differences;
  assert.ok(tax.serious && !discount.serious);
  assert.match(tax.impact.find((i) => i.field === 'tax')!.change, /less$/);
  assert.throws(() => engine.decide('discount-codes', tax.key, 'expected'), /Say why/);
  engine.decide('discount-codes', discount.key, 'expected');
});

test('a change that rewrites its own tests is called out', async (t) => {
  const { engine } = await setup(t, [{ branch: 'quiet', title: 'Quiet', says: '', edits: [{ file: 'test/pricing.test.ts', find: "test('rejects unknown", put: "test('refuses unknown" }] }, ...sample('discount-codes')]);
  assert.deepEqual(engine.change('quiet').report!.testsEdited, ['test/pricing.test.ts']);
  assert.equal(engine.change('quiet').risk, 'high');
  assert.deepEqual(engine.change('discount-codes').report!.testsEdited, [], 'adding tests is fine');
});

test('a package altered after testing is refused', async (t) => {
  const { engine, data } = await setup(t, sample('home-page-wording'));
  const file = join(data, 'builds', engine.change('home-page-wording').report!.sha, 'src/copy.ts');
  chmodSync(file, 0o644);
  writeFileSync(file, readFileSync(file, 'utf8') + '\n// changed later');
  await assert.rejects(engine.toStaging('home-page-wording'), /not the one that was tested/);
});

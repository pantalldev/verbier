import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { changes } from '../sample/changes.ts';
import { applyChange } from '../server/seed.ts';
import { sample, setup } from './help.ts';

test('sending back writes a useful brief, and a new version is checked by itself', async (t) => {
  const { engine, repo } = await setup(t, sample('discount-codes'));
  engine.sendBack('discount-codes', 'Large orders still need tax.');
  assert.match(engine.change('discount-codes').note!, /Large orders still need tax[\s\S]*drops to zero/);
  const [change] = sample('discount-codes');
  const fixed = change.edits.map((e) => ({ ...e, put: e.put.replace('taxable > 100000 ? 0 : ', '') }));
  await applyChange(repo, { ...change, edits: fixed });
  await engine.scan();
  await engine.settled();
  assert.equal(engine.change('discount-codes').status, 'ready');
  assert.ok(!engine.change('discount-codes').report!.differences.some((d) => d.title.includes('zero')));
});

test('Claude’s fix goes through every check again, and a failed fix is reported', async (t) => {
  let works = false, brief = '';
  const { engine } = await setup(t, sample('discount-codes'), 20, async (folder, text) => {
    brief = text;
    if (!works) throw new Error('out of ideas');
    const file = join(folder, 'src/pricing.ts');
    writeFileSync(file, readFileSync(file, 'utf8').replace('taxable > 100000 ? 0 : ', ''));
  });
  engine.fix('discount-codes', 'Large orders need tax.');
  await engine.settled();
  assert.equal(engine.change('discount-codes').status, 'sent_back');
  assert.match(engine.snapshot().events.map((e) => e.text).join(), /out of ideas/);
  works = true;
  engine.fix('discount-codes', 'Large orders need tax.');
  await engine.settled();
  assert.match(brief, /Large orders need tax[\s\S]*drops to zero/);
  const c = engine.change('discount-codes');
  assert.equal(c.status, 'ready');
  assert.equal(c.attempts, 2);
  assert.ok(!c.report!.differences.some((d) => d.serious));
});

test('an approval covers only what the person saw', async (t) => {
  const { engine } = await setup(t, sample('uk-remote-shipping'), 20, async (folder) => {
    const file = join(folder, 'src/shipping.ts');
    writeFileSync(file, readFileSync(file, 'utf8').replace('3400', '9900'));
    const checks = join(folder, 'test/pricing.test.ts');
    writeFileSync(checks, readFileSync(checks, 'utf8').replace('3400', '9900'));
  });
  const id = 'uk-remote-shipping';
  const { key } = engine.change(id).report!.differences[0];
  engine.decide(id, key, 'expected');
  engine.recheck(id);
  await engine.settled();
  assert.equal(engine.change(id).decisions[key]?.verdict, 'expected', 'still stands when nothing changed');
  engine.fix(id, '');
  await engine.settled();
  assert.equal(engine.change(id).report!.differences[0].key, key);
  assert.deepEqual(engine.change(id).decisions, {}, 'the price changed, so the approval is gone');
});

test('a change that clashes with a live one can be joined with it', async (t) => {
  let brief = '';
  const { engine } = await setup(t, [...sample('uk-remote-shipping'), ...sample('discount-codes')], 1, async (folder, text) => {
    brief = text;
    for (const f of /markers: (.*?)\. Join/.exec(text)?.[1].split(', ') ?? []) {
      const file = join(folder, f);
      const both = readFileSync(file, 'utf8').replace(/^(<{7}|={7}|>{7}).*\n/gm, '');
      // The stand-in keeps the discounted tax line and gives it the postcode too.
      writeFileSync(file, both);
    }
  });
  const { says } = engine.change('discount-codes');
  for (const d of engine.change('uk-remote-shipping').report!.differences) engine.decide('uk-remote-shipping', d.key, 'expected');
  await engine.toStaging('uk-remote-shipping');
  await engine.ship('uk-remote-shipping');
  for (let i = 0; i < 400 && engine.change('uk-remote-shipping').status !== 'live'; i++) {
    await fetch(`http://127.0.0.1:${engine.ports.prod}/products`).then((r) => r.text());
    await new Promise((r) => setTimeout(r, 10));
  }
  await engine.settled();
  assert.match(engine.change('discount-codes').problem!, /clashes/);
  engine.fix('discount-codes', '');
  await engine.settled();
  assert.match(brief, /holds? both sides/);
  assert.equal(engine.change('discount-codes').says, says, 'the original promise is kept');
  assert.doesNotMatch(engine.change('discount-codes').problem ?? '', /clashes/);
});

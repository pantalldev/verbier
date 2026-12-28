import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { demo, type Demo } from '../web/src/demo.ts';
import { guide, STORY } from '../web/src/guide.ts';
import type { State } from '../web/src/live.ts';

const file = new URL('../web/public/demo.json', import.meta.url);
const skip = !existsSync(file) && 'no recording yet';
const text = skip ? '' : readFileSync(file, 'utf8');

async function open() {
  globalThis.fetch = async () => new Response(text);
  const b = demo('demo.json');
  let state!: State;
  await new Promise<void>((done) =>
    b.watch(
      'corner-shop',
      (s) => {
        state = s;
        done();
      },
      () => {},
    ),
  );
  const at = (id: string) => state.changes.find((c) => c.id === id)!;
  return { b, at, state: () => state, act: (path: string, body?: unknown) => b.post(`corner-shop/${path}`, body) };
}

test('the public recording holds nothing from this computer', { skip }, () => {
  assert.doesNotMatch(text, /\/Users\/|\/private\/|\/var\/folders|@gmail|back-office/i);
});

test('the public demo enforces the same rules as the real thing', { skip }, async () => {
  const { act, at, state } = await open();
  await assert.rejects(act('change/discount-codes/ship'), /decision|staging/);
  const serious = at('discount-codes').report!.differences.find((d) => d.serious)!;
  await assert.rejects(act('change/discount-codes/decide', { key: serious.key, verdict: 'expected' }), /Say why/);
  await act('change/clearer-order-totals/staging');
  await assert.rejects(act('change/clearer-order-totals/ship'), /can’t be rolled back/);
  await act('change/gift-wrapping/staging');
  await assert.rejects(act('change/gift-wrapping/ship'), /Production is missing/);
  await act('setting', { env: 'prod', key: at('gift-wrapping').report!.settings[0], value: 'secret-value' });
  assert.ok(!at('gift-wrapping').blockers.some((b) => b.kind === 'setting'));
  assert.doesNotMatch(JSON.stringify(state()), /secret-value/);
  await assert.rejects(act('undo'), /nothing to undo/);
  const hole = at('product-photos').review!.findings.find((f) => f.serious)!;
  assert.equal(hole.proof, 'shown', 'the planted hole is found and proved');
  await assert.rejects(act('change/product-photos/decide', { key: hole.key, verdict: 'expected' }), /Say why/);
});

test('every recorded version has what its page needs', { skip }, async () => {
  const d: Demo = JSON.parse(text);
  for (const id of ['discount-codes', 'clearer-order-totals', 'uk-remote-shipping', 'product-photos'])
    assert.equal(d.versions[id].length, 2, `${id} has a fix`);
  for (const [id, list] of Object.entries(d.versions))
    for (const [n, v] of list.entries()) {
      assert.equal(v.change.review!.state, 'done', `${id} ${n} review`);
      assert.equal(v.answers.length, 3, `${id} ${n} answers`);
      assert.ok(v.code.includes('diff --git'), `${id} ${n} code`);
      assert.equal(!!v.rollout, v.change.report!.undo.safe, `${id} ${n} rollout`);
      if (!n && d.state.changes.some((c) => c.id === id))
        assert.ok(v.harder!.change.report!.aimed! > 0 && v.harder!.answers.length === 3, `${id} tested harder`);
      if (n || !d.state.changes.some((c) => c.id === id))
        assert.equal(v.writing!.at(-1)!.status, 'ready', `${id} ${n} writing`);
    }
  assert.ok(
    d.versions['uk-remote-shipping'][0].harder!.change.report!.differences.some((x) => x.broke),
    'the crash is found before release',
  );
  assert.equal(d.versions['uk-remote-shipping'][0].rollout!.at(-1)!.status, 'undone');
  assert.equal(d.versions['uk-remote-shipping'][1].rollout!.at(-1)!.status, 'live');
  const { b } = await open();
  for (const id of Object.keys(d.versions))
    if (d.state.changes.some((c) => c.id === id))
      for (const side of ['before', 'after'] as const) assert.match(b.trial!(id, side), /<html[^>]*><script>/);
});

test('approvals made while recording are never shown as the visitor’s', { skip }, async (t) => {
  const { act, at } = await open();
  t.mock.method(globalThis, 'setTimeout', (f: () => void) => setImmediate(f)); // play it back at once
  await act('change/discount-codes/fix', { note: '' });
  for (let i = 0; i < 5000 && at('discount-codes').status !== 'ready'; i++) await new Promise((r) => setImmediate(r));
  assert.equal(at('discount-codes').status, 'ready');
  assert.deepEqual(at('discount-codes').decisions, {});
});

test('the guide leads from the problem to a finished release', { skip }, async (t) => {
  const { act, at, state } = await open();
  t.mock.method(globalThis, 'setTimeout', (f: () => void) => setImmediate(f)); // play it back at once
  const steps: number[] = [];
  const note = () => {
    const { step } = guide(state())!;
    if (steps.at(-1) !== step) steps.push(step);
  };
  const until = async (status: string) => {
    for (let i = 0; i < 20_000 && (at(STORY).status !== status || !at(STORY).report); i++) {
      note();
      await new Promise((r) => setImmediate(r));
    }
    assert.equal(at(STORY).status, status);
    note();
  };
  note();
  assert.match(guide(state())!.next, /Ask Claude to fix it/);
  await act(`change/${STORY}/fix`, { note: '' });
  await until('ready');
  assert.match(guide(state())!.next, /What’s different/);
  for (const d of at(STORY).report!.differences)
    await act(`change/${STORY}/decide`, { key: d.key, verdict: 'expected' });
  note();
  assert.match(guide(state())!.next, /Put on staging/);
  await act(`change/${STORY}/staging`);
  note();
  assert.match(guide(state())!.next, /Release to customers/);
  await act(`change/${STORY}/ship`);
  await until('live');
  assert.deepEqual(steps, [1, 2, 3, 4, 5]);
});

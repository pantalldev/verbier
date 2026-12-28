import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Engine } from '../server/engine.ts';
import { applyChange } from '../server/seed.ts';
import { Traffic } from '../server/traffic.ts';
import { sample, setup, until } from './help.ts';

async function toProd(engine: Engine, id: string) {
  for (const d of engine.change(id).report!.differences) engine.decide(id, d.key, 'expected', 'Checked by the test');
  await engine.toStaging(id);
  await engine.ship(id);
}

/** Steady visitors who remember every answer they got. */
function visitors(engine: Engine) {
  const traffic = new Traffic(() => engine.ports.prod);
  const seen: number[] = [];
  let on = true;
  const loops = Array.from({ length: 6 }, async () => {
    while (on) seen.push((await traffic.visit()).status);
  });
  return {
    seen,
    stop: async () => {
      on = false;
      await Promise.all(loops);
    },
  };
}

test('a healthy change reaches everyone without one failed request, and can be undone', async (t) => {
  const { engine } = await setup(t, sample('home-page-wording', 'faster-product-lookup'));
  const people = visitors(engine);
  try {
    await toProd(engine, 'home-page-wording');
    await until('live', () => engine.change('home-page-wording').status === 'live');
    await engine.settled();
    assert.equal(
      engine.change('faster-product-lookup').report!.baseSha,
      engine.env('prod').live.sha,
      'the other change was re-checked on top of the new prod',
    );
    const page = () => fetch(`http://127.0.0.1:${engine.ports.prod}/`).then((r) => r.text());
    assert.match(await page(), /at your door/);
    await engine.undo();
    assert.match(await page(), /sent quickly/);
  } finally {
    await people.stop();
  }
  assert.ok(people.seen.length > 200);
  assert.deepEqual(
    people.seen.filter((s) => s >= 500 || s === 0),
    [],
  );
});

test('a change that fails for real visitors undoes itself', async (t) => {
  const { engine, repo } = await setup(t, sample('uk-remote-shipping'));
  const before = engine.env('prod').live.sha;
  const people = visitors(engine);
  try {
    await toProd(engine, 'uk-remote-shipping');
    await until('undone', () => engine.change('uk-remote-shipping').status === 'undone');
  } finally {
    await people.stop();
  }
  assert.equal(engine.env('prod').live.sha, before);
  assert.equal(engine.env('prod').rollout, null);
  await assert.rejects(engine.ship('uk-remote-shipping'));

  // The crash is remembered: the same mistake on another branch is now caught before it ships.
  assert.ok(engine.lessons().length > 0);
  await applyChange(repo, { ...sample('uk-remote-shipping')[0], branch: 'uk-again' });
  await engine.scan();
  await engine.settled();
  const again = engine.change('uk-again').report!.differences.find((d) => d.broke)!;
  assert.ok(again.learned && again.serious);
});

test('a version that dies mid-rollout is undone', async (t) => {
  const { engine } = await setup(t, sample('home-page-wording'), 1e9);
  await toProd(engine, 'home-page-wording');
  process.kill(engine.routers.prod.next!.pid, 'SIGKILL');
  await until('undone', () => engine.change('home-page-wording').status === 'undone');
  assert.equal((await fetch(`http://127.0.0.1:${engine.ports.prod}/`)).status, 200);
});

test('prod is started again if it dies', async (t) => {
  const { engine } = await setup(t, []);
  const old = engine.routers.prod.live!.pid;
  process.kill(old, 'SIGKILL');
  await until('restarted', () => engine.routers.prod.live!.pid !== old);
  assert.equal((await fetch(`http://127.0.0.1:${engine.ports.prod}/`)).status, 200);
});

test('a visitor stays on one version during a rollout', async (t) => {
  const { engine } = await setup(t, sample('home-page-wording'), 1e9);
  await toProd(engine, 'home-page-wording');
  engine.routers.prod.percent = 50;
  const versions = new Set<string>();
  for (let v = 0; v < 20; v++) {
    const mine = new Set<string>();
    for (let i = 0; i < 4; i++) {
      const res = await fetch(`http://127.0.0.1:${engine.ports.prod}/`, { headers: { cookie: `visitor=p${v}` } });
      await res.text();
      mine.add(res.headers.get('x-verbier-version')!);
    }
    assert.equal(mine.size, 1);
    versions.add([...mine][0]);
  }
  assert.equal(versions.size, 2);
});

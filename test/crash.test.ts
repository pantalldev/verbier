import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { until } from './help.ts';

const main = fileURLToPath(new URL('../server/main.ts', import.meta.url));

test('killed mid-check and mid-rollout, it recovers with prod on the known-good version', async (t) => {
  const data = mkdtempSync(join(tmpdir(), 'verbier-crash-'));
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  let child: ChildProcess;
  let state: any;
  const boot = (traffic: string) => {
    child = spawn(process.execPath, ['--experimental-strip-types', '--experimental-sqlite', '--no-warnings', main], {
      env: {
        PATH: '/usr/bin:/bin',
        /* without Claude: this is about crashes */ VERBIER_DATA: data,
        VERBIER_PORT: String(port),
        VERBIER_TRAFFIC: traffic,
      },
      stdio: 'ignore',
    });
  };
  const read = async () => {
    try {
      const reader = (await fetch(`http://127.0.0.1:${port}/api/corner-shop/live`)).body!.getReader();
      let text = '';
      while (!text.includes('\n\n')) text += new TextDecoder().decode((await reader.read()).value);
      await reader.cancel();
      state = JSON.parse(text.slice(6));
    } catch {
      state = undefined;
    }
  };
  const poll = setInterval(read, 60);
  const post = (path: string) =>
    fetch(`http://127.0.0.1:${port}/api/corner-shop/${path}`, {
      method: 'POST',
      headers: { 'x-verbier': '1' },
      body: '{}',
    });
  const ours = () => {
    try {
      return execFileSync('pgrep', ['-f', join(data, 'corner-shop', 'builds')], { encoding: 'utf8' })
        .trim()
        .split('\n').length;
    } catch {
      return 0;
    }
  };
  const kill = async () => {
    const gone = new Promise((r) => child.once('exit', r));
    child.kill('SIGKILL');
    await gone;
    state = undefined;
  };
  t.after(async () => {
    clearInterval(poll);
    const gone = new Promise((r) => child.once('exit', r));
    child.kill('SIGTERM');
    await gone;
    assert.equal(ours(), 0, 'nothing left running');
    rmSync(data, { recursive: true, force: true });
  });
  const change = () => state?.changes.find((c: any) => c.id === 'home-page-wording');

  boot('off');
  await until('a check in progress', () => state?.changes.some((c: any) => c.status === 'checking'), 20_000);
  await kill();

  boot('off');
  await until(
    'all checks finished after restart',
    () => state?.changes.length === 7 && state.changes.every((c: any) => c.status === 'ready'),
    40_000,
  );
  const good = state.envs.prod.live.sha;
  assert.equal((await post('change/home-page-wording/staging')).status, 200);
  assert.equal((await post('change/home-page-wording/ship')).status, 200);
  await until('rolling', () => change()?.status === 'rolling');
  await kill();

  boot('off');
  await until('back up', () => change()?.status === 'ready', 20_000);
  assert.equal(state.envs.prod.live.sha, good);
  assert.equal(state.envs.prod.rollout, null);
  assert.equal((await fetch(`http://127.0.0.1:${port + 30}/`)).status, 200);
  assert.equal(
    (await fetch(`http://127.0.0.1:${port}/api/corner-shop/undo`, { method: 'POST' })).status,
    403,
    'other websites can’t press the buttons',
  );
  await until('only prod and staging running', () => ours() === 2);
});

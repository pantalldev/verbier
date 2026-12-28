import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Releases, type Gh } from '../server/releases.ts';

const id = (n: string) => `sha256:${n.repeat(64)}`;
type Pull = {
  number: number;
  title: string;
  headRefName: string;
  headRefOid: string;
  isCrossRepository: boolean;
  mergeStateStatus: string;
  checks: [string, string][];
  url: string;
};

/** Two real repositories, and a stand-in for GitHub that keeps its pull requests in memory. */
function world(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'verbier-line-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const g = (dir: string, ...a: string[]) =>
    execFileSync('git', ['-C', join(root, dir), '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], {
      encoding: 'utf8',
    }).trim();
  const make = (dir: string, files: Record<string, string>, message: string) => {
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, dir, f)), { recursive: true });
      writeFileSync(join(root, dir, f), text);
    }
    g(dir, 'add', '-A');
    g(dir, 'commit', '-qm', message);
    return g(dir, 'rev-parse', 'HEAD');
  };
  for (const d of ['app', 'deploy']) {
    mkdirSync(join(root, d));
    g(d, 'init', '-q', '-b', 'main');
  }
  const first = make('app', { a: '1' }, 'First'),
    second = make('app', { a: '2' }, 'Add discount codes (#1)');
  const env = (digest: string, commit: string, title: string) =>
    `images:\n  - name: shop\n    digest: ${id(digest)} # ${commit.slice(0, 7)} ${title}\nenv:\n  - { name: TAX_REGION, value: x }\n`;
  make(
    'deploy',
    Object.fromEntries(
      ['dev', 'staging', 'production'].map((s) => [`shop/${s}/kustomization.yaml`, env('a', first, 'First')]),
    ),
    'Start',
  );
  make('deploy', { 'shop/dev/kustomization.yaml': env('b', second, 'Add discount codes (1)') }, 'Dev');
  execFileSync('git', ['clone', '-q', '--bare', join(root, 'app'), join(root, 'app.git')]);
  mkdirSync(join(root, 'data'));

  const pulls: Pull[] = [],
    calls: string[] = [],
    branches: Record<string, string> = {};
  const gh: Gh = async (args, body) => {
    const line = args.join(' '),
      b = body && JSON.parse(body);
    calls.push(line);
    if (line.startsWith('pr list'))
      return JSON.stringify(
        pulls.map((p) => ({ ...p, statusCheckRollup: p.checks.map(([name, conclusion]) => ({ name, conclusion })) })),
      );
    if (line.startsWith('run list')) return JSON.stringify(runs);
    if (line.startsWith('workflow run')) return '';
    if (line.startsWith('pr view')) return JSON.stringify(pulls.find((p) => p.number === Number(args[2])));
    if (line.startsWith('pr close')) {
      pulls.splice(
        pulls.findIndex((p) => p.number === Number(args[2])),
        1,
      );
      return '';
    }
    if (line.startsWith('pr merge')) {
      const p = pulls.find((x) => x.number === Number(args[2]))!;
      assert.equal(args.at(-1), p.headRefOid);
      make('deploy', JSON.parse(branches[p.headRefName]), p.title);
      pulls.splice(pulls.indexOf(p), 1);
      return '';
    }
    if (/git\/ref\/heads\/main$/.test(line))
      return JSON.stringify({ object: { sha: g('deploy', 'rev-parse', 'HEAD') } });
    if (/git\/refs --input/.test(line)) return '{}';
    if (/contents\/.*\?ref=/.test(line))
      return JSON.stringify({
        sha: 'x',
        content: readFileSync(join(root, 'deploy', /contents\/(.*)\?/.exec(line)![1])).toString('base64'),
      });
    if (/-X PUT/.test(line)) {
      branches[b.branch] = JSON.stringify({
        [/contents\/(\S+)/.exec(line)![1]]: Buffer.from(b.content, 'base64').toString(),
      });
      return JSON.stringify({ commit: { sha: `head-${b.branch}` } });
    }
    if (/\/pulls --input/.test(line)) {
      const p: Pull = {
        number: 10 + calls.length,
        title: b.title,
        headRefName: b.head,
        headRefOid: `head-${b.head}`,
        isCrossRepository: false,
        mergeStateStatus: 'BLOCKED',
        checks: [['Release gate', '']],
        url: 'https://github.test/1',
      };
      pulls.push(p);
      return JSON.stringify({ number: p.number, html_url: p.url });
    }
    throw new Error(`unexpected: ${line}`);
  };
  const runs: { name: string; status: string; conclusion: string; headSha: string }[] = [];
  const open = () =>
    new Releases(
      {
        app: 'me/app',
        appRepo: join(root, 'app.git'),
        main: 'main',
        deploy: 'me/deploy',
        folder: 'shop',
        data: join(root, 'data'),
        address: join(root, 'deploy'),
        merged: () => [second],
      },
      gh,
    );
  const finish = (state: string) => {
    pulls[0].checks = [['Release gate', state]];
    pulls[0].mergeStateStatus = state === 'SUCCESS' ? 'CLEAN' : 'BLOCKED';
  };
  const merged = () => calls.filter((c) => c.startsWith('pr merge')).length;
  return { root, make, pulls, calls, runs, open, finish, merged, second };
}

test('reads where each version is and what is waiting', async (t) => {
  const w = world(t),
    r = w.open();
  await r.look();
  const v = r.view()!;
  assert.equal(v.envs.dev.title, 'Add discount codes (1)');
  assert.equal(v.envs.dev.history[0].title, 'First');
  assert.deepEqual(
    [v.waiting.staging.map((x) => x.title), v.waiting.production.length, v.building],
    [['Add discount codes'], 0, null],
  );
  assert.deepEqual(v.envs.production.settings, ['TAX_REGION']);
  assert.equal(v.reached[w.second], 'dev');
});

test('releases a version only after every check passes, then takes it back', async (t) => {
  const w = world(t),
    r = w.open();
  await r.look();
  await r.release('staging');
  await r.look();
  assert.equal(w.merged(), 0);
  await assert.rejects(r.release('staging'), /already on its way/);
  w.finish('SUCCESS');
  // Verbier was restarted in the middle: it still finishes what was asked for.
  const again = w.open();
  await again.look();
  assert.equal(w.merged(), 1);
  let v = again.view()!;
  assert.deepEqual([v.envs.staging.digest, v.moving.length, v.reached[w.second]], [id('b'), 0, 'staging']);
  assert.match(readFileSync(join(w.root, 'deploy/shop/staging/kustomization.yaml'), 'utf8'), /TAX_REGION/);
  await assert.rejects(again.release('staging'), /already has that version/);
  await assert.rejects(again.release('production', id('c')), /never on production/);

  await again.release('staging', id('a'));
  w.finish('SUCCESS');
  await again.look();
  v = again.view()!;
  assert.deepEqual([v.envs.staging.digest, v.envs.production.digest], [id('a'), id('a')]);
});

test('never merges a release that failed, changed after it was asked for, or was not asked for', async (t) => {
  const w = world(t),
    r = w.open();
  await r.look();
  await r.release('staging');
  w.finish('FAILURE');
  await r.look();
  assert.deepEqual([w.merged(), r.view()!.moving[0].state], [0, 'failed']);
  assert.match(r.view()!.events[0].text, /not released to staging: Release gate failed/);

  w.finish('SUCCESS');
  w.pulls[0].headRefOid = 'someone-pushed-more';
  await r.look();
  assert.deepEqual([w.merged(), r.view()!.moving[0].wanted], [0, false]);

  w.pulls[0].isCrossRepository = true; // from a stranger's copy
  await r.look();
  assert.equal(r.view()!.moving.length, 0);
  await assert.rejects(r.finish(w.pulls[0].number), /no longer open/);
});

test('asks dev to update once when a merged change is built, and says when a build fails', async (t) => {
  const w = world(t),
    r = w.open(),
    head = w.make('app', { a: '3' }, 'Gift wrapping');
  execFileSync('git', ['-C', join(w.root, 'app.git'), 'config', 'remote.origin.url', join(w.root, 'app')]);
  w.runs.push({ name: 'CI', status: 'in_progress', conclusion: '', headSha: head });
  await r.look();
  const nudges = () => w.calls.filter((c) => c.startsWith('workflow run')).length;
  assert.deepEqual([r.view()!.building?.state, nudges()], ['building', 0]);
  Object.assign(w.runs[0], { status: 'completed', conclusion: 'success' });
  await r.look();
  await r.look();
  assert.deepEqual([r.view()!.building?.state, nudges()], ['arriving', 1]);
  w.runs[0].conclusion = 'failure';
  await r.look();
  assert.equal(r.view()!.building?.state, 'failed');
});

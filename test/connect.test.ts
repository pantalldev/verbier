import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { connect, type Joining } from '../server/connect.ts';
import { Engine } from '../server/engine.ts';

const APP = `const http = require('node:http'); const { randomUUID } = require('node:crypto'); const notes = [];
http.createServer((req, res) => {
  const say = (status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'x-request-id': randomUUID() }); res.end(JSON.stringify(body)); };
  if (req.url === '/') return say(200, { name: 'Notes' });
  if (req.url === '/lucky') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<html><body>' + Math.random() + '</body></html>'); }
  if (req.url === '/notes' && req.method === 'POST') { notes.push(1); return say(201, { id: notes.length, made: Date.now(), total: 500 }); }
  if (req.url === '/notes') return say(200, { count: notes.length });
  say(404, { error: 'not found' });
}).listen(process.env.PORT);
`;
const requests = [
  ['GET', '/notes'],
  ['POST', '/notes'],
  ['GET', '/notes'],
  ['GET', '/lucky'],
  ['GET', '/nothing'],
].map(([method, path]) => ({ method, path, why: 'x', ...(method === 'POST' && { body: {} }) }));

function world(t: TestContext, files: Record<string, string>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'verbier-connect-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app'),
    home = join(root, 'home');
  mkdirSync(app);
  mkdirSync(home);
  const git = (...a: string[]) =>
    execFileSync('git', ['-C', app, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], {
      encoding: 'utf8',
    }).trim();
  const save = (more: Record<string, string>, message: string) => {
    for (const [f, s] of Object.entries(more)) writeFileSync(join(app, f), s);
    git('add', '-A');
    git('commit', '-qm', message);
  };
  git('init', '-q', '-b', 'main');
  save(files, 'Start');
  let last!: Joining;
  const go = (answers: object[]) =>
    connect({
      home,
      id: 'notes',
      address: app,
      name: 'me/notes',
      show: (j) => {
        last = structuredClone(j);
      },
      read: async (_f, brief) => {
        briefs.push(brief);
        return JSON.stringify(answers.shift());
      },
      write: async () => JSON.stringify(requests),
    });
  const briefs: string[] = [];
  return { home, git, save, go, briefs, job: () => last };
}

test('an app is added only after it runs, and what changes by itself is left out', async (t) => {
  const w = world(t, { 'package.json': '{}', 'app.js': APP });
  const { guide, settings } = await w.go([
    { start: ['../../etc/passwd'] },
    { start: ['app.js'], tests: [], health: '/missing' },
    { start: ['app.js'], tests: [], money: ['total'], careful: ['app.js'], settings: ['bad name', 'MAIL_KEY'] },
  ]);
  assert.match(w.briefs[1], /a file that exists/);
  assert.match(w.briefs[2], /tried and didn’t work[\s\S]*\/missing/);
  assert.deepEqual(settings, ['MAIL_KEY']);
  const read = (f: string) => JSON.parse(readFileSync(join(guide!, f), 'utf8'));
  assert.deepEqual(read('verbier.json').ignore.sort(), ['header x-request-id', 'made']);
  assert.deepEqual(
    read('recording.json').map((r: { path: string }) => r.path),
    ['/', '/notes', '/notes', '/nothing'],
  );
  assert.deepEqual(
    w.job().steps.map((s) => s.state),
    Array(6).fill('passed'),
  );
  assert.match(w.job().steps[5].note, /1 left out/);

  // A change that needs something new is noticed, though this project never says so itself.
  w.git('switch', '-qc', 'mail');
  w.save(
    {
      'app.js': APP.replace(
        "name: 'Notes'",
        "name: 'Notes', mail: !!process.env.MAIL_HOST, port: process.env.MAIL_PORT ?? 25",
      ),
    },
    'Send mail',
  );
  const repo = join(w.home, 'notes', 'repo');
  execFileSync('git', ['-C', repo, 'fetch', '-q', 'origin', 'refs/heads/mail:refs/heads/mail']);
  const engine = new Engine({
    data: join(w.home, 'notes'),
    repo,
    config: read('verbier.json'),
    recording: read('recording.json'),
    settings: { staging: { MAIL_KEY: 'x' }, prod: { MAIL_KEY: 'x' } },
    reviewer: async () => '{"findings": []}',
  });
  t.after(() => engine.close());
  await engine.open();
  await engine.settled();
  const c = engine.change('mail');
  assert.deepEqual([c.status, c.report!.settings, c.steps[1].note], ['ready', ['MAIL_HOST'], 'None']);
  assert.ok(engine.blockers(c).some((b) => b.kind === 'setting'));
});

test('what can’t be run is refused in plain words, and nothing is left behind', async (t) => {
  const python = world(t, { 'main.py': 'print(1)' });
  await assert.rejects(python.go([]), /only run Node.js apps/);
  assert.equal(existsSync(join(python.home, 'notes')), false);
  assert.deepEqual(
    python
      .job()
      .steps.map((s) => s.state)
      .slice(0, 3),
    ['passed', 'failed', 'waiting'],
  );

  const loose = world(t, { 'package.json': '{"dependencies": {"express": "^5"}}', 'app.js': APP });
  await assert.rejects(loose.go([]), /package-lock.json/);

  const site = world(t, { 'package.json': '{}', 'app.js': APP });
  await assert.rejects(site.go([{ runs: false, why: 'This is a set of pages, not a server.' }]), /set of pages/);

  const dead = world(t, { 'package.json': '{}', 'app.js': 'process.exit(3)' });
  await assert.rejects(dead.go([1, 2, 3].map(() => ({ start: ['app.js'] }))), /could not get this app to start/);
  assert.equal(dead.briefs.length, 3);
});

test('a site that has to be built is built in the sandbox, and a change that doesn’t build says why', async (t) => {
  const make = (words: string) => `const fs = require('node:fs'); fs.mkdirSync('dist/about', { recursive: true });
let out = 'blocked'; try { fs.writeFileSync('${tmpdir()}/verbier-build-escape', 'x'); out = 'allowed'; } catch {}
fs.writeFileSync('dist/index.html', '<html><body><h1>${words}</h1><p>' + out + '</p><script src="/app-' + require('node:crypto').createHash('md5').update('${words}').digest('hex') + '.js"></script></body></html>');
fs.writeFileSync('dist/about/index.html', '<html><body>About</body></html>');`;
  const w = world(t, { 'package.json': '{}', 'make.js': make('Hello') });
  const site = { build: [['make.js']], serve: 'dist', tests: [], health: '/' };
  const { guide } = await connect({
    home: w.home,
    id: 'notes',
    address: join(w.home, '..', 'app'),
    name: 'me/notes',
    show: () => {},
    read: async () => JSON.stringify(site),
    write: async () =>
      JSON.stringify(['/about', '/nothing', '/..%2f..%2fmake.js'].map((path) => ({ method: 'GET', path, why: 'x' }))),
  });
  const read = (f: string) => JSON.parse(readFileSync(join(guide!, f), 'utf8')),
    repo = join(w.home, 'notes', 'repo');
  w.git('switch', '-qc', 'words');
  w.save({ 'make.js': make('Welcome') }, 'New words');
  w.git('switch', '-qc', 'broken', 'main');
  w.save({ 'make.js': 'throw new Error("no such template")' }, 'Break it');
  w.git('switch', '-qc', 'quiet', 'main');
  w.save({ 'make.js': `// tidy\n${make('Hello')}` }, 'Tidy up');
  execFileSync('git', ['-C', repo, 'fetch', '-q', 'origin', 'refs/heads/*:refs/heads/*']);
  const engine = new Engine({
    data: join(w.home, 'notes'),
    repo,
    config: read('verbier.json'),
    recording: read('recording.json'),
    reviewer: async () => '{"findings": []}',
  });
  t.after(() => engine.close());
  await engine.open();
  await engine.settled();
  const page = await fetch(`http://127.0.0.1:${engine.ports.prod}/`).then((r) => r.text());
  assert.match(page, /blocked/, 'a build can’t write anywhere else');
  assert.equal((await fetch(`http://127.0.0.1:${engine.ports.prod}/..%2f..%2fmake.js`)).status, 404);
  const [words, broken, quiet] = ['words', 'broken', 'quiet'].map((id) => engine.change(id));
  assert.equal(words.report!.differences.length, 1);
  assert.deepEqual([broken.status, broken.problem], ['failed', 'It could not be built.']);
  assert.match(broken.detail!, /no such template/);
  assert.deepEqual([quiet.report!.differences, quiet.report!.measured], [[], false]);
});

import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, type AppConfig, type Build } from './build.ts';
import { compare, replay, type Difference } from './compare.ts';
import { untestedLines } from './coverage.ts';
import { claude, fixBranch, type Fixer } from './fix.ts';
import { combine, git } from './git.ts';
import { Router } from './router.ts';
import { runTests, start, stopLeftover, type Running } from './runner.ts';
import type { Recorded } from './seed.ts';
import { Store } from './store.ts';
import type { Blocker, Change, Decision, EnvName, EnvState, Event, Lesson, Release, Report, Risk, Step } from './types.ts';

/** Raise this whenever the shape of a report changes. */
const FORMAT = 7;

export type Options = {
  data: string; repo: string;
  /** For projects that don't carry their own verbier.json. */
  main?: string;
  /** Keep picking up new branches from where the project was copied. */
  follow?: boolean;
  config?: AppConfig; recording?: Recorded[]; settings?: Record<EnvName, Record<string, string>>;
  ports?: { staging: number; prod: number }; tickMs?: number; minRequests?: number; fixer?: Fixer;
};

const STEPS = ['Build', 'Unit tests', 'Behavior comparison', 'Rollback check'];
const ROLLOUT = [5, 50, 100];
const LIVE_REF = 'refs/verbier/live';
export class Refused extends Error {}

const seen = (d: Difference) => JSON.stringify([d.when, d.fields, d.serious]);

/** The outline of some data: which fields it has, not what is in them. */
function shape(v: unknown): string {
  return v !== null && typeof v === 'object' ? `{${Object.entries(v).map(([k, x]) => `${k}:${shape(x)}`).sort().join()}}` : typeof v;
}

/** Runs one thing at a time, in order. */
class Line {
  #last: Promise<unknown> = Promise.resolve();
  run<T>(job: () => Promise<T>): Promise<T> {
    const next = this.#last.then(job, job);
    this.#last = next.catch(() => {});
    return next;
  }
}

export class Engine extends EventEmitter {
  routers: Record<EnvName, Router> = { staging: new Router(), prod: new Router() };
  ports: Record<EnvName, number> = { staging: 0, prod: 0 };
  #store: Store;
  #opts: Options;
  #checks = new Line();
  #deploys = new Line();
  #queued = new Set<string>();
  #timers: NodeJS.Timeout[] = [];
  #closing = false;
  #stop = new AbortController();
  #fixes = new Map<string, Promise<void>>();
  #ticking = false;
  #settingsFile: string;

  constructor(opts: Options) {
    super();
    this.#opts = opts;
    mkdirSync(join(opts.data, 'builds'), { recursive: true });
    this.#store = new Store(join(opts.data, 'verbier.db'));
    this.#settingsFile = join(opts.data, 'settings.json');
    if (!existsSync(this.#settingsFile)) {
      writeFileSync(this.#settingsFile, JSON.stringify(opts.settings ?? { staging: {}, prod: {} }), { mode: 0o600 });
    }
  }

  // ---- reading -------------------------------------------------------------

  change(id: string): Change {
    const c = this.#store.get<Change>(`change:${id}`);
    if (!c) throw new Refused('There is no change with that name.');
    return c;
  }
  env(name: EnvName): EnvState { return this.#store.get<EnvState>(`env:${name}`)!; }
  settings(): Record<EnvName, Record<string, string>> { return JSON.parse(readFileSync(this.#settingsFile, 'utf8')); }

  blockers(c: Change): Blocker[] {
    const out: Blocker[] = [];
    const r = c.report;
    if (c.problem) out.push({ gate: 'staging', kind: 'failed', text: c.problem });
    if (c.status === 'undone') out.push({ gate: 'prod', kind: 'undone', text: 'Rolled back after errors in production. A new version is required.' });
    if (c.status === 'fixing') out.push({ gate: 'staging', kind: 'sent_back', text: c.progress ?? 'Claude is working on it.' });
    if (c.status === 'sent_back') out.push({ gate: 'staging', kind: 'sent_back', text: 'Returned to the author. A new version is required.' });
    if (!r) return out;
    const settings = this.settings();
    for (const gate of ['staging', 'prod'] as const) {
      const missing = r.settings.filter((s) => !settings[gate][s]);
      if (missing.length) out.push({ gate, kind: 'setting', settings: missing, text: `${gate === 'prod' ? 'Production' : 'Staging'} is missing ${missing.join(', ')}.` });
    }
    if (!r.undo.safe) out.push({ gate: 'prod', kind: 'undo', text: r.undo.note });
    const wrong = r.differences.filter((d) => c.decisions[d.key]?.verdict === 'wrong').length;
    const open = r.simpleOnly ? [] : r.differences.filter((d) => !c.decisions[d.key]);
    if (wrong) out.push({ gate: 'prod', kind: 'wrong', text: `${wrong === 1 ? 'One difference was' : `${wrong} differences were`} rejected.` });
    if (open.length) out.push({ gate: 'prod', kind: 'decide', text: `${open.length === 1 ? 'One difference needs' : `${open.length} differences need`} a decision.` });
    if (this.env('staging')?.live.sha !== r.sha) out.push({ gate: 'prod', kind: 'staging', text: 'It must be deployed to staging first.' });
    return out;
  }

  snapshot() {
    const settings = this.settings();
    return {
      now: Date.now(),
      changes: this.#store.all<Change>('change:').map((c) => ({ ...c, blockers: this.blockers(c) })),
      envs: Object.fromEntries((['staging', 'prod'] as const).map((n) => [n, {
        ...this.env(n), port: this.ports[n], running: !!this.routers[n].live && !this.routers[n].live!.exited,
        tally: this.routers[n].tally, seconds: this.routers[n].seconds, settings: Object.keys(settings[n]),
      }])),
      lessons: this.lessons().map(({ from, title, at, method, path }) => ({ from, title, at, method, path })),
      events: this.#store.events(),
    };
  }

  lessons(): Lesson[] { return this.#store.get<Lesson[]>('lessons') ?? []; }
  /** One saved page, before or after a change. */
  page(id: string, n: number, side: 'before' | 'after'): string | undefined {
    return this.#store.get<Record<string, [string, string]>>(`pages:${id}`)?.[n]?.[side === 'before' ? 0 : 1];
  }

  // ---- writing -------------------------------------------------------------

  #save(c: Change) {
    c.updated = Date.now();
    this.#store.put(`change:${c.id}`, c);
    this.emit('update');
  }
  #update(id: string, edit: (c: Change) => void): Change {
    const c = this.change(id);
    edit(c);
    this.#save(c);
    return c;
  }
  #log(tone: Event['tone'], text: string, change: string | null = null, env: EnvName | null = null) {
    // Checking a change again and reaching the same verdict isn't news.
    if (change && this.#store.events().find((e) => e.change === change)?.text === text) return void this.emit('update');
    this.#store.log({ at: Date.now(), tone, text, change, env });
    this.emit('update');
  }
  #saveEnv(name: EnvName, state: EnvState) {
    this.#store.put(`env:${name}`, state);
    this.emit('update');
  }
  #build(sha: string) { return build(this.#opts.repo, this.#opts.data, sha, this.#opts.config); }

  /** Refuses to run a package that isn't byte for byte the one that was tested. */
  async #tested(release: Pick<Release, 'sha' | 'digest'>): Promise<Build> {
    const b = await this.#build(release.sha);
    if (b.digest !== release.digest) throw new Refused('This package is not the one that was tested, so it will not be run.');
    return b;
  }

  async #run(name: EnvName, b: Build): Promise<Running> {
    const router = this.routers[name];
    // Every version in staging starts with clean data. Prod keeps its data from one version to the next.
    const data = join(this.#opts.data, name === 'prod' ? 'prod' : `staging/${b.sha.slice(0, 12)}`);
    mkdirSync(data, { recursive: true });
    let app: Running | undefined;
    app = await start(b, this.settings()[name], data, () => {
      if (this.#closing || !app) return; // one that never started is reported by start itself
      if (router.next === app) void this.undo('The new version stopped running.').catch(() => {});
      else if (router.live === app) void this.#deploys.run(() => this.#revive(name));
    });
    const pids = this.#store.get<number[]>('pids') ?? [];
    this.#store.put('pids', [...pids.slice(-20), app.pid]);
    return app;
  }

  async #revive(name: EnvName) {
    const router = this.routers[name];
    if (this.#closing || !router.live?.exited) return;
    this.#log('bad', `${name === 'prod' ? 'Production' : 'Staging'} stopped unexpectedly. Restarting.`, null, name);
    await new Promise((r) => setTimeout(r, 300));
    try { router.live = await this.#run(name, await this.#tested(this.env(name).live)); }
    catch (err) { this.#log('bad', `Restart failed: ${(err as Error).message}`, null, name); }
    this.emit('update');
  }

  // ---- start and stop ------------------------------------------------------

  async open() {
    const { repo, ports, data } = this.#opts;
    for (const pid of this.#store.get<number[]>('pids') ?? []) stopLeftover(pid, join(data, 'builds'));
    this.#store.put('pids', []);

    const main = await git(repo, ['rev-parse', this.#opts.main ?? 'main']);
    const first = await this.#build(main);
    for (const name of ['prod', 'staging'] as const) {
      let state = this.env(name);
      if (!state) {
        state = { live: { sha: main, digest: first.digest, changeId: null, title: 'Initial version' }, history: [], rollout: null };
        if (name === 'prod') await git(repo, ['update-ref', LIVE_REF, main]);
      }
      if (state.rollout) {
        // We were switched off mid-rollout. The old version is the known-good one, so go back to it.
        const { changeId, title } = state.rollout;
        state = { ...state, rollout: null };
        if (changeId) this.#update(changeId, (c) => (c.status = 'ready'));
        this.#log('bad', `Verbier restarted while “${title}” was rolling out. All traffic returned to the previous version.`, changeId, name);
      }
      this.#saveEnv(name, state);
      if (name === 'prod') await git(repo, ['update-ref', LIVE_REF, state.live.sha]);
      this.routers[name].live = await this.#run(name, await this.#tested(state.live));
      this.ports[name] = await this.routers[name].listen(ports?.[name] ?? 0);
    }
    this.routers.prod.onFailure = (r) => this.#learn(r);
    for (const c of this.#store.all<Change>('change:')) {
      if (c.status === 'fixing') this.#update(c.id, (x) => Object.assign(x, { status: 'sent_back', progress: null, note: this.#brief(x, '') }));
    }
    // Results saved by an older Verbier may be missing things this one shows, so they are worked out again.
    const old = this.#store.get<number>('format') !== FORMAT;
    if (old) for (const c of this.#store.all<Change>('change:')) if (['ready', 'failed'].includes(c.status)) this.#update(c.id, (x) => Object.assign(x, { status: 'queued', report: null }));
    const RISKS: Record<string, Risk> = { green: 'low', blue: 'medium', red: 'high', black: 'irreversible' };
    for (const c of this.#store.all<Change & { grade?: string }>('change:')) if (c.grade) this.#update(c.id, (x) => { x.risk ??= RISKS[c.grade!] ?? null; });
    this.#store.put('format', FORMAT);
    await this.scan();
    for (const c of this.#store.all<Change>('change:')) if (c.status === 'checking' || c.status === 'queued') this.recheck(c.id);
    const every = (ms: number, job: () => Promise<unknown>) => this.#timers.push(setInterval(() => void job().catch((e) => console.error(e)), ms));
    every(2000, () => this.scan());
    // Without force: a branch Claude has fixed here is never overwritten.
    if (this.#opts.follow) every(20_000, () => git(repo, ['fetch', '-q', 'origin', 'refs/heads/*:refs/heads/*']).catch(() => {}));
    every(this.#opts.tickMs ?? 500, () => this.tick());
  }

  async close() {
    this.#closing = true;
    this.#stop.abort();
    await Promise.all(this.#fixes.values());
    this.#timers.forEach(clearInterval);
    await this.#checks.run(async () => {});
    await this.#deploys.run(async () => {});
    for (const r of Object.values(this.routers)) {
      r.close();
      await Promise.all([r.live?.stop(), r.next?.stop()]);
    }
    this.#store.close();
  }

  /** Waits until every check has finished. */
  async settled() {
    do {
      await this.#deploys.run(async () => {}); // finishing a deploy can queue more checks
      await Promise.all(this.#fixes.values());
      await this.#checks.run(async () => {});
    } while (this.#queued.size || this.#fixes.size);
  }

  /** Looks for new branches, and for new versions of ones we know. */
  async scan() {
    const out = await git(this.#opts.repo, ['for-each-ref', 'refs/heads', '--format=%(refname:short)%09%(objectname)%09%(authorname)%09%(subject)']);
    for (const line of out.split('\n')) {
      const [id, head, author, title] = line.split('\t');
      if (id === (this.#opts.main ?? 'main')) continue;
      const known = this.#store.get<Change>(`change:${id}`);
      if (known?.head === head || known?.status === 'rolling' || known?.status === 'fixing') continue;
      const says = await git(this.#opts.repo, ['show', '-s', '--format=%b', head]);
      this.#save({
        id, head, author, title, says, status: 'queued', steps: [], risk: null, report: null,
        decisions: known?.decisions ?? {}, note: null, problem: null, progress: null, attempts: known?.attempts ?? 0, updated: Date.now(),
      });
      this.#log('plain', known ? `New version of “${title}” submitted.` : `“${title}” submitted.`, id);
      this.recheck(id);
    }
  }

  // ---- checking a change ---------------------------------------------------

  recheck(id: string) {
    if (this.#queued.has(id)) return;
    this.#queued.add(id);
    this.#update(id, (c) => (c.status = 'queued'));
    void this.#checks.run(async () => {
      this.#queued.delete(id);
      if (this.#closing) return;
      try { await this.#check(id); }
      catch (err) {
        console.error(err);
        this.#update(id, (c) => { c.status = 'failed'; c.problem = `Verbier could not finish checking it: ${(err as Error).message}`; });
      }
    });
  }

  async #check(id: string) {
    const { repo } = this.#opts;
    const { head, title } = this.#update(id, (c) => {
      Object.assign(c, { status: 'checking', problem: null, detail: null, progress: null, report: null, risk: null });
      c.steps = STEPS.map((name): Step => ({ name, state: 'waiting', note: '' }));
    });
    const step = (i: number, state: Step['state'], note = '') => this.#update(id, (c) => (c.steps[i] = { ...c.steps[i], state, note }));
    const fail = (i: number, note: string, problem: string, detail: string | null = null) => {
      step(i, 'failed', note);
      this.#update(id, (c) => { c.status = 'failed'; c.problem = problem; c.detail = detail; });
      this.#log('bad', `“${title}” failed checks. ${problem}`, id);
    };
    const work = realpathSync(mkdtempSync(join(tmpdir(), 'verbier-')));
    const apps: Running[] = [];
    const launch = async (b: Build, data: string, env: Record<string, string>) => {
      mkdirSync(data, { recursive: true });
      const app = await start(b, env, data);
      apps.push(app);
      return app;
    };
    try {
      step(0, 'running');
      const baseSha = await git(repo, ['rev-parse', LIVE_REF]);
      const sha = await combine(repo, baseSha, head, `Verbier: ${title}`);
      if (!sha) return fail(0, 'Clashes with what is live', 'It clashes with a change that is already live.');
      const [before, after] = [await this.#build(baseSha), await this.#build(sha)];
      step(0, 'passed', `Package ${after.digest.slice(0, 8)}`);

      step(1, 'running');
      const tests = await runTests(after, join(work, 'tests'));
      if (!tests.ok) return fail(1, 'Failed', 'Its own tests fail.', tests.output);
      step(1, 'passed', 'All pass');

      step(2, 'running');
      // The rules and requests come from the live version, so a change can't rewrite its own exam.
      const recording: Recorded[] = this.#opts.recording ?? JSON.parse(readFileSync(join(before.dir, 'verbier/recording.json'), 'utf8'));
      const lessons = this.lessons();
      const requests: Recorded[] = [...recording, ...lessons];
      const settings = Object.fromEntries(after.config.settings.map((s) => [s, 'check']));
      const newData = join(work, 'after'), cover = join(newData, 'coverage');
      let pair: Running[];
      try {
        const started = await Promise.allSettled([
          launch(before, join(work, 'before'), settings),
          launch(after, newData, { ...settings, NODE_V8_COVERAGE: cover }),
        ]); // wait for both, so a failure in one never leaves the other running
        pair = started.map((s) => { if (s.status === 'rejected') throw s.reason; return s.value; });
      } catch (err) { return fail(2, 'Would not start', `It would not start. ${(err as Error).message}`); }
      const [was, now] = await Promise.all(pair.map((a) => replay(a.port, requests)));
      await Promise.all(pair.map((a) => a.stop()));
      const differences = compare(requests, was, now, before.config.ignore, before.config.money, before.config.ignoreText, recording.length);
      this.#store.put(`pages:${id}`, Object.fromEntries(differences.filter((d) => d.page !== null).map((d) => [d.page, [was[d.page!].body, now[d.page!].body]])));
      const { measured, changed, untested } = await untestedLines(repo, baseSha, sha, after.dir, cover);
      const affected = differences.reduce((n, d) => n + d.count, 0);
      step(2, 'passed', affected ? `${affected} of ${requests.length} behave differently` : `All ${requests.length} identical`);

      step(3, 'running');
      const undo = await this.#undoCheck(before, requests, newData, settings, launch);
      step(3, undo.safe ? 'passed' : 'failed', undo.safe ? 'Yes' : 'No');

      const files = (await git(repo, ['diff', '--name-only', baseSha, sha])).split('\n').filter(Boolean);
      const touches = (rules: string[], f: string) => rules.some((r) => (r.endsWith('/') ? f.startsWith(r) : f === r));
      // Adding tests is good. Changing or removing old ones means "all tests pass" says less than it seems to.
      const testsEdited = (await git(repo, ['diff', '--numstat', baseSha, sha])).split('\n').map((l) => l.split('\t'))
        .filter(([, removed, file]) => Number(removed) > 0 && /(^|\/)(tests?|spec|__tests__)\/|\.(test|spec)\.\w+$/.test(file ?? '')).map(([, , file]) => file);
      const careful = files.filter((f) => touches(before.config.careful, f));
      const simpleOnly = files.length > 0 && files.every((f) => touches(before.config.simple, f)) && !differences.some((d) => d.broke);
      const report: Report = {
        baseSha, sha, digest: after.digest, replayed: requests.length, same: requests.length - affected, differences,
        measured, changedLines: changed, untested, lessons: lessons.length, settings: after.config.settings.filter((k) => !before.config.settings.includes(k)), undo, files, simpleOnly, careful, testsEdited,
      };
      const risk: Risk = !undo.safe ? 'irreversible' : careful.length || testsEdited.length || differences.some((d) => d.serious) ? 'high' : simpleOnly ? 'low' : 'medium';
      const done = this.#update(id, (c) => {
        // An approval covers what the person saw. If the same thing now has different values, they decide again.
        c.decisions = Object.fromEntries(Object.entries(c.decisions).filter(([key, was]) => differences.some((d) => d.key === key && seen(d) === was.saw)));
        Object.assign(c, { report, risk, status: 'ready' });
        c.decisions = Object.fromEntries(Object.entries(c.decisions).filter(([k]) => differences.some((d) => d.key === k)));
      });
      const needs = this.blockers(done).filter((b) => b.kind !== 'staging').length;
      this.#log(needs ? 'bad' : 'good', needs ? `“${title}” needs review.` : `“${title}” passed all checks.`, id);
      if ((await git(repo, ['rev-parse', LIVE_REF])) !== baseSha) this.recheck(id); // prod moved while we worked
    } finally {
      await Promise.all(apps.map((a) => a.stop()));
      rmSync(work, { recursive: true, force: true });
    }
  }

  /** Runs the old version against data the new version has already changed. That is what an undo really does. */
  async #undoCheck(before: Build, requests: Recorded[], data: string, settings: Record<string, string>, launch: (b: Build, data: string, e: Record<string, string>) => Promise<Running>) {
    try {
      const app = await launch(before, data, settings);
      const replies = await replay(app.port, requests);
      await app.stop();
      const broken = replies.filter((r) => r.status >= 500 || r.status === 0).length;
      if (!broken) return { safe: true, note: 'The current version still works on data this one has touched.' };
      return { safe: false, note: `This can’t be rolled back. It changes the database in a way that breaks the version that’s live now: ${broken} of ${requests.length} requests would fail.` };
    } catch {
      return { safe: false, note: 'This can’t be rolled back. It changes the database in a way that stops the version that’s live now from starting.' };
    }
  }

  // ---- decisions -----------------------------------------------------------

  decide(id: string, key: string, verdict: Decision['verdict'] | null, why = '') {
    const c = this.change(id);
    const d = c.report?.differences.find((d) => d.key === key);
    if (c.status !== 'ready' || !d) throw new Refused('That difference is no longer open.');
    // A routine difference takes one click. A serious one takes a reason, which goes on the record.
    if (verdict === 'expected' && d.serious && why.trim().length < 8) throw new Refused('Say why this is right. It will be kept with the release.');
    this.#update(id, (c) => { if (verdict) c.decisions[key] = { verdict, saw: seen(d), ...(why.trim() && { why: why.trim().slice(0, 500) }) }; else delete c.decisions[key]; });
    if (verdict === 'expected' && d.serious) this.#log('plain', `Critical difference “${d.title}” approved in “${c.title}”: ${why.trim()}`, id);
  }

  /** Keeps a request that crashed a rollout, so no later version can fail on it unnoticed. */
  #learn(r: { method: string; path: string; body?: string; type?: string }) {
    const rolling = this.env('prod').rollout;
    if (!rolling?.changeId || (r.body?.length ?? 0) > 100_000) return;
    let body: unknown = r.body;
    try { body = r.body && JSON.parse(r.body); } catch { /* keep it as text */ }
    const all = this.lessons();
    const same = (l: Lesson) => l.method === r.method && l.path === r.path && l.from === rolling.changeId;
    if (all.some((l) => same(l) && shape(l.body) === shape(body)) || all.length >= 200) return;
    this.#store.put('lessons', [...all, { method: r.method, path: r.path, body, ...(r.type && { headers: { 'content-type': r.type } }), from: rolling.changeId, title: rolling.title, at: Date.now() }]);
    this.#log('plain', 'Failing request added to crash checks.', rolling.changeId);
  }

  /** Hands the evidence to Claude, which edits a private copy of the branch. The result is checked like any other version. */
  fix(id: string, note: string) {
    const c = this.#update(id, (c) => {
      if (!['ready', 'failed', 'undone', 'sent_back'].includes(c.status)) throw new Refused('Claude can’t work on this change right now.');
      Object.assign(c, { note: this.#brief(c, note), status: 'fixing', progress: 'Claude is reading the evidence', attempts: c.attempts + 1 });
    });
    this.#log('plain', `Fix requested from Claude for “${c.title}”.`, id);
    const job = fixBranch(this.#opts.repo, join(this.#opts.data, 'fixing', c.head), { branch: id, head: c.head, live: this.env('prod').live.sha, title: c.title, says: c.says }, c.note!, this.#opts.fixer ?? claude,
      (line) => { if (!this.#closing) this.#update(id, (c) => (c.progress = line)); }, this.#stop.signal)
      .then(async () => {
        this.#update(id, (c) => Object.assign(c, { status: 'sent_back', progress: null }));
        await this.scan();
      })
      .catch((err: Error) => {
        this.#update(id, (c) => Object.assign(c, { status: 'sent_back', progress: null }));
        if (!this.#closing) this.#log('bad', `Claude could not fix “${c.title}”: ${err.message}`, id);
      })
      .finally(() => this.#fixes.delete(id));
    this.#fixes.set(id, job);
  }

  sendBack(id: string, note: string) {
    const c = this.#update(id, (c) => {
      if (!['ready', 'failed', 'undone'].includes(c.status)) throw new Refused('This change can’t be returned right now.');
      c.status = 'sent_back';
      c.note = this.#brief(c, note);
    });
    this.#log('plain', `“${c.title}” returned to its author.`, id);
  }

  /** A ready-to-paste message for whoever wrote the change, with the evidence included. */
  #brief(c: Change, note: string): string {
    const lines = [`Please fix the branch "${c.id}" (${c.title}).`, ''];
    if (note.trim()) lines.push(note.trim(), '');
    if (c.problem) lines.push(`- ${c.problem}`);
    if (c.detail) lines.push('', 'Test output:', c.detail, '');
    if (c.status === 'undone') {
      lines.push('- It failed in production and was rolled back. The live version handles these requests, and the new one must too:');
      for (const l of this.lessons().filter((l) => l.from === c.id)) lines.push(`    ${l.method} ${l.path} ${typeof l.body === 'string' ? l.body : JSON.stringify(l.body ?? {})}`);
    }
    const r = c.report;
    for (const d of r?.differences.filter((d) => c.decisions[d.key]?.verdict !== 'expected') ?? []) {
      lines.push(`- ${d.title}${d.when ? ` when ${d.when}` : ''} (${d.count} of ${d.total} replayed requests).`);
      for (const f of d.fields) lines.push(`    ${f.field}: ${f.before} -> ${f.after}`);
      lines.push(`    Example: ${d.example.method} ${d.example.path} ${JSON.stringify(d.example.body ?? {}).slice(0, 1500)}`);
    }
    if (r && !r.undo.safe) lines.push(`- ${r.undo.note} Make the database change in steps that both versions can live with.`);
    if (r?.untested.length) lines.push(`- These changed lines never ran: ${r.untested.map((u) => `${u.file}:${u.line}`).join(', ')}.`);
    lines.push('', 'Add a test that fails before the fix and passes after it.');
    return lines.join('\n');
  }

  setSetting(env: EnvName, key: string, value: string) {
    if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(key) || ['PORT', 'PATH', 'HOME', 'TMPDIR'].includes(key) || key.startsWith('NODE_')) throw new Refused('That setting name isn’t allowed.');
    if (!value || value.length > 4000) throw new Refused('Enter a value first.');
    const all = this.settings();
    all[env][key] = value;
    writeFileSync(this.#settingsFile, JSON.stringify(all), { mode: 0o600 });
    this.#log('plain', `${key} was added to ${env}.`, null, env); // the value itself is never logged
  }

  // ---- moving between environments ------------------------------------------

  #allow(id: string, gate: EnvName): Change & { report: Report } {
    const c = this.change(id);
    if (c.status !== 'ready' || !c.report) throw new Refused('This change isn’t ready to move.');
    const stop = this.blockers(c).find((b) => b.gate === gate || b.gate === 'staging');
    if (stop) throw new Refused(stop.text);
    return c as Change & { report: Report };
  }

  toStaging(id: string) {
    return this.#deploys.run(async () => {
      const { report: r, title } = this.#allow(id, 'staging');
      const release: Release = { sha: r.sha, digest: r.digest, changeId: id, title };
      const router = this.routers.staging;
      const app = await this.#run('staging', await this.#tested(release));
      const old = router.live;
      router.live = app;
      const state = this.env('staging');
      this.#saveEnv('staging', { live: release, history: [state.live, ...state.history].slice(0, 20), rollout: null });
      if (old) { await router.drained(old); await old.stop(); }
      this.#log('good', `“${title}” deployed to staging.`, id, 'staging');
    });
  }

  ship(id: string) {
    return this.#deploys.run(async () => {
      const state = this.env('prod');
      if (state.rollout) throw new Refused('Another change is rolling out. Wait for it to finish.');
      const { report: r, title } = this.#allow(id, 'prod');
      if (r.baseSha !== state.live.sha) throw new Refused('Prod has moved on. This change is being checked again.');
      const release: Release = { sha: r.sha, digest: r.digest, changeId: id, title };
      const router = this.routers.prod;
      const app = await this.#run('prod', await this.#tested(release));
      router.resetTally();
      router.percent = ROLLOUT[0];
      router.next = app;
      this.#saveEnv('prod', { ...state, rollout: { ...release, percent: ROLLOUT[0] } });
      this.#update(id, (c) => (c.status = 'rolling'));
      this.#log('plain', `Rollout of “${title}” started at ${ROLLOUT[0]}% of traffic.`, id, 'prod');
    });
  }

  /** Watches a rollout: widen it when it is healthy, end it when it is not. */
  async tick() {
    const router = this.routers.prod;
    if (this.#ticking || !router.next || this.#closing) return;
    this.#ticking = true;
    try {
      const { live, next } = router.tally;
      const rate = (t: { requests: number; errors: number }) => (t.requests ? t.errors / t.requests : 0);
      if (next.errors >= 2 && rate(next) > rate(live) + 0.02) {
        return void (await this.undo(`${next.errors} of its first ${next.requests} requests failed.`));
      }
      if (next.requests < (this.#opts.minRequests ?? 30)) return;
      await this.#deploys.run(async () => {
        const state = this.env('prod');
        if (!state.rollout || !router.next) return;
        const percent = ROLLOUT[ROLLOUT.indexOf(state.rollout.percent) + 1];
        if (percent) {
          router.percent = percent;
          router.resetTally();
          this.#saveEnv('prod', { ...state, rollout: { ...state.rollout, percent } });
          this.#log('plain', `“${state.rollout.title}” is within limits. Rollout expanded to ${percent}%.`, state.rollout.changeId, 'prod');
        } else await this.#finish(state);
      });
    } finally { this.#ticking = false; }
  }

  async #finish(state: EnvState) {
    const router = this.routers.prod;
    const { percent: _, ...release } = state.rollout!;
    const old = router.live;
    router.live = router.next;
    router.next = null;
    router.percent = 0;
    this.#saveEnv('prod', { live: release, history: [state.live, ...state.history].slice(0, 20), rollout: null });
    await git(this.#opts.repo, ['update-ref', LIVE_REF, release.sha]);
    if (release.changeId) this.#update(release.changeId, (c) => (c.status = 'live'));
    this.#log('good', `“${release.title}” released to production.`, release.changeId, 'prod');
    if (old) { await router.drained(old); await old.stop(); }
    this.#recheckOthers();
  }

  /** What was tested was "this change on top of prod". When prod moves, that has to be tested again. */
  #recheckOthers() {
    for (const c of this.#store.all<Change>('change:')) if (c.status === 'ready' || c.status === 'failed') this.recheck(c.id);
  }

  /** Ends a rollout, or puts the previous version back if nothing is rolling out. */
  undo(reason = 'Requested by a reviewer.') {
    return this.#deploys.run(async () => {
      const router = this.routers.prod;
      const state = this.env('prod');
      if (state.rollout) {
        const { changeId, title } = state.rollout;
        const bad = router.next;
        router.next = null;
        router.percent = 0;
        this.#saveEnv('prod', { ...state, rollout: null });
        if (changeId) this.#update(changeId, (c) => (c.status = 'undone'));
        this.#log('bad', `“${title}” rolled back. ${reason} All traffic is on the previous version.`, changeId, 'prod');
        if (bad) { await router.drained(bad); await bad.stop(); }
        return;
      }
      const [previous, ...history] = state.history;
      if (!previous) throw new Refused('There is nothing to undo.');
      const app = await this.#run('prod', await this.#tested(previous));
      const old = router.live;
      router.live = app;
      this.#saveEnv('prod', { live: previous, history, rollout: null });
      await git(this.#opts.repo, ['update-ref', LIVE_REF, previous.sha]);
      if (state.live.changeId) this.#update(state.live.changeId, (c) => (c.status = 'undone'));
      this.#log('bad', `“${state.live.title}” rolled back. ${reason}`, state.live.changeId, 'prod');
      if (old) { await router.drained(old); await old.stop(); }
      this.#recheckOthers();
    });
  }

  async code(id: string): Promise<string> {
    const r = this.change(id).report;
    return r ? git(this.#opts.repo, ['diff', '--no-color', '--no-ext-diff', r.baseSha, r.sha]) : '';
  }
}

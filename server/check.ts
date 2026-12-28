import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BuildFailed, type AppConfig, type Build } from './build.ts';
import { affected, compare, replay, volatile, type Difference } from './compare.ts';
import { untestedLines } from './coverage.ts';
import { seen } from './decisions.ts';
import { LIVE_REF } from './environments.ts';
import { combine, git } from './git.ts';
import type { Records } from './records.ts';
import { runTests, start, type Running } from './runner.ts';
import type { Recorded } from './seed.ts';
import type { Report, Risk, Step } from './types.ts';

const STEPS = ['Build', 'Unit tests', 'Behavior comparison', 'Rollback check'];
type Settings = Record<string, string>;
type Replies = Awaited<ReturnType<typeof replay>>;

/** Ends a check, because of the change and not because of Verbier. */
class Failed extends Error {
  note: string;
  detail: string | null;
  constructor(note: string, problem: string, detail: string | null = null) {
    super(problem);
    this.note = note;
    this.detail = detail;
  }
}

/** A throwaway place to run versions in. Everything started here is stopped and deleted afterwards. */
class Bench {
  readonly folder = realpathSync(mkdtempSync(join(tmpdir(), 'verbier-')));
  #apps: Running[] = [];
  /** Two versions given the same data folder, one after the other, share what they saved. */
  data(name: string) {
    return join(this.folder, name);
  }
  async launch(b: Build, name: string, settings: Settings): Promise<Running> {
    mkdirSync(this.data(name), { recursive: true });
    const app = await start(b, settings, this.data(name));
    this.#apps.push(app);
    return app;
  }
  async close() {
    await Promise.all(this.#apps.map((a) => a.stop()));
    rmSync(this.folder, { recursive: true, force: true });
  }
}

/** Tests a change on top of the live version, and saves a report of everything that would be different. */
export async function check(
  records: Records,
  id: string,
  then: { review: (id: string) => void; recheck: (id: string) => void },
) {
  const { repo } = records.opts;
  const { head, title } = records.update(id, (c) => {
    Object.assign(c, { status: 'checking', problem: null, detail: null, progress: null, report: null, risk: null });
    c.steps = STEPS.map((name): Step => ({ name, state: 'waiting', note: '' }));
  });
  let at = 0;
  const step = (state: Step['state'], note = '') =>
    records.update(id, (c) => (c.steps[at] = { ...c.steps[at], state, note }));
  const next = () => {
    at++;
    step('running');
  };
  const bench = new Bench();
  try {
    step('running');
    const baseSha = await git(repo, ['rev-parse', LIVE_REF]);
    const { sha, before, after } = await versions(records, baseSha, head, title);
    step('passed', `Package ${after.digest.slice(0, 8)}`);

    next();
    const tests = after.config.tests.length ? await runTests(after, bench.data('tests')) : null;
    if (tests && !tests.ok) throw new Failed('Failed', 'Its own tests fail.', tests.output);
    step('passed', tests ? 'All pass' : 'None');

    next();
    // A project set up here can't say itself that it needs something new, so its code is asked.
    const extra = records.opts.config ? await newSettings(repo, baseSha, sha, after.config) : [];
    const settings = Object.fromEntries([...after.config.settings, ...extra].map((s) => [s, 'check']));
    const found = await behavior(records, id, bench, before, after, settings);
    const changed = affected(found.differences);
    // What runs after a build step no longer matches the lines that were written.
    const lines =
      after.config.build?.length || after.config.serve
        ? { measured: false, changed: 0, untested: [] }
        : await untestedLines(repo, baseSha, sha, after.dir, found.coverage);
    step('passed', changed ? `${changed} of ${found.asked} behave differently` : `All ${found.asked} identical`);

    next();
    const undo = await undoCheck(bench, before, found.requests, found.was, settings);
    step(undo.safe ? 'passed' : 'failed', undo.safe ? 'Yes' : 'No');

    const report: Report = {
      baseSha,
      sha,
      digest: after.digest,
      replayed: found.asked,
      same: found.asked - changed,
      aimed: found.aimed,
      unsteady: found.unsteady,
      differences: found.differences,
      measured: lines.measured,
      changedLines: lines.changed,
      untested: lines.untested,
      lessons: found.lessons,
      settings: [...after.config.settings.filter((k) => !before.config.settings.includes(k)), ...extra],
      undo,
      ...(await touched(repo, baseSha, sha, before.config, found.differences)),
    };
    const done = records.update(id, (c) => {
      // An approval covers what the person saw. If the same thing now has different values, they decide again.
      c.decisions = Object.fromEntries(
        Object.entries(c.decisions).filter(
          ([key, was]) =>
            key.startsWith('review:') || report.differences.some((d) => d.key === key && seen(d) === was.saw),
        ),
      );
      Object.assign(c, { report, risk: riskOf(report), status: 'ready' });
    });
    then.review(id);
    const needs = records.blockers(done).some((b) => b.kind !== 'staging' && b.kind !== 'review');
    records.log(needs ? 'bad' : 'good', needs ? `“${title}” needs review.` : `“${title}” passed all checks.`, id);
    if ((await git(repo, ['rev-parse', LIVE_REF])) !== baseSha) then.recheck(id); // prod moved while we worked
  } catch (err) {
    if (!(err instanceof Failed)) throw err;
    step('failed', err.note);
    records.update(id, (c) => {
      c.status = 'failed';
      c.problem = err.message;
      c.detail = err.detail;
    });
    records.log('bad', `“${title}” failed checks. ${err.message}`, id);
  } finally {
    await bench.close();
  }
}

/** Packages the live version, and the change on top of it. */
async function versions(
  records: Records,
  baseSha: string,
  head: string,
  title: string,
): Promise<{ sha: string; before: Build; after: Build }> {
  const sha = await combine(records.opts.repo, baseSha, head, `Verbier: ${title}`);
  if (!sha)
    throw records.opts.released
      ? new Failed('Clashes with the main branch', 'It clashes with a change that was merged after it was started.')
      : new Failed('Clashes with what is live', 'It clashes with a change that is already live.');
  const before = await records.build(baseSha);
  try {
    return { sha, before, after: await records.build(sha) };
  } catch (err) {
    throw err instanceof BuildFailed ? new Failed('It doesn’t build', 'It could not be built.', err.output) : err;
  }
}

/** Sends the same requests to both versions and finds what is different in the replies. */
async function behavior(records: Records, id: string, bench: Bench, before: Build, after: Build, settings: Settings) {
  // The rules and requests come from the live version, so a change can't rewrite its own exam.
  const { ignore, money, ignoreText } = before.config,
    aimed = records.aimed(id),
    lessons = records.lessons();
  const requests: Recorded[] = [...records.recording(before), ...aimed, ...lessons];
  const coverage = join(bench.data('after'), 'coverage');
  const started = await Promise.allSettled([
    bench.launch(before, 'before', settings),
    bench.launch(after, 'after', { ...settings, NODE_V8_COVERAGE: coverage }),
  ]); // wait for both, so a failure in one never leaves the other running
  const pair = started.map((s) => {
    if (s.status === 'rejected')
      throw new Failed('Would not start', `It would not start. ${(s.reason as Error).message}`);
    return s.value;
  });
  const [was, now] = await Promise.all(pair.map((a) => replay(a.port, requests)));
  await Promise.all(pair.map((a) => a.stop()));

  // The recording is known to be steady. A request Claude wrote may get a new answer each time, which would prove nothing.
  let ignored = ignore,
    steady = requests.map(() => true);
  if (aimed.length || compare(requests, was, now, ignore, money, ignoreText).some((d) => d.header)) {
    const third = await bench.launch(before, 'again', settings);
    const again = await replay(third.port, requests);
    await third.stop();
    ignored = [...ignore, ...volatile(was, again)];
    steady = requests.map(
      (r, i) => !aimed.some((a) => a === r) || !compare([r], [was[i]], [again[i]], ignored, money, ignoreText).length,
    );
  }
  const keep = <T>(all: T[]) => all.filter((_, i) => steady[i]);
  const [asked, first, second] = [keep(requests), keep(was), keep(now)];
  const differences = compare(asked, first, second, ignored, money, ignoreText, asked.length - lessons.length).map(
    (d) => {
      const from = aimed.find((a) => a === d.example);
      return from ? { ...d, aim: from.why } : d;
    },
  );
  records.store.put(
    `pages:${id}`,
    Object.fromEntries(
      differences.filter((d) => d.page !== null).map((d) => [d.page, [first[d.page!].body, second[d.page!].body]]),
    ),
  );
  const unsteady = requests.length - asked.length;
  return {
    requests,
    was,
    differences,
    coverage,
    asked: asked.length,
    aimed: aimed.length - unsteady,
    unsteady,
    lessons: lessons.length,
  };
}

/** Runs the old version against data the new version has already changed. That is what an undo really does. */
async function undoCheck(
  bench: Bench,
  before: Build,
  requests: Recorded[],
  was: Replies,
  settings: Settings,
): Promise<Report['undo']> {
  try {
    const app = await bench.launch(before, 'after', settings);
    const replies = await replay(app.port, requests);
    await app.stop();
    const failed = (r: { status: number }) => r.status >= 500 || r.status === 0;
    const broken = replies.filter((r, i) => failed(r) && !failed(was[i])).length; // what fails today anyway isn't the change's doing
    if (!broken) return { safe: true, note: 'The current version still works on data this one has touched.' };
    return {
      safe: false,
      note: `This can’t be rolled back. It changes the database in a way that breaks the version that’s live now: ${broken} of ${requests.length} requests would fail.`,
    };
  } catch {
    return {
      safe: false,
      note: 'This can’t be rolled back. It changes the database in a way that stops the version that’s live now from starting.',
    };
  }
}

/** Settings the change starts to read with no value to fall back on. */
async function newSettings(repo: string, from: string, to: string, config: AppConfig): Promise<string[]> {
  const found = new Set<string>();
  for (const line of (
    await git(repo, ['diff', '--no-color', '--no-ext-diff', from, to, '--', ':!*.md', ':!*test*'])
  ).split('\n')) {
    if (/^\+(?!\+\+)/.test(line))
      for (const m of line.matchAll(
        /process\.env(?:\.([A-Z][A-Z0-9_]+)(?!\w)|\[['"]([A-Z][A-Z0-9_]+)['"]\])(?!\s*(\?\?|\|\||\?|[!=]==?))/g,
      ))
        found.add(m[1] ?? m[2]);
  }
  const known = new Set(['PORT', 'NODE_ENV', 'HOME', 'PATH', ...config.settings, ...Object.keys(config.env ?? {})]),
    out: string[] = [];
  for (const name of found) {
    const usedBefore = () =>
      git(repo, ['grep', '-qw', name, from]).then(
        () => true,
        () => false,
      );
    if (!known.has(name) && !(await usedBefore())) out.push(name);
  }
  return out;
}

/** Which files the change touches, and which of them deserve attention. */
async function touched(
  repo: string,
  from: string,
  to: string,
  config: AppConfig,
  differences: Difference[],
): Promise<Pick<Report, 'files' | 'simpleOnly' | 'careful' | 'testsEdited'>> {
  const files = (await git(repo, ['diff', '--name-only', from, to])).split('\n').filter(Boolean);
  const covered = (rules: string[], f: string) => rules.some((r) => (r.endsWith('/') ? f.startsWith(r) : f === r));
  // Adding tests is good. Changing or removing old ones means "all tests pass" says less than it seems to.
  const testsEdited = (await git(repo, ['diff', '--numstat', from, to]))
    .split('\n')
    .map((l) => l.split('\t'))
    .filter(
      ([, removed, file]) =>
        Number(removed) > 0 && /(^|\/)(tests?|spec|__tests__)\/|\.(test|spec)\.\w+$/.test(file ?? ''),
    )
    .map(([, , file]) => file);
  return {
    files,
    testsEdited,
    careful: files.filter((f) => covered(config.careful, f)),
    simpleOnly: files.length > 0 && files.every((f) => covered(config.simple, f)) && !differences.some((d) => d.broke),
  };
}

function riskOf(r: Report): Risk {
  if (!r.undo.safe) return 'irreversible';
  if (r.careful.length || r.testsEdited.length || r.differences.some((d) => d.serious)) return 'high';
  return r.simpleOnly ? 'low' : 'medium';
}

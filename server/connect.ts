import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { build, BuildFailed, type AppConfig, type Build } from './build.ts';
import { compare, volatile } from './compare.ts';
import { git } from './git.ts';
import { replay } from './replay.ts';
import { runTests, start } from './runner.ts';
import type { Recorded } from './seed.ts';
import { suggest, type Reader } from './suggest.ts';
import { ASK, reader, understand, Unsuited } from './understand.ts';

const run = promisify(execFile);
export type Repository = { name: string; about: string; private: boolean; language: string };
export type Joining = {
  name: string;
  steps: { name: string; state: 'waiting' | 'running' | 'passed' | 'failed'; note: string }[];
  /** Why it stopped, in words for someone who didn't write the app. */
  error?: string;
  detail?: string;
  /** The finished project. */
  id?: string;
};
const STEPS = [
  'Copy the code',
  'Install what it needs',
  'Work out how it starts',
  'Start it',
  'Write test requests',
  'Test it against itself',
];

/** The repositories this login can change, newest first. */
export async function repositories(): Promise<Repository[]> {
  const { stdout } = await run(
    'gh',
    [
      'api',
      'user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member',
      '--jq',
      '[.[] | select(.archived | not) | select(.permissions.push) | {name: .full_name, about: (.description // ""), private, language: (.language // "")}]',
    ],
    { timeout: 30_000, maxBuffer: 1 << 24 },
  );
  return JSON.parse(stdout);
}

type Parts = {
  home: string;
  id: string;
  address: string;
  name: string;
  read?: Reader;
  write?: Reader;
  stop?: AbortSignal;
  show: (j: Joining) => void;
};

/** Shows how far it has come. */
class Progress {
  #job: Joining;
  #show: (j: Joining) => void;
  #at = -1;
  constructor(name: string, show: (j: Joining) => void) {
    this.#job = { name, steps: STEPS.map((name) => ({ name, state: 'waiting', note: '' })) };
    this.#show = show;
  }
  #set(step: Partial<Joining['steps'][number]>) {
    this.#job.steps[this.#at] = { ...this.#job.steps[this.#at], ...step };
    this.#show(this.#job);
  }
  note(text: string) {
    this.#set({ note: text });
  }
  /** Runs the next step. What it returns second is what the person reads. */
  async step<T>(work: () => Promise<[T, string]>): Promise<T> {
    this.#at++;
    this.#set({ state: 'running' });
    try {
      const [out, note] = await work();
      this.#set({ state: 'passed', note });
      return out;
    } catch (err) {
      this.#set({ state: 'failed', note: '' });
      throw err;
    }
  }
}

type Launch = (b: Build) => ReturnType<typeof start>;

/** Copies a project, finds out how to run it, and only keeps it if it really runs and compares cleanly with itself. */
export async function connect(p: Parts): Promise<{ guide: string | null; settings: string[] }> {
  const folder = join(p.home, p.id),
    repo = join(folder, 'repo'),
    guide = join(folder, 'guide');
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'verbier-join-')));
  let runs = 0;
  const launch: Launch = async (b) => {
    const data = join(work, String(runs++));
    mkdirSync(data);
    return start(b, Object.fromEntries(b.config.settings.map((s) => [s, 'check'])), data);
  };
  const progress = new Progress(p.name, p.show);
  mkdirSync(folder, { recursive: true });
  try {
    const sha = await progress.step(() => copy(p.address, repo));
    // A project can describe itself, in the two files Verbier would otherwise write.
    const own = await readJson<AppConfig>(repo, sha, 'verbier.json'),
      asked = await readJson<Recorded[]>(repo, sha, 'verbier/recording.json');
    const make = (config: AppConfig) => build(repo, folder, sha, config);

    const base = await progress.step(() => install(repo, sha, make));
    const config = await progress.step(async () =>
      own ? [own, 'From its own verbier.json'] : await findStart(p, base, make, launch, (text) => progress.note(text)),
    );
    const app = config.build ? await make(config) : { ...base, config };
    await progress.step(() => tryStart(app, launch, join(work, 'tests')));
    const requests = await progress.step(async () => {
      if (asked) return [asked, `${asked.length} from the project itself`];
      progress.note('Claude is reading what the app does');
      return writeRequests(app, p.write);
    });
    const steady = await progress.step(() => settleDown(app, requests, launch));

    // A project that describes itself keeps doing so, and can change that like any other code.
    if (own && asked) return { guide: null, settings: config.settings };
    mkdirSync(guide, { recursive: true });
    writeFileSync(join(guide, 'verbier.json'), JSON.stringify(config, null, 1));
    writeFileSync(join(guide, 'recording.json'), JSON.stringify(steady, null, 1));
    return { guide, settings: config.settings };
  } catch (err) {
    rmSync(folder, { recursive: true, force: true }); // only what was copied just now
    throw err;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The end of what a command printed when it failed, which is where the reason is. */
const lastLines = (err: { stderr?: unknown; message: string }, n: number) =>
  String(err.stderr ?? err.message)
    .trim()
    .split('\n')
    .slice(-n)
    .join('\n');

const readJson = <T>(repo: string, sha: string, file: string): Promise<T | null> =>
  git(repo, ['show', `${sha}:${file}`]).then(
    (text) => JSON.parse(text) as T,
    () => null,
  );

async function copy(address: string, repo: string): Promise<[string, string]> {
  // The GitHub login on this computer is used for this copy only, and nothing is saved in it.
  const helper = 'credential.https://github.com.helper=';
  const login = ['-c', helper, '-c', `${helper}!gh auth git-credential`];
  await run('git', ['clone', '-q', '--bare', ...login, '--', address, repo], {
    timeout: 300_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).catch((err) => {
    throw new Unsuited('The code could not be copied from GitHub.', lastLines(err, 1));
  });
  const head = await git(repo, ['rev-parse', 'HEAD']).catch(() => {
    throw new Unsuited('This repository is empty.');
  });
  const files = await git(repo, ['ls-tree', '-r', '--name-only', head]);
  return [head, `${files.split('\n').length} files`];
}

async function install(
  repo: string,
  sha: string,
  make: (config: AppConfig) => Promise<Build>,
): Promise<[Build, string]> {
  await git(repo, ['cat-file', '-e', `${sha}:package.json`]).catch(() => {
    throw new Unsuited('Verbier can only run Node.js apps for now, and this project has no package.json at its top.');
  });
  const blank: AppConfig = { start: [], tests: [], settings: [], ignore: [], careful: [], simple: [] };
  const base = await make(blank).catch((err) => {
    throw new Unsuited('What the app needs could not be installed.', lastLines(err, 5));
  });
  const installed = base.read.length > 1;
  if (!installed && /"dependencies"\s*:\s*\{\s*"/.test(readFileSync(join(base.dir, 'package.json'), 'utf8')))
    throw new Unsuited(
      'It uses packages but has no package-lock.json, so there is no way to install the same ones every time. Run npm install and commit that file.',
    );
  return [base, installed ? 'Exactly what its lockfile says' : 'Nothing to install'];
}

/** Asks Claude how the app starts and tries the answer. What went wrong is part of the next question. */
async function findStart(
  p: Parts,
  base: Build,
  make: (config: AppConfig) => Promise<Build>,
  launch: Launch,
  note: (text: string) => void,
): Promise<[AppConfig, string]> {
  let again = '';
  for (let tries = 1; ; tries++) {
    note(tries > 1 ? 'Claude is trying another way' : 'Claude is reading the code');
    let found: AppConfig | undefined;
    try {
      found = understand(await (p.read ?? reader(p.stop))(base.dir, ASK(again)), base.dir);
      if (found.build) note('Building it');
      const made = found.build ? await make(found) : { ...base, config: found };
      if (found.serve && !existsSync(join(made.dir, found.serve)))
        throw new Error(`The build made no folder called "${found.serve}".`);
      await (await launch(made)).stop();
      const how = found.serve ? `the pages in ${found.serve}` : `node ${found.start.join(' ')}`;
      return [found, `${found.build ? 'Built first, then ' : ''}${how}`];
    } catch (err) {
      if (err instanceof Unsuited || p.stop?.aborted) throw err;
      const why = err instanceof BuildFailed ? `The build failed:\n${err.output.slice(-2000)}` : (err as Error).message;
      if (tries === 3)
        throw new Unsuited(
          'Claude could not get this app to start by itself. It may need another service or the internet.',
          why,
        );
      const { build, serve, start, env, health } = found ?? {};
      const tried = found ? JSON.stringify({ build, serve, start, env, health }) : 'your last answer';
      again += `\n\nThis was tried and didn’t work:\n${tried}\n${why.slice(0, 1500)}\nFind the cause in the code before you answer.`;
    }
  }
}

async function tryStart(app: Build, launch: Launch, data: string): Promise<[null, string]> {
  await (await launch(app)).stop().catch(() => {});
  if (!app.config.tests.length) return [null, 'It starts. It has no tests of its own that can run here'];
  if ((await runTests(app, data)).ok) return [null, 'It starts, and its own tests pass'];
  // Tests that fail before any change say nothing about a change.
  app.config.tests = [];
  return [null, 'It starts. Its own tests don’t pass here even without a change, so they aren’t used'];
}

async function writeRequests({ dir, config }: Build, read?: Reader): Promise<[Recorded[], string]> {
  const first: Recorded = { method: 'GET', path: config.health ?? '/' };
  const how = config.serve
    ? `a plain web server for the finished pages in ${config.serve}`
    : `node ${config.start.join(' ')}`;
  const notes = `${how}, on empty data${config.env ? `, with ${JSON.stringify(config.env)}` : ''}`;
  const more = await suggest(dir, [first], { limit: 60, notes, ...(read && { read }) });
  return [[first, ...more], `${more.length + 1} requests`];
}

/** Compares the app with itself, leaves out whatever changes by itself, and makes sure that nothing else does. */
async function settleDown(app: Build, requests: Recorded[], launch: Launch): Promise<[Recorded[], string]> {
  const { config } = app;
  const round = async (asked: Recorded[]) => {
    const running = await launch(app);
    try {
      return await replay(running.port, asked);
    } finally {
      await running.stop();
    }
  };
  const was = await round(requests);
  if (was.every((r) => r.status === 0)) throw new Unsuited('It started, and then didn’t answer a single request.');
  await new Promise((r) => setTimeout(r, 1100)); // so that clocks move on
  const again = await round(requests);

  // A field that changes on its own can't show anything. A page or a status that does takes the whole request with it.
  const noisy = requests
    .flatMap((r, i) => compare([r], [was[i]], [again[i]], []))
    .filter((d) => !d.header && !d.broke)
    .flatMap((d) => d.fields.map((f) => f.field))
    .filter((f) => f !== 'page' && f !== 'reply status' && !f.endsWith(' order'))
    .map((f) => f.split('.').at(-1)!)
    .filter((f) => !config.money?.includes(f) && !/^\d+$/.test(f));
  config.ignore = [...new Set([...config.ignore, ...volatile(was, again), ...noisy])];

  const { ignore, money, ignoreText } = config;
  const steady = requests.filter((r, i) => !compare([r], [was[i]], [again[i]], ignore, money, ignoreText).length);
  if (steady.length < 3)
    throw new Unsuited(
      'It answers almost everything differently each time, so comparing two versions of it would prove nothing.',
    );
  const left = compare(steady, await round(steady), await round(steady), ignore, money, ignoreText);
  if (left.length)
    throw new Unsuited(
      'The same version gave different answers to the same requests, so comparing two versions of it would prove nothing.',
      left.map((d) => d.title).join('\n'),
    );
  const dropped = requests.length - steady.length;
  const note = dropped ? `. ${dropped} left out because they change by themselves` : '';
  return [steady, `${steady.length} requests, the same answers every time${note}`];
}

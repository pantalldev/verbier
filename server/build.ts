import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { contain } from './isolate.ts';

const run = promisify(execFile);

export type AppConfig = {
  /** Arguments for Node, for example ["src/server.ts"]. */
  start: string[];
  tests: string[];
  /** Steps that turn the code into something that runs, each a list of arguments for Node. They run once per version, in the sandbox. */
  build?: string[][];
  /** The folder of finished pages, for a site with no server of its own. Used in place of start. */
  serve?: string;
  /** Settings the app always gets. {data} becomes its private folder and {app} its code. */
  env?: Record<string, string>;
  health?: string;
  /** Settings a person has to provide for each environment. */
  settings: string[];
  ignore: string[];
  /** Patterns removed from pages before comparing, such as clock times. */
  ignoreText?: string[];
  money?: string[];
  careful: string[];
  simple: string[];
};
export type Build = { sha: string; dir: string; digest: string; config: AppConfig; read: string[] };

type Entry = { path: string; link: boolean };
function entries(dir: string): Entry[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e): Entry[] =>
      e.isDirectory() ? entries(join(dir, e.name)) : [{ path: join(dir, e.name), link: e.isSymbolicLink() }],
    )
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

export function digestOf(dir: string): string {
  const hash = createHash('sha256');
  for (const { path, link } of entries(dir))
    hash
      .update(relative(dir, path))
      .update('\0')
      .update(link ? readlinkSync(path) : readFileSync(path))
      .update('\0');
  return hash.digest('hex');
}

/** Installs exactly what the lockfile says, once. Versions with the same lockfile share it. Install scripts never run. */
async function dependencies(from: string, home: string): Promise<string | null> {
  const lock = join(from, 'package-lock.json');
  if (!existsSync(lock)) return null;
  const hash = createHash('sha256').update(readFileSync(lock)).digest('hex').slice(0, 16);
  const dir = join(home, hash);
  if (!existsSync(dir)) {
    const tmp = `${dir}.partial`;
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    for (const f of ['package.json', 'package-lock.json']) copyFileSync(join(from, f), join(tmp, f));
    await run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline'], {
      cwd: tmp,
      timeout: 180_000,
      maxBuffer: 1 << 24,
    });
    renameSync(tmp, dir);
  }
  return dir;
}

/** Its own steps didn't work. That is about the change, not about Verbier. */
export class BuildFailed extends Error {
  output: string;
  constructor(output: string) {
    super('It could not be built.');
    this.output = output;
  }
}

/** Runs a project's own build steps on a private copy, with no internet and nothing else to reach. */
async function make(steps: string[][], code: string, room: string) {
  for (const args of steps) {
    const command = contain(args, { read: [code], write: room });
    await run(command.file, command.args, {
      cwd: code,
      timeout: 300_000,
      maxBuffer: 1 << 26,
      env: {
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
        HOME: room,
        TMPDIR: join(room, 'tmp'),
        CI: '1',
        NODE_ENV: 'production',
        NO_COLOR: '1',
        ASTRO_TELEMETRY_DISABLED: '1',
        NEXT_TELEMETRY_DISABLED: '1',
      },
    }).catch((err) => {
      throw new BuildFailed(
        `${err.stdout ?? ''}\n${err.stderr ?? ''}`.trim().slice(-4000) ||
          (err.killed ? 'It took longer than five minutes.' : String(err.message)),
      );
    });
  }
}

/** Unpacks one commit into a read-only folder. The same folder is used in every environment. */
export async function build(repo: string, home: string, sha: string, outside?: AppConfig): Promise<Build> {
  const steps = outside
    ? outside.build
    : await run('git', ['-C', repo, 'show', `${sha}:verbier.json`]).then(
        ({ stdout }) => (JSON.parse(stdout) as AppConfig).build,
        () => undefined,
      );
  const dir = join(
    home,
    'builds',
    steps?.length ? `${sha}-${createHash('sha256').update(JSON.stringify(steps)).digest('hex').slice(0, 8)}` : sha,
  );
  if (!existsSync(dir)) {
    const room = `${dir}.partial`,
      tmp = join(room, 'code');
    rmSync(room, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    await run('git', ['-C', repo, 'archive', '--format=tar', '-o', `${tmp}.tar`, sha]);
    await run('tar', ['-xf', `${tmp}.tar`, '-C', tmp]);
    rmSync(`${tmp}.tar`);
    const deps = await dependencies(tmp, join(home, 'deps'));
    if (steps?.length) {
      // Build tools write next to their packages, so they get a copy. On a Mac this takes no extra space.
      const modules = join(tmp, 'node_modules');
      if (deps) await run('cp', [process.platform === 'darwin' ? '-Rc' : '-R', join(deps, 'node_modules'), modules]);
      try {
        await make(steps, tmp, room);
      } catch (err) {
        rmSync(room, { recursive: true, force: true });
        throw err;
      }
      rmSync(modules, { recursive: true, force: true });
    }
    for (const e of entries(tmp)) if (!e.link) chmodSync(e.path, 0o444);
    if (deps) symlinkSync(join(deps, 'node_modules'), join(tmp, 'node_modules'));
    renameSync(tmp, dir); // appears complete or not at all
    rmSync(room, { recursive: true, force: true });
  }
  const modules = join(dir, 'node_modules');
  const config: AppConfig = outside ?? JSON.parse(readFileSync(join(dir, 'verbier.json'), 'utf8'));
  return { sha, dir, digest: digestOf(dir), config, read: existsSync(modules) ? [dir, realpathSync(modules)] : [dir] };
}

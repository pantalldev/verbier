import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export type AppConfig = {
  /** Arguments for Node, for example ["src/server.ts"]. */
  start: string[];
  tests: string[];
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
    .flatMap((e): Entry[] => (e.isDirectory() ? entries(join(dir, e.name)) : [{ path: join(dir, e.name), link: e.isSymbolicLink() }]))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

export function digestOf(dir: string): string {
  const hash = createHash('sha256');
  for (const { path, link } of entries(dir)) hash.update(relative(dir, path)).update('\0').update(link ? readlinkSync(path) : readFileSync(path)).update('\0');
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
    await run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline'], { cwd: tmp, timeout: 180_000, maxBuffer: 1 << 24 });
    renameSync(tmp, dir);
  }
  return dir;
}

/** Unpacks one commit into a read-only folder. The same folder is used in every environment. */
export async function build(repo: string, home: string, sha: string, outside?: AppConfig): Promise<Build> {
  const dir = join(home, 'builds', sha);
  if (!existsSync(dir)) {
    const tmp = `${dir}.partial`;
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    await run('git', ['-C', repo, 'archive', '--format=tar', '-o', `${tmp}.tar`, sha]);
    await run('tar', ['-xf', `${tmp}.tar`, '-C', tmp]);
    rmSync(`${tmp}.tar`);
    const deps = await dependencies(tmp, join(home, 'deps'));
    for (const e of entries(tmp)) if (!e.link) chmodSync(e.path, 0o444);
    if (deps) symlinkSync(join(deps, 'node_modules'), join(tmp, 'node_modules'));
    renameSync(tmp, dir); // appears complete or not at all
  }
  const modules = join(dir, 'node_modules');
  const config: AppConfig = outside ?? JSON.parse(readFileSync(join(dir, 'verbier.json'), 'utf8'));
  return { sha, dir, digest: digestOf(dir), config, read: existsSync(modules) ? [dir, realpathSync(modules)] : [dir] };
}

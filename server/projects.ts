import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppConfig } from './build.ts';
import { connect, type Joining } from './connect.ts';
import { Engine } from './engine.ts';
import { git } from './git.ts';
import { mergedAs, openPulls, postComment, slug } from './pulls.ts';
import type { Options } from './records.ts';
import { Releases } from './releases.ts';
import { demoSettings, seed, type Recorded } from './seed.ts';
import { Traffic } from './traffic.ts';
import { Unsuited } from './understand.ts';

export const home = process.env.VERBIER_DATA ?? fileURLToPath(new URL('../.data', import.meta.url));
type Entry = {
  id: string;
  name: string;
  guide: string | null;
  /** Post results on its pull requests, from the GitHub login on this computer. */
  comments?: true;
  /** The repository that says what runs where, when GitHub does the releasing: "owner/name", and this app's folder in it. */
  deploy?: { repo: string; folder: string };
};
export type Project = {
  id: string;
  name: string;
  engine: Engine;
  traffic: Traffic;
  github: string | null;
  releases: Releases | null;
};

const list = join(home, 'projects.json');
const entries = (): Entry[] => (existsSync(list) ? JSON.parse(readFileSync(list, 'utf8')) : []);

/** Takes a private copy of a repository. The original is only ever read. */
export async function add(from: string, guide?: string) {
  const github = slug(from),
    base = basename(from)
      .replace(/\.git$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-');
  const id = base === 'corner-shop' && github ? `${base}-github` : base;
  if (id === 'corner-shop' || entries().some((e) => e.id === id)) throw new Error(`${id} is already here.`);
  const folder = join(home, id);
  mkdirSync(folder, { recursive: true });
  const source = existsSync(from) ? resolve(from) : from;
  await git(home, ['clone', '-q', '--bare', '--no-hardlinks', '--', source, join(folder, 'repo')]);
  const config = guide ? JSON.parse(readFileSync(join(guide, 'verbier.json'), 'utf8')) : null;
  writeFileSync(
    list,
    JSON.stringify(
      [...entries(), { id, name: config?.name ?? github ?? id, guide: guide ? resolve(guide) : null }],
      null,
      1,
    ),
  );
  return id;
}

/** Starts one project. Its place in the list decides which ports it gets. */
async function openOne(p: Entry & Partial<Options>, i: number, port: number, traffic: boolean): Promise<Project> {
  const repo = join(home, p.id, 'repo');
  const read = <T>(file: string): T | undefined =>
    p.guide ? JSON.parse(readFileSync(join(p.guide, file), 'utf8')) : undefined;
  const recording = read<Recorded[]>('recording.json');
  const github = slug(await git(repo, ['remote', 'get-url', 'origin']).catch(() => ''));
  const main = await git(repo, ['symbolic-ref', '--short', 'HEAD']);
  const releases =
    github && p.deploy
      ? new Releases({
          app: github,
          appRepo: repo,
          main,
          deploy: p.deploy.repo,
          folder: p.deploy.folder,
          data: join(home, p.id),
          merged: () => engine.snapshot().changes.flatMap((c) => c.pull?.merged ?? []),
        })
      : null;
  const engine: Engine = new Engine({
    ...(releases && {
      released: {
        settings: () => {
          const at = releases.view()?.envs;
          return at ? { staging: at.staging.settings, prod: at.production.settings } : null;
        },
      },
    }),
    ...(github && {
      mergedAs: (n: number) => mergedAs(github, n),
      pulls: () => openPulls(repo, github),
      ...(p.comments && { post: (n: number, text: string) => postComment(github, n, text) }),
    }),
    data: join(home, p.id),
    repo,
    main,
    follow: p.id !== 'corner-shop',
    config: read<AppConfig>('verbier.json'),
    recording,
    settings: p.settings,
    ports: { staging: port + 20 + i, prod: port + 30 + i },
  });
  await engine.open();
  releases?.start();
  // For real projects, pretend visitors only look at pages. They never create anything.
  const pages = recording?.filter((r) => r.method === 'GET').map((r) => r.path);
  const visitors = new Traffic(() => engine.ports.prod, pages);
  visitors.set(traffic && !releases);
  return { id: p.id, name: p.name, engine, traffic: visitors, github, releases };
}

const DEMO: Entry & Partial<Options> = {
  id: 'corner-shop',
  name: 'Corner Shop (demo)',
  guide: null,
  settings: demoSettings,
};
export async function openAll(port: number, traffic: boolean): Promise<Project[]> {
  mkdirSync(home, { recursive: true });
  await seed(join(home, 'corner-shop', 'repo'));
  return Promise.all([DEMO, ...entries()].map((p, i) => openOne(p, i, port, traffic)));
}

/** Adds a repository from GitHub and starts following it. */
export async function joinUp(
  name: string,
  comments: boolean,
  port: number,
  traffic: boolean,
  show: (j: Joining) => void,
  stop?: AbortSignal,
  more: Partial<Parameters<typeof connect>[0]> = {},
): Promise<Project> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(name)) throw new Unsuited('That isn’t the name of a repository.');
  const had = entries(),
    taken = (id: string) =>
      id === 'corner-shop' || had.some((e) => e.id === id) || existsSync(join(home, id, 'verbier.db')),
    base = name
      .split('/')[1]
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-');
  const id = [base, `${base}-github`, name.toLowerCase().replace(/[^a-z0-9-]+/g, '-')].find((x) => !taken(x));
  if (!id) throw new Unsuited('That project is already here.');
  for (const e of had)
    if (slug(await git(join(home, e.id, 'repo'), ['remote', 'get-url', 'origin']).catch(() => '')) === name)
      throw new Unsuited('That project is already here.');
  rmSync(join(home, id), { recursive: true, force: true }); // left by an attempt that was cut short
  const { guide, settings } = await connect({
    home,
    id,
    name,
    address: `https://github.com/${name}.git`,
    show,
    stop,
    ...more,
  });
  const given = Object.fromEntries(settings.map((s) => [s, 'check']));
  const entry: Entry & Partial<Options> = { id, name, guide, ...(comments && { comments: true as const }) };
  const project = await openOne({ ...entry, settings: { staging: given, prod: given } }, had.length + 1, port, traffic);
  writeFileSync(list, JSON.stringify([...had, entry], null, 1));
  return project;
}

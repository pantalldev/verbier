import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppConfig } from './build.ts';
import { Engine, type Options } from './engine.ts';
import { git } from './git.ts';
import { mergedAs, openPulls, postComment, slug } from './pulls.ts';
import { Releases } from './releases.ts';
import { demoSettings, seed, type Recorded } from './seed.ts';
import { Traffic } from './traffic.ts';

export const home = process.env.VERBIER_DATA ?? fileURLToPath(new URL('../.data', import.meta.url));
type Entry = { id: string; name: string; guide: string | null;
  /** Post results on its pull requests, from the GitHub login on this computer. */
  comments?: true;
  /** The repository that says what runs where, when GitHub does the releasing: "owner/name", and this app's folder in it. */
  deploy?: { repo: string; folder: string } };
export type Project = { id: string; name: string; engine: Engine; traffic: Traffic; github: string | null; releases: Releases | null };

const list = join(home, 'projects.json');
const entries = (): Entry[] => (existsSync(list) ? JSON.parse(readFileSync(list, 'utf8')) : []);

/** Takes a private copy of a repository. The original is only ever read. */
export async function add(from: string, guide?: string) {
  const github = slug(from), base = basename(from).replace(/\.git$/, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-');
  const id = base === 'corner-shop' && github ? `${base}-github` : base;
  if (id === 'corner-shop' || entries().some((e) => e.id === id)) throw new Error(`${id} is already here.`);
  const folder = join(home, id);
  mkdirSync(folder, { recursive: true });
  const source = existsSync(from) ? resolve(from) : from;
  await git(home, ['clone', '-q', '--bare', '--no-hardlinks', '--', source, join(folder, 'repo')]);
  const config = guide ? JSON.parse(readFileSync(join(guide, 'verbier.json'), 'utf8')) : null;
  writeFileSync(list, JSON.stringify([...entries(), { id, name: config?.name ?? github ?? id, guide: guide ? resolve(guide) : null }], null, 1));
  return id;
}

export async function openAll(port: number, traffic: boolean): Promise<Project[]> {
  mkdirSync(home, { recursive: true });
  const shop = join(home, 'corner-shop');
  await seed(join(shop, 'repo'));
  const all: (Entry & Partial<Options>)[] = [{ id: 'corner-shop', name: 'Corner Shop (demo)', guide: null, settings: demoSettings }, ...entries()];
  return Promise.all(all.map(async (p, i) => {
    const repo = join(home, p.id, 'repo');
    const read = <T>(file: string): T | undefined => (p.guide ? JSON.parse(readFileSync(join(p.guide, file), 'utf8')) : undefined);
    const recording = read<Recorded[]>('recording.json');
    const github = slug(await git(repo, ['remote', 'get-url', 'origin']).catch(() => ''));
    const main = await git(repo, ['symbolic-ref', '--short', 'HEAD']);
    const releases = github && p.deploy ? new Releases({ app: github, appRepo: repo, main, deploy: p.deploy.repo, folder: p.deploy.folder, data: join(home, p.id), merged: () => engine.snapshot().changes.flatMap((c) => c.pull?.merged ?? []) }) : null;
    const engine: Engine = new Engine({
      ...(releases && { released: { settings: () => { const at = releases.view()?.envs; return at ? { staging: at.staging.settings, prod: at.production.settings } : null; } } }),
      ...(github && { mergedAs: (n: number) => mergedAs(github, n), pulls: () => openPulls(repo, github), ...(p.comments && { post: (n: number, text: string) => postComment(github, n, text) }) }),
      data: join(home, p.id), repo, main, follow: p.id !== 'corner-shop',
      config: read<AppConfig>('verbier.json'), recording, settings: p.settings, ports: { staging: port + 20 + i, prod: port + 30 + i },
    });
    await engine.open();
    releases?.start();
    // For real projects, pretend visitors only look at pages. They never create anything.
    const pages = recording?.filter((r) => r.method === 'GET').map((r) => r.path);
    const visitors = new Traffic(() => engine.ports.prod, pages);
    visitors.set(traffic && !releases);
    return { id: p.id, name: p.name, engine, traffic: visitors, github, releases };
  }));
}

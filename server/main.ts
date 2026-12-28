import { existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Refused } from './records.ts';
import { isolation } from './isolate.ts';
import { repositories, type Joining } from './connect.ts';
import { joinUp, openAll, type Project } from './projects.ts';
import { Declined } from './releases.ts';
import type { EnvName } from './types.ts';
import { Unsuited } from './understand.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const port = Number(process.env.VERBIER_PORT ?? 4100);
const web = join(root, 'web/dist');
const traffic = process.env.VERBIER_TRAFFIC !== 'off';
const projects = await openAll(port, traffic);
const find = (id: string): Project => {
  const p = projects.find((p) => p.id === id);
  if (!p) throw new Refused('There is no project with that name.');
  return p;
};

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.svg': 'image/svg+xml',
};
const watchers = new Map<ServerResponse, Project>();
const names = () => projects.map(({ id, name, github }) => ({ id, name, ...(github && { github }) }));
const state = (p: Project) =>
  `data: ${JSON.stringify({ ...p.engine.snapshot(), ...(p.releases && { releases: p.releases.view() ?? 'reading' }), traffic: p.traffic.on, project: p.id, projects: names(), isolation })}\n\n`;
const push = () => {
  for (const [w, p] of watchers) w.write(state(p));
};
let soon: NodeJS.Timeout | undefined;
const refresh = () =>
  (soon ??= setTimeout(() => {
    soon = undefined;
    push();
  }, 60));
const listen = (p: Project) => {
  p.engine.on('update', refresh);
  p.releases?.on('update', refresh);
};
projects.forEach(listen);

/** The project being added, one at a time. */
let joining: Joining | null = null;
const halt = new AbortController();
function startJoining(name: string, comments: boolean) {
  if (joining && !joining.error && !joining.id) throw new Refused('Another project is still being added.');
  joining = { name, steps: [] };
  joinUp(name, comments, port, traffic, (j) => (joining = structuredClone(j)), halt.signal)
    .then((p) => {
      projects.push(p);
      listen(p);
      joining = { ...joining!, id: p.id };
    })
    .catch((err) => {
      if (!(err instanceof Unsuited)) console.error(err);
      joining = {
        ...joining!,
        error: err instanceof Unsuited ? err.message : `It didn’t finish: ${err.message}`,
        ...(err.detail && { detail: err.detail }),
      };
    });
}
const beat = setInterval(push, 1000);

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let text = '';
  for await (const c of req) {
    text += c;
    if (text.length > 20_000) throw new Refused('That is too long.');
  }
  try {
    return JSON.parse(text || '{}');
  } catch {
    throw new Refused('That request wasn’t readable.');
  }
}
const envName = (v: unknown): EnvName => {
  if (v === 'staging' || v === 'prod') return v;
  throw new Refused('Unknown environment.');
};

type Body = Record<string, unknown>;
/** What can be done with one change. */
const CHANGE: Record<string, (p: Project, id: string, b: Body) => unknown> = {
  decide: ({ engine }, id, b) => {
    const verdict = b.verdict === 'expected' || b.verdict === 'wrong' ? b.verdict : null;
    engine.decide(id, String(b.key), verdict, String(b.why ?? ''));
  },
  merge: async (p, id) => {
    const m = p.engine.mergeable(id);
    await line(p).merge(m.number, m.head, m.title);
    await p.engine.scan().catch(() => {});
    lookAgain(p);
  },
  staging: ({ engine }, id) => engine.toStaging(id),
  ship: ({ engine }, id) => engine.ship(id),
  try: ({ engine }, id, b) => (b.on === false ? engine.stopTrial(id) : engine.tryOut(id)),
  ask: ({ engine }, id, b) => engine.ask(id, String(b.question ?? '')),
  harder: ({ engine }, id) => engine.harder(id),
  review: ({ engine }, id) => engine.reviewAgain(id),
  fix: ({ engine }, id, b) => engine.fix(id, String(b.note ?? '')),
  back: ({ engine }, id, b) => engine.sendBack(id, String(b.note ?? '')),
};
/** What can be done with a whole project. */
const PROJECT: Record<string, (p: Project, b: Body) => unknown> = {
  undo: ({ engine }) => engine.undo(),
  traffic: ({ traffic }, b) => traffic.set(b.on === true),
  setting: ({ engine }, b) => engine.setSetting(envName(b.env), String(b.key), String(b.value ?? '')),
  release: (p, b) => {
    if (b.to !== 'staging' && b.to !== 'production') throw new Refused('Unknown environment.');
    return line(p).release(b.to, typeof b.digest === 'string' ? b.digest : undefined);
  },
  finish: async (p, b) => {
    await line(p).finish(Number(b.number));
    lookAgain(p);
  },
  cancel: (p, b) => line(p).cancel(Number(b.number)),
};
function line({ releases }: Project) {
  if (!releases) throw new Refused('This project isn’t released through GitHub.');
  return releases;
}
/** GitHub has just been told to do something. The page shows it as soon as it is there. */
const lookAgain = (p: Project) => void p.releases?.look().catch(() => {});

async function act(project: Project, path: string, b: Body) {
  const [, id, verb] = /^\/change\/([^/]+)\/(\w+)$/.exec(path) ?? [];
  const known = (list: object, name: string) => Object.hasOwn(list, name);
  if (verb && known(CHANGE, verb)) await CHANGE[verb](project, decodeURIComponent(id), b);
  else if (known(PROJECT, path.slice(1))) await PROJECT[path.slice(1)](project, b);
  else throw new Refused('Unknown action.');
}

const server = createServer(async (req, res) => {
  const json = (status: number, out: unknown) =>
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(out));
  try {
    // Only this machine, and only our own page: stops other websites from pressing the buttons.
    if (![`localhost:${port}`, `127.0.0.1:${port}`].includes(req.headers.host ?? ''))
      return json(403, { error: 'Not allowed.' });
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (req.method === 'POST') {
      if (req.headers['x-verbier'] !== '1') return json(403, { error: 'Not allowed.' });
      if (path === '/join') {
        const b = await body(req);
        startJoining(String(b.name ?? ''), b.comments === true);
        return json(200, { ok: true });
      }
      const [, id, rest] = /^\/api\/([^/]+)(\/.+)$/.exec(path) ?? [];
      await act(find(id), rest ?? '', await body(req));
      push();
      return json(200, { ok: true });
    }
    if (path === '/join') return json(200, { joining });
    if (path === '/repositories')
      return json(200, {
        repositories: (await repositories()).filter((r) => !projects.some((p) => p.github === r.name)),
      });
    const [, id, rest = ''] = /^\/api\/([^/]+)(\/.+)$/.exec(path) ?? [];
    if (rest === '/live') {
      const project = id === 'first' ? projects[0] : find(id);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }).write(state(project));
      watchers.set(res, project);
      return void res.once('close', () => watchers.delete(res));
    }
    const [, change, what, n] = /^\/change\/([^/]+)\/(code|page|brief)(?:\/(\d+))?$/.exec(rest) ?? [];
    if (what === 'code') return json(200, { code: await find(id).engine.code(decodeURIComponent(change)) });
    if (what === 'brief') return json(200, { brief: find(id).engine.brief(decodeURIComponent(change)) });
    if (what === 'page')
      return json(
        200,
        Object.fromEntries(
          (['before', 'after'] as const).map((side) => [
            side,
            find(id).engine.page(decodeURIComponent(change), Number(n), side) ?? '',
          ]),
        ),
      );
    const file = join(web, normalize(path === '/' ? '/index.html' : path));
    if (!file.startsWith(web) || !existsSync(file) || !extname(file)) return void res.writeHead(404).end('Not found');
    res
      .writeHead(200, {
        'content-type': types[extname(file)] ?? 'application/octet-stream',
        'content-security-policy':
          "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://raw.githubusercontent.com; frame-src 'self' http://127.0.0.1:*; frame-ancestors 'none'",
      })
      .end(readFileSync(file));
  } catch (err) {
    if (err instanceof Refused || err instanceof Declined) return json(409, { error: err.message });
    console.error(err);
    json(500, { error: 'Something went wrong. The details are in the terminal.' });
  }
});
server.listen(port, '127.0.0.1', () => console.log(`Verbier is at http://localhost:${port}`));

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    halt.abort();
    for (const p of projects) p.traffic.set(false);
    clearInterval(beat);
    server.close();
    server.closeAllConnections();
    await Promise.all(projects.flatMap((p) => [p.engine.close(), p.releases?.close()]));
    process.exit(0);
  });

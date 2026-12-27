import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { quoteKey, type Demo, type Frame, type Version } from '../web/src/demo.ts';
import { Engine } from './engine.ts';
import { demoSettings, seed } from './seed.ts';
import { Traffic } from './traffic.ts';
import type { Change } from './types.ts';

// Records a real run on the sample shop for the public demo: real checks, real rollouts and Claude's real replies.
// Takes about ten minutes and uses your own Claude login. Only ever runs the sample shop.
const QUESTIONS = ['What would a customer notice?', 'What is the worst that could happen?', 'What should I try before releasing it?'];
const FREE = 'Offer free shipping in the US on orders over $50. Right now it starts at $100.';
const VAGUE = 'Make the shipping better please';
const REPLY = 'Make it clearer. Under the price, tell US customers how much more they need to spend to get free shipping. Don’t change any prices.';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'verbier-demo-')));
const say = (text: string) => console.log(`${new Date().toLocaleTimeString()}  ${text}`);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, check: () => boolean, minutes = 10) {
  const end = Date.now() + minutes * 60_000;
  while (!check()) { if (Date.now() > end) throw new Error(`Gave up waiting for ${what}`); await pause(100); }
}
/** Claude is limited to three at once, to leave the computer usable. */
let free = 3;
async function turn<T>(job: () => Promise<T>): Promise<T> {
  while (!free) await pause(100);
  free--;
  try { return await job(); } finally { free++; }
}

async function shop(name: string) {
  const data = join(root, name), repo = join(data, 'repo');
  await seed(repo);
  const engine = new Engine({ data, repo, settings: demoSettings });
  await engine.open();
  const visitors = new Traffic(() => engine.ports.prod);
  visitors.set(true);
  await engine.settled();
  return { engine, close: () => { visitors.set(false); return engine.close(); } };
}

/** Films one change until it settles. */
async function film(engine: Engine, id: string, done: (c: Change) => boolean): Promise<Frame[]> {
  const start = Date.now(), first = Math.floor(start / 1000), frames: Frame[] = [];
  const logged = new Set(engine.snapshot().events.map((e) => `${e.at}${e.text}`));
  let last = '', second = first;
  for (;;) {
    const s = engine.snapshot(), c = s.changes.find((c) => c.id === id)!, { rollout, tally, seconds } = s.envs.prod;
    const rolling = c.status === 'rolling' || c.status === 'live' || c.status === 'undone';
    const events = s.events.filter((e) => e.change === id && !logged.has(`${e.at}${e.text}`)).reverse();
    events.forEach((e) => logged.add(`${e.at}${e.text}`));
    const past = rolling ? seconds.filter((x) => x.at > second && x.at < Math.floor(Date.now() / 1000)) : [];
    second = past.at(-1)?.at ?? second;
    const now = { status: c.status, progress: c.progress, steps: c.steps, percent: rollout?.changeId === id ? rollout.percent : null, tally: rolling ? structuredClone(tally) : { live: { requests: 0, errors: 0 }, next: { requests: 0, errors: 0 } }, seconds: past.map((x) => ({ ...x, at: x.at - first })), events: events.map(({ tone, text, env }) => ({ tone, text, env })) };
    if (JSON.stringify(now) !== last) frames.push({ ms: Date.now() - start, ...now });
    last = JSON.stringify(now);
    if (done(c)) return frames;
    if (Date.now() - start > 10 * 60_000) throw new Error(`Gave up filming ${id}`);
    await pause(250);
  }
}

const post = (port: number, body: unknown) => fetch(`http://127.0.0.1:${port}/quote`, { method: 'POST', body: JSON.stringify(body) }).then(async (r): Promise<[number, unknown]> => [r.status, await r.json()]);
async function visit(port: number): Promise<Version['shop']> {
  const page = await (await fetch(`http://127.0.0.1:${port}/`)).text();
  const quotes: Version['shop']['quotes'] = {};
  for (const sku of ['mug', 'lamp', 'chair', 'desk']) for (const qty of [1, 2, 3, 4, 5]) for (const [country, postcode] of [['US', ''], ['DE', ''], ['GB', ''], ['GB', 'SW1A 1AA'], ['GB', 'IV2 3BW']]) for (const code of page.includes('name="code"') ? ['', 'SAVE10'] : ['']) {
    const body = { items: [{ sku, qty }], country, ...(postcode && { postcode }), ...(code && { code }) };
    quotes[quoteKey(body)] = await post(port, body);
  }
  return { page, quotes };
}

const rest = (c: Change) => !['queued', 'checking', 'fixing'].includes(c.status) && (c.status !== 'sent_back' || !!c.problem);
let today: Version['shop'] | undefined;
/** What the page shows about one set of findings. */
async function findings(engine: Engine, id: string): Promise<Pick<Version, 'change' | 'pages' | 'answers'>> {
  const change = structuredClone(engine.change(id)), since = Date.now();
  const pages = Object.fromEntries((change.report?.differences ?? []).flatMap((d) => (d.page === null ? [] : [[d.page, { before: engine.page(id, d.page, 'before')!, after: engine.page(id, d.page, 'after')! }]])));
  for (const q of QUESTIONS) await turn(async () => { engine.ask(id, q); await until('an answer', () => engine.answers(id).every((a) => a.answer)); });
  return { change, pages, answers: engine.answers(id).filter((a) => a.at >= since && !a.failed) };
}

async function capture(engine: Engine, id: string, writing: Frame[] | null = null): Promise<Version> {
  await engine.tryOut(id);
  const { before, after } = engine.snapshot().trials[id];
  today ??= await visit(before);
  const tried = await visit(after);
  await engine.stopTrial(id);
  const quotes = Object.fromEntries(Object.entries(tried.quotes).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(today!.quotes[k])));
  const found = await findings(engine, id);
  say(`Recorded “${found.change.title}”`);
  return { ...found, code: await engine.code(id), shop: { page: tried.page, quotes }, rollout: null, writing };
}

/** The same version again, with requests Claude wrote for it. */
async function harder(engine: Engine, id: string): Promise<NonNullable<Version['harder']>> {
  const writing = await turn(() => { engine.harder(id); return film(engine, id, (c) => !c.aiming && rest(c)); });
  if (!engine.change(id).report?.aimed) throw new Error(`Claude wrote no tests for ${id}`);
  say(`Tested “${engine.change(id).title}” harder`);
  return { ...await findings(engine, id), writing };
}

/** Approves everything, releases it, films the rollout, and puts production back as it was. */
async function ship(engine: Engine, id: string): Promise<Frame[]> {
  await engine.settled();
  const c = engine.change(id);
  for (const d of c.report!.differences) engine.decide(id, d.key, 'expected', 'Approved for the recording');
  await engine.toStaging(id);
  await engine.ship(id);
  const frames = await film(engine, id, (c) => c.status !== 'rolling');
  say(`Released “${c.title}”: ${frames.at(-1)!.status}`);
  if (frames.at(-1)!.status === 'live') await engine.undo();
  return frames;
}

try {
  const [main, spare] = await Promise.all([shop('main'), shop('spare')]);
  const m = main.engine;
  await until('a minute of visitors', () => m.snapshot().envs.prod.seconds.length >= 61);
  const { trials: _t, answers: _a, ...first } = m.snapshot();
  const state = { ...first, answers: {}, trials: {}, traffic: true, project: 'corner-shop', projects: [{ id: 'corner-shop', name: 'Corner Shop (demo)' }], isolation: '' } as unknown as Demo['state'];
  const ids = first.changes.map((c) => c.id);
  const versions: Demo['versions'] = {}, requests: Demo['requests'] = [];
  const SHIPPABLE = ids.filter((id) => m.change(id).report?.undo.safe);

  const firstRollouts = (async () => {
    const s = spare.engine, films: Record<string, Frame[]> = {};
    for (const id of SHIPPABLE) {
      for (const key of s.change(id).report?.settings ?? []) for (const env of ['staging', 'prod'] as const) if (!(key in s.settings()[env])) s.setSetting(env, key, 'demo');
      films[id] = await ship(s, id);
    }
    return films;
  })();
  firstRollouts.catch(() => {}); // reported where it is awaited

  today = undefined;
  for (const id of ids.slice(0, 1)) versions[id] = [await capture(m, id)];
  await Promise.all(ids.slice(1).map(async (id) => { versions[id] = [await capture(m, id)]; }));
  await Promise.all(ids.map(async (id) => { versions[id][0].harder = await harder(m, id); }));

  const fix = async (id: string) => {
    for (const d of m.change(id).report!.differences) m.decide(id, d.key, d.serious ? 'wrong' : 'expected');
    const writing = await turn(() => { m.fix(id, ''); return film(m, id, rest); });
    if (m.change(id).status !== 'ready') return say(`Claude could not fix ${id}: ${m.change(id).problem}`);
    versions[id].push(await capture(m, id, writing));
  };
  const request = async (text: string, reply?: string) => {
    let id = '';
    let writing = await turn(async () => { id = await m.request(text); return film(m, id, rest); });
    const entry: Demo['requests'][number] = { id, text };
    if (m.change(id).problem) {
      if (!reply) return say(`Claude had a question about “${text}”: ${m.change(id).problem}`);
      entry.question = { change: structuredClone(m.change(id)), code: '', pages: {}, answers: [], rollout: null, shop: { page: '', quotes: {} }, writing };
      entry.reply = reply;
      writing = await turn(() => { m.fix(id, reply); return film(m, id, rest); });
    }
    if (m.change(id).status !== 'ready') return say(`Not ready: ${id}: ${m.change(id).problem}`);
    versions[id] = [await capture(m, id, writing)];
    requests.push(entry);
  };
  await Promise.all([
    fix('discount-codes'), fix('clearer-order-totals'), fix('uk-remote-shipping'), request(FREE), request(VAGUE, REPLY),
  ]);
  for (const [id, list] of Object.entries(versions)) { const v = list.at(-1)!; if (v.writing && v.change.report?.undo.safe) v.rollout = await ship(m, id); }
  for (const [id, frames] of Object.entries(await firstRollouts)) versions[id][0].rollout = frames;

  requests.sort((a) => (a.reply ? 1 : -1));
  const out: Demo = { at: Date.now(), state, today: today!, versions, requests };
  const file = fileURLToPath(new URL('../web/public/demo.json', import.meta.url));
  writeFileSync(file, JSON.stringify(out));
  say(`Saved ${Object.values(versions).flat().length} versions and ${requests.length} requests.`);
  await Promise.all([main.close(), spare.close()]);
} finally { rmSync(root, { recursive: true, force: true }); }
process.exit(0);

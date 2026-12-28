import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changes, type SampleChange } from '../sample/changes.ts';
import { git } from './git.ts';

const shop = fileURLToPath(new URL('../sample/shop/', import.meta.url));

/** Small seeded generator, so the recorded traffic is the same on every machine. */
export function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Recorded = {
  method: string;
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
  /** For work done in the background: wait until this page no longer says this. */
  settle?: { path: string; gone: string };
};

export const demoSettings = {
  staging: { TAX_REGION: 'test', GIFT_PARTNER_KEY: 'staging-demo-value' },
  prod: { TAX_REGION: 'live' },
};

/** 200 recorded requests. Every UK order here has a postcode, which real traffic doesn't guarantee. */
export function recording(): Recorded[] {
  const r = random(7);
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const out: Recorded[] = [
    { method: 'GET', path: '/' },
    { method: 'GET', path: '/products' },
  ];
  let orders = 0;
  while (out.length < 200) {
    if (orders > 0 && r() < 0.15) {
      out.push({ method: 'GET', path: `/orders/${1 + Math.floor(r() * orders)}` });
      continue;
    }
    const country = pick(['US', 'US', 'US', 'GB', 'DE']);
    const body: Record<string, unknown> = {
      items: [{ sku: pick(['mug', 'mug', 'lamp', 'lamp', 'chair', 'desk']), qty: 1 + Math.floor(r() * 2) }],
      country,
    };
    if (country === 'GB') body.postcode = pick(['SW1A 1AA', 'M1 1AE', 'EH1 1YZ', 'IV2 3BW']);
    if (r() < 0.08) body.code = 'SAVE10';
    const order = r() < 0.4;
    if (order) orders++;
    out.push({ method: 'POST', path: order ? '/orders' : '/quote', body });
  }
  return out;
}

async function commit(repo: string, title: string, says: string, author: string) {
  await git(repo, ['add', '-A']);
  await git(repo, [
    '-c',
    `user.name=${author}`,
    '-c',
    'user.email=demo@verbier.localhost',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-q',
    '-m',
    title,
    '-m',
    says,
  ]);
}

export async function applyChange(repo: string, change: SampleChange, from = 'main') {
  await git(repo, ['checkout', '-q', '-B', change.branch, from]);
  for (const { file, find, put } of change.edits) {
    const path = join(repo, file);
    let text = put;
    if (find !== undefined) {
      const before = readFileSync(path, 'utf8');
      if (before.split(find).length !== 2) throw new Error(`${change.branch}: edit to ${file} must match exactly once`);
      text = before.replace(find, () => put);
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  await commit(repo, change.title, change.says, 'Claude');
  await git(repo, ['checkout', '-q', 'main']);
}

export async function seed(repo: string, list = changes) {
  if (existsSync(join(repo, '.git'))) return;
  mkdirSync(repo, { recursive: true });
  cpSync(shop, repo, { recursive: true });
  mkdirSync(join(repo, 'verbier'), { recursive: true });
  writeFileSync(join(repo, 'verbier/recording.json'), JSON.stringify(recording(), null, 1));
  await git(repo, ['init', '-q', '-b', 'main']);
  await commit(repo, 'Corner Shop', 'The version that is live today.', 'Corner Shop');
  for (const change of list) await applyChange(repo, change);
}

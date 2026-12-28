import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { changes, type SampleChange } from '../sample/changes.ts';
import type { Asker } from '../server/assistant.ts';
import { Engine } from '../server/engine.ts';
import type { Fixer } from '../server/fix.ts';
import type { Options } from '../server/records.ts';
import type { Reader } from '../server/suggest.ts';
import { demoSettings, seed } from '../server/seed.ts';

export const sample = (...ids: string[]) => changes.filter((c) => ids.includes(c.branch));

export async function setup(
  t: TestContext,
  list: SampleChange[],
  minRequests = 20,
  fixer: Fixer = async () => {
    throw new Error('no fixer in this test');
  },
  asker?: Asker,
  aimer: Reader = async () => {
    throw new Error('no aimer in this test');
  },
  more: Partial<Options> = {},
) {
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'verbier-test-')));
  const repo = join(data, 'shop');
  await seed(repo, list);
  const engine = new Engine({
    data,
    repo,
    settings: demoSettings,
    tickMs: 50,
    minRequests,
    fixer,
    asker,
    aimer,
    reviewer: async () => '{"findings": []}',
    ...more,
  });
  await engine.open();
  await engine.settled();
  t.after(async () => {
    await engine.close();
    rmSync(data, { recursive: true, force: true });
  });
  return { engine, data, repo };
}

export async function until(what: string, check: () => boolean, ms = 15_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`gave up waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

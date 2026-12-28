import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Queue, Refused, type Records } from './records.ts';
import { start, type Running } from './runner.ts';
import type { Trial } from './types.ts';

/** Lets a person use a change next to the live version, on throwaway data. */
export class Trials {
  #records: Records;
  #queue = new Queue();
  #open = new Map<string, Trial & { apps: Running[]; folder: string; timer: NodeJS.Timeout }>();
  constructor(records: Records) {
    this.#records = records;
  }

  view(): Record<string, Trial> {
    return Object.fromEntries([...this.#open].map(([id, { before, after, until }]) => [id, { before, after, until }]));
  }
  async close() {
    await Promise.all([...this.#open.keys()].map((id) => this.stop(id)));
  }

  /** Starts private copies of the live version and this change, so a person can use both before deciding. */
  start(id: string) {
    return this.#queue.run(async () => {
      const r = this.#records.change(id).report;
      if (!r) throw new Refused('It can be tried once the checks have finished.');
      if (this.#open.has(id)) return;
      for (const other of [...this.#open.keys()].slice(0, -1)) await this.#end(other); // two at a time is plenty
      const [before, after] = await Promise.all([this.#records.build(r.baseSha), this.#records.build(r.sha)]);
      const folder = realpathSync(mkdtempSync(join(tmpdir(), 'verbier-try-')));
      // Stand-in values: a trial must never act on real accounts.
      const settings = Object.fromEntries(after.config.settings.map((s) => [s, 'trial']));
      const gone = () => {
        if (this.#open.has(id)) void this.stop(id);
      };
      const started = await Promise.allSettled(
        [before, after].map((b, i) => {
          const data = join(folder, String(i));
          mkdirSync(data, { recursive: true });
          return start(b, settings, data, gone);
        }),
      );
      const apps = started.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : []));
      if (apps.length < 2) {
        await Promise.all(apps.map((a) => a.stop()));
        rmSync(folder, { recursive: true, force: true });
        throw new Refused('It would not start, so it can’t be tried.');
      }
      const ms = this.#records.opts.trialMs ?? 20 * 60_000;
      const timer = setTimeout(() => void this.stop(id), ms);
      this.#records.started(...apps.map((a) => a.pid));
      this.#open.set(id, { before: apps[0].port, after: apps[1].port, until: Date.now() + ms, apps, folder, timer });
      this.#records.changed();
    });
  }

  stop(id: string) {
    return this.#queue.run(() => this.#end(id));
  }

  async #end(id: string) {
    const t = this.#open.get(id);
    if (!t) return;
    this.#open.delete(id);
    clearTimeout(t.timer);
    await Promise.all(t.apps.map((a) => a.stop()));
    rmSync(t.folder, { recursive: true, force: true });
    this.#records.changed();
  }
}

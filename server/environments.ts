import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Build } from './build.ts';
import { git } from './git.ts';
import { Queue, Refused, type Records } from './records.ts';
import { Router } from './router.ts';
import { start, type Running } from './runner.ts';
import type { Change, EnvName, EnvState, Lesson, Release, Report } from './types.ts';

/** Marks the version customers have, which every change is compared with. */
export const LIVE_REF = 'refs/verbier/live';
const ROLLOUT = [5, 50, 100];

/** The outline of some data: which fields it has, not what is in them. */
function shape(v: unknown): string {
  return v !== null && typeof v === 'object'
    ? `{${Object.entries(v)
        .map(([k, x]) => `${k}:${shape(x)}`)
        .sort()
        .join()}}`
    : typeof v;
}

/** Staging and production on this machine: what runs in each, and how a change gets there and back. */
export class Environments {
  readonly routers: Record<EnvName, Router> = { staging: new Router(), prod: new Router() };
  readonly ports: Record<EnvName, number> = { staging: 0, prod: 0 };
  /** Everything that changes what is running, one at a time. */
  readonly queue = new Queue();
  #records: Records;
  #moved: () => void;
  #ticking = false;
  #broken = '';
  /** `moved` is called whenever production has a different version. */
  constructor(records: Records, moved: () => void) {
    this.#records = records;
    this.#moved = moved;
  }

  /** Starts what was running last time, or the main branch the first time. */
  async open() {
    const { repo, ports, main: branch = 'main' } = this.#records.opts;
    const main = await git(repo, ['rev-parse', branch]);
    const first = await this.#records.build(main);
    for (const name of ['prod', 'staging'] as const) {
      let state = this.#records.env(name);
      if (!state) {
        state = {
          live: { sha: main, digest: first.digest, changeId: null, title: 'Initial version' },
          history: [],
          rollout: null,
        };
        if (name === 'prod') await git(repo, ['update-ref', LIVE_REF, main]);
      }
      if (state.rollout) {
        // We were switched off mid-rollout. The old version is the known-good one, so go back to it.
        const { changeId, title } = state.rollout;
        state = { ...state, rollout: null };
        if (changeId) this.#records.update(changeId, (c) => (c.status = 'ready'));
        this.#records.log(
          'bad',
          `Verbier restarted while “${title}” was rolling out. All traffic returned to the previous version.`,
          changeId,
          name,
        );
      }
      this.#records.saveEnv(name, state);
      if (name === 'prod') await git(repo, ['update-ref', LIVE_REF, state.live.sha]);
      this.routers[name].live = await this.#run(name, await this.#records.tested(state.live));
      this.ports[name] = await this.routers[name].listen(ports?.[name] ?? 0);
    }
    this.routers.prod.onFailure = (r) => this.#learn(r);
  }

  async close() {
    await this.queue.run(async () => {});
    for (const r of Object.values(this.routers)) {
      r.close();
      await Promise.all([r.live?.stop(), r.next?.stop()]);
    }
  }

  // ---- moving a change -----------------------------------------------------

  #allow(id: string, gate: EnvName): Change & { report: Report } {
    const c = this.#records.change(id);
    if (c.status !== 'ready' || !c.report) throw new Refused('This change isn’t ready to move.');
    if (this.#records.opts.released)
      throw new Refused('This project is released through GitHub. Merge it, then release it from there.');
    if (c.pull?.closed) throw new Refused('Its pull request is closed.');
    const stop = this.#records.blockers(c).find((b) => b.gate === gate || b.gate === 'staging');
    if (stop) throw new Refused(stop.text);
    return c as Change & { report: Report };
  }

  toStaging(id: string) {
    return this.queue.run(async () => {
      const { report: r, title } = this.#allow(id, 'staging');
      const release: Release = { sha: r.sha, digest: r.digest, changeId: id, title };
      const router = this.routers.staging;
      const app = await this.#run('staging', await this.#records.tested(release));
      const old = router.live;
      router.live = app;
      const state = this.#records.env('staging');
      this.#records.saveEnv('staging', {
        live: release,
        history: [state.live, ...state.history].slice(0, 20),
        rollout: null,
      });
      if (old) {
        await router.drained(old);
        await old.stop();
      }
      this.#records.log('good', `“${title}” deployed to staging.`, id, 'staging');
    });
  }

  ship(id: string) {
    return this.queue.run(async () => {
      const state = this.#records.env('prod');
      if (state.rollout) throw new Refused('Another change is rolling out. Wait for it to finish.');
      const { report: r, title } = this.#allow(id, 'prod');
      if (r.baseSha !== state.live.sha) throw new Refused('Prod has moved on. This change is being checked again.');
      const release: Release = { sha: r.sha, digest: r.digest, changeId: id, title };
      const router = this.routers.prod;
      const app = await this.#run('prod', await this.#records.tested(release));
      router.resetTally();
      router.percent = ROLLOUT[0];
      router.next = app;
      this.#records.saveEnv('prod', { ...state, rollout: { ...release, percent: ROLLOUT[0] } });
      this.#records.update(id, (c) => (c.status = 'rolling'));
      this.#records.log('plain', `Rollout of “${title}” started at ${ROLLOUT[0]}% of traffic.`, id, 'prod');
    });
  }

  /** Watches a rollout: widen it when it is healthy, end it when it is not. */
  async tick() {
    const router = this.routers.prod;
    if (this.#ticking || !router.next || this.#records.closing) return;
    this.#ticking = true;
    try {
      const { live, next } = router.tally;
      const rate = (t: { requests: number; errors: number }) => (t.requests ? t.errors / t.requests : 0);
      if (next.errors >= 2 && rate(next) > rate(live) + 0.02) {
        return void (await this.undo(`${next.errors} of its first ${next.requests} requests failed.`));
      }
      if (next.requests < (this.#records.opts.minRequests ?? 30)) return;
      await this.queue.run(async () => {
        const state = this.#records.env('prod');
        if (!state.rollout || !router.next) return;
        const percent = ROLLOUT[ROLLOUT.indexOf(state.rollout.percent) + 1];
        if (percent) {
          router.percent = percent;
          router.resetTally();
          this.#records.saveEnv('prod', { ...state, rollout: { ...state.rollout, percent } });
          this.#records.log(
            'plain',
            `“${state.rollout.title}” is within limits. Rollout expanded to ${percent}%.`,
            state.rollout.changeId,
            'prod',
          );
        } else await this.#finish(state);
      });
    } finally {
      this.#ticking = false;
    }
  }

  async #finish(state: EnvState) {
    const router = this.routers.prod;
    const { percent: _, ...release } = state.rollout!;
    const old = router.live;
    router.live = router.next;
    router.next = null;
    router.percent = 0;
    this.#records.saveEnv('prod', {
      live: release,
      history: [state.live, ...state.history].slice(0, 20),
      rollout: null,
    });
    await git(this.#records.opts.repo, ['update-ref', LIVE_REF, release.sha]);
    if (release.changeId) this.#records.update(release.changeId, (c) => (c.status = 'live'));
    this.#records.log('good', `“${release.title}” released to production.`, release.changeId, 'prod');
    if (old) {
      await router.drained(old);
      await old.stop();
    }
    this.#moved();
  }

  /** Ends a rollout, or puts the previous version back if nothing is rolling out. */
  undo(reason = 'Requested by a reviewer.') {
    if (this.#records.opts.released)
      throw new Refused('This project is released through GitHub. Take it back under Releases.');
    return this.queue.run(async () => {
      const router = this.routers.prod;
      const state = this.#records.env('prod');
      if (state.rollout) {
        const { changeId, title } = state.rollout;
        const bad = router.next;
        router.next = null;
        router.percent = 0;
        this.#records.saveEnv('prod', { ...state, rollout: null });
        if (changeId) this.#records.update(changeId, (c) => (c.status = 'undone'));
        this.#records.log(
          'bad',
          `“${title}” rolled back. ${reason} All traffic is on the previous version.`,
          changeId,
          'prod',
        );
        if (bad) {
          await router.drained(bad);
          await bad.stop();
        }
        return;
      }
      const [previous, ...history] = state.history;
      if (!previous) throw new Refused('There is nothing to undo.');
      const app = await this.#run('prod', await this.#records.tested(previous));
      const old = router.live;
      router.live = app;
      this.#records.saveEnv('prod', { live: previous, history, rollout: null });
      await git(this.#records.opts.repo, ['update-ref', LIVE_REF, previous.sha]);
      if (state.live.changeId) this.#records.update(state.live.changeId, (c) => (c.status = 'undone'));
      this.#records.log('bad', `“${state.live.title}” rolled back. ${reason}`, state.live.changeId, 'prod');
      if (old) {
        await router.drained(old);
        await old.stop();
      }
      this.#moved();
    });
  }

  /** Keeps the copy that changes are compared with on the newest main branch. */
  async follow(head: string) {
    if (this.#records.env('prod').live.sha === head || this.#broken === head) return;
    await this.queue.run(async () => {
      const router = this.routers.prod,
        state = this.#records.env('prod');
      const title = await git(this.#records.opts.repo, ['show', '-s', '--format=%s', head]);
      let app: Running, b: Build;
      try {
        b = await this.#records.build(head);
        app = await this.#run('prod', b);
      } catch (err) {
        this.#broken = head;
        return void this.#records.log(
          'bad',
          `The newest main branch would not start here, so changes are still compared with “${state.live.title}”. ${(err as Error).message}`,
        );
      }
      const old = router.live;
      router.live = app;
      this.#records.saveEnv('prod', {
        live: { sha: head, digest: b.digest, changeId: null, title },
        history: [state.live, ...state.history].slice(0, 20),
        rollout: null,
      });
      await git(this.#records.opts.repo, ['update-ref', LIVE_REF, head]);
      if (old) {
        await router.drained(old);
        await old.stop();
      }
      this.#records.log('plain', `Changes are now compared with “${title}”.`);
      this.#moved();
    });
  }

  // ---- keeping it running --------------------------------------------------

  async #run(name: EnvName, b: Build): Promise<Running> {
    const router = this.routers[name];
    // Every version in staging starts with clean data. Prod keeps its data from one version to the next.
    const data = join(this.#records.opts.data, name === 'prod' ? 'prod' : `staging/${b.sha.slice(0, 12)}`);
    mkdirSync(data, { recursive: true });
    let app: Running | undefined;
    app = await start(b, this.#records.settings()[name], data, () => {
      if (this.#records.closing || !app) return; // one that never started is reported by start itself
      if (router.next === app) void this.undo('The new version stopped running.').catch(() => {});
      else if (router.live === app) void this.queue.run(() => this.#revive(name));
    });
    this.#records.started(app.pid);
    return app;
  }

  async #revive(name: EnvName) {
    const router = this.routers[name];
    if (this.#records.closing || !router.live?.exited) return;
    this.#records.log(
      'bad',
      `${name === 'prod' ? 'Production' : 'Staging'} stopped unexpectedly. Restarting.`,
      null,
      name,
    );
    await new Promise((r) => setTimeout(r, 300));
    try {
      router.live = await this.#run(name, await this.#records.tested(this.#records.env(name).live));
    } catch (err) {
      this.#records.log('bad', `Restart failed: ${(err as Error).message}`, null, name);
    }
    this.#records.changed();
  }

  /** Keeps a request that crashed a rollout, so no later version can fail on it unnoticed. */
  #learn(r: { method: string; path: string; body?: string; type?: string }) {
    const rolling = this.#records.env('prod').rollout;
    if (!rolling?.changeId || (r.body?.length ?? 0) > 100_000) return;
    let body: unknown = r.body;
    try {
      body = r.body && JSON.parse(r.body);
    } catch {
      /* keep it as text */
    }
    const all = this.#records.lessons();
    const same = (l: Lesson) => l.method === r.method && l.path === r.path && l.from === rolling.changeId;
    if (all.some((l) => same(l) && shape(l.body) === shape(body)) || all.length >= 200) return;
    this.#records.store.put('lessons', [
      ...all,
      {
        method: r.method,
        path: r.path,
        body,
        ...(r.type && { headers: { 'content-type': r.type } }),
        from: rolling.changeId,
        title: rolling.title,
        at: Date.now(),
      },
    ]);
    this.#records.log('plain', 'Failing request added to crash checks.', rolling.changeId);
  }
}

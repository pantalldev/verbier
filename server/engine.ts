import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { Assistant } from './assistant.ts';
import { brief } from './brief.ts';
import { check } from './check.ts';
import { decide } from './decisions.ts';
import { Environments } from './environments.ts';
import { git } from './git.ts';
import { incoming, tell } from './incoming.ts';
import { Queue, Records, Refused, type Options } from './records.ts';
import { Reviews } from './reviews.ts';
import { stopLeftover } from './runner.ts';
import { Trials } from './trials.ts';
import type { Answer, Blocker, Change, Decision, EnvName, EnvState, Lesson, Risk } from './types.ts';

/** Raise this whenever the shape of a report changes. */
const FORMAT = 15;

/**
 * One project, from a new change to a release. A change comes in (incoming), is tested next to the live version (check),
 * read by Claude (reviews), decided on by a person (decisions), and moved to staging and production (environments).
 * Each part does its own job on the same records. This class connects them and is the only thing the outside uses.
 */
export class Engine extends EventEmitter {
  #records: Records;
  #environments: Environments;
  #reviews: Reviews;
  #assistant: Assistant;
  #trials: Trials;
  #checks = new Queue();
  #queued = new Set<string>();
  #timers: NodeJS.Timeout[] = [];

  constructor(opts: Options) {
    super();
    this.#records = new Records(opts);
    this.#records.on('update', () => this.emit('update'));
    this.#environments = new Environments(this.#records, () => this.#recheckAll());
    this.#reviews = new Reviews(this.#records);
    this.#assistant = new Assistant(this.#records, { scan: () => this.scan(), recheck: (id) => this.recheck(id) });
    this.#trials = new Trials(this.#records);
  }

  // ---- reading -------------------------------------------------------------

  get routers() {
    return this.#environments.routers;
  }
  get ports() {
    return this.#environments.ports;
  }
  change(id: string): Change {
    return this.#records.change(id);
  }
  env(name: EnvName): EnvState {
    return this.#records.env(name);
  }
  settings() {
    return this.#records.settings();
  }
  blockers(c: Change): Blocker[] {
    return this.#records.blockers(c);
  }
  answers(id: string): Answer[] {
    return this.#records.answers(id);
  }
  lessons(): Lesson[] {
    return this.#records.lessons();
  }

  /** Everything the page shows. */
  snapshot() {
    const records = this.#records,
      { routers, ports } = this.#environments,
      settings = records.settings(),
      changes = records.changes();
    return {
      now: Date.now(),
      changes: changes
        .filter((c) => c.pull || !records.opts.released)
        .map((c) => ({ ...c, blockers: records.blockers(c) })),
      envs: Object.fromEntries(
        (['staging', 'prod'] as const).map((n) => [
          n,
          {
            ...records.env(n),
            port: ports[n],
            running: !!routers[n].live && !routers[n].live!.exited,
            tally: routers[n].tally,
            seconds: routers[n].seconds,
            settings: Object.keys(settings[n]),
          },
        ]),
      ),
      lessons: records.lessons().map(({ from, title, at, method, path }) => ({ from, title, at, method, path })),
      events: records.store.events(),
      answers: Object.fromEntries(changes.map((c) => [c.id, records.answers(c.id)])),
      trials: this.#trials.view(),
    };
  }

  /** One saved page, before or after a change. */
  page(id: string, n: number, side: 'before' | 'after'): string | undefined {
    return this.#records.store.get<Record<string, [string, string]>>(`pages:${id}`)?.[n]?.[side === 'before' ? 0 : 1];
  }
  async code(id: string): Promise<string> {
    const r = this.change(id).report;
    return r ? git(this.#records.opts.repo, ['diff', '--no-color', '--no-ext-diff', r.baseSha, r.sha]) : '';
  }
  /** What to paste to whoever wrote the change, with the evidence included. */
  brief(id: string) {
    return brief(this.change(id), '', this.lessons());
  }

  // ---- start and stop ------------------------------------------------------

  async open() {
    const records = this.#records,
      { store, opts } = records;
    for (const pid of store.get<number[]>('pids') ?? []) stopLeftover(pid, join(opts.data, 'builds'));
    store.put('pids', []);
    await this.#environments.open();
    this.#recover();
    // Being offline is no reason not to start. The next look will find what is new.
    await this.scan().catch((err: Error) => {
      if (!opts.pulls) throw err;
      records.log('bad', 'GitHub could not be reached, so new pull requests aren’t here yet.');
      console.error(err.message);
    });
    if (opts.post) this.#every(5000, () => this.tell());
    this.#every(opts.pulls ? 30_000 : 2000, () => this.scan());
    // Without force: a branch Claude has fixed here is never overwritten.
    if (opts.follow && !opts.pulls)
      this.#every(20_000, () => git(opts.repo, ['fetch', '-q', 'origin', 'refs/heads/*:refs/heads/*']).catch(() => {}));
    this.#every(opts.tickMs ?? 500, () => this.tick());
  }

  /** Repeats a job, and never starts it again while it is still going. */
  #every(ms: number, job: () => Promise<unknown>) {
    let busy = false;
    this.#timers.push(
      setInterval(() => {
        if (busy) return;
        busy = true;
        void job()
          .catch((err) => console.error(err))
          .finally(() => {
            busy = false;
          });
      }, ms),
    );
  }

  /** Picks up whatever was going on when Verbier was last switched off, or saved by an older version of it. */
  #recover() {
    const records = this.#records,
      old = records.store.get<number>('format') !== FORMAT;
    const RISKS: Record<string, Risk> = { green: 'low', blue: 'medium', red: 'high', black: 'irreversible' };
    for (const c of records.changes() as (Change & { grade?: string })[]) {
      if (c.aiming)
        records.update(c.id, (x) => {
          delete x.aiming;
          x.aimFailed = 'Verbier was closed before they were finished.';
        });
      if (c.status === 'fixing')
        records.update(c.id, (x) =>
          Object.assign(x, { status: 'sent_back', progress: null, note: brief(x, '', records.lessons()) }),
        );
      if (c.grade)
        records.update(c.id, (x) => {
          x.risk ??= RISKS[c.grade!] ?? null;
        });
      // An older report may be missing things this version shows, so it is worked out again.
      if (old && ['ready', 'failed'].includes(c.status))
        records.update(c.id, (x) => Object.assign(x, { status: 'queued', report: null }));
    }
    records.store.put('format', FORMAT);
    for (const c of records.changes()) {
      if (c.status === 'checking' || c.status === 'queued') this.recheck(c.id);
      else if (c.status === 'ready' && (!c.review || c.review.state === 'running')) this.#reviews.start(c.id);
    }
  }

  async close() {
    const records = this.#records;
    records.closing = true;
    records.stop.abort();
    await Promise.all(records.jobs.values());
    await this.#trials.close();
    this.#timers.forEach(clearInterval);
    await this.#checks.run(async () => {});
    await this.#environments.close();
    records.store.close();
  }

  /** Waits until every check has finished. */
  async settled() {
    do {
      await this.#environments.queue.run(async () => {}); // finishing a deploy can queue more checks
      await Promise.all(this.#records.jobs.values());
      await this.#checks.run(async () => {});
    } while (this.#queued.size || this.#records.jobs.size);
  }

  // ---- finding and checking changes ----------------------------------------

  /** Picks up new changes, and new versions of ones we know. */
  async scan() {
    const records = this.#records,
      { repo, pulls, released, main = 'main' } = records.opts;
    const found = await incoming(records);
    if (pulls && released)
      await this.#environments.follow(await git(repo, ['rev-parse', `refs/remotes/origin/${main}`]));
    for (const next of found) {
      const { id, head, title } = next,
        known = records.store.get<Change>(`change:${id}`);
      if (known && released && !known.pull) continue;
      // A pull request can be renamed or described again without new code.
      if (known?.pull && next.pull && known.head === head && (known.title !== title || known.says !== next.says))
        records.update(id, (c) => {
          c.title = title;
          c.says = next.says;
        });
      if (known?.head === head || known?.status === 'rolling' || known?.status === 'fixing') continue;
      const says =
        next.pull || (id === 'merged' && pulls) ? next.says : await git(repo, ['show', '-s', '--format=%b', head]);
      records.save({
        ...next,
        says,
        status: 'queued',
        steps: [],
        risk: null,
        report: null,
        decisions: known?.decisions ?? {},
        note: null,
        problem: null,
        progress: null,
        attempts: known?.attempts ?? 0,
        updated: Date.now(),
        wrote: known?.wrote ?? null,
      });
      records.log(
        'plain',
        known
          ? `New version of “${title}” submitted.`
          : next.pull
            ? `Pull request #${next.pull.number} opened: “${title}”.`
            : `“${title}” submitted.`,
        id,
      );
      this.recheck(id);
    }
  }

  recheck(id: string) {
    if (this.#queued.has(id)) return;
    this.#queued.add(id);
    this.#records.update(id, (c) => (c.status = 'queued'));
    void this.#checks.run(async () => {
      this.#queued.delete(id);
      if (this.#records.closing) return;
      try {
        await check(this.#records, id, { review: (id) => this.#reviews.start(id), recheck: (id) => this.recheck(id) });
      } catch (err) {
        console.error(err);
        this.#records.update(id, (c) => {
          c.status = 'failed';
          c.problem = `Verbier could not finish checking it: ${(err as Error).message}`;
        });
      }
    });
  }

  /** What was tested was "this change on top of prod". When prod moves, that has to be tested again. */
  #recheckAll() {
    for (const c of this.#records.changes())
      if ((c.status === 'ready' || c.status === 'failed') && !(this.#records.opts.released && c.pull?.closed))
        this.recheck(c.id);
  }

  tell() {
    return tell(this.#records);
  }

  // ---- what a person can do ------------------------------------------------

  decide(id: string, key: string, verdict: Decision['verdict'] | null, why = '') {
    decide(this.#records, id, key, verdict, why);
  }
  reviewAgain(id: string) {
    this.#reviews.again(id);
  }
  setSetting(env: EnvName, key: string, value: string) {
    this.#records.setSetting(env, key, value);
  }

  tryOut(id: string) {
    return this.#trials.start(id);
  }
  stopTrial(id: string) {
    return this.#trials.stop(id);
  }

  fix(id: string, note: string) {
    this.#assistant.fix(id, note);
  }
  harder(id: string) {
    this.#assistant.harder(id);
  }
  ask(id: string, question: string) {
    this.#assistant.ask(id, question);
  }

  sendBack(id: string, note: string) {
    const c = this.#records.update(id, (c) => {
      if (!['ready', 'failed', 'undone'].includes(c.status))
        throw new Refused('This change can’t be returned right now.');
      c.status = 'sent_back';
      c.note = brief(c, note, this.lessons());
    });
    this.#records.log('plain', `“${c.title}” returned to its author.`, id);
  }

  /** The exact version that was checked, for merging. */
  mergeable(id: string): { number: number; head: string; title: string } {
    const c = this.change(id);
    if (c.pull?.closed) throw new Refused('Its pull request is closed.');
    if (!c.pull || c.status !== 'ready' || !c.report)
      throw new Refused('It can’t be merged until its checks have finished.');
    const stop = this.blockers(c)[0];
    if (stop) throw new Refused(stop.text);
    return { number: c.pull.number, head: c.head, title: c.title };
  }

  toStaging(id: string) {
    return this.#environments.toStaging(id);
  }
  ship(id: string) {
    return this.#environments.ship(id);
  }
  tick() {
    return this.#environments.tick();
  }
  undo(reason?: string) {
    return this.#environments.undo(reason);
  }
}

import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Asker } from './assistant.ts';
import { build, type AppConfig, type Build } from './build.ts';
import type { Fixer } from './fix.ts';
import { blockers } from './gates.ts';
import type { Pull } from './pulls.ts';
import type { Recorded } from './seed.ts';
import { Store } from './store.ts';
import type { Reader, Suggested } from './suggest.ts';
import type { Answer, Blocker, Change, EnvName, EnvState, Event, Lesson, Release } from './types.ts';

/** Something a person asked for that isn't allowed right now. The message is shown to them. */
export class Refused extends Error {}

export type Options = {
  data: string;
  repo: string;
  /** For projects that don't carry their own verbier.json. */
  main?: string;
  /** Keep picking up new branches from where the project was copied. */
  follow?: boolean;
  /** Lists the open pull requests. When set, those are the changes, and branches are ignored. */
  pulls?: () => Promise<Pull[]>;
  /** Looks up what a closed pull request became. */
  mergedAs?: (pull: number) => Promise<string | null>;
  /** GitHub does the releasing. Changes are compared with the main branch, and the ones that pass can be merged. */
  released?: { settings: () => Record<EnvName, string[]> | null };
  /** Puts the result on the pull request. Off unless the project asks for it. */
  post?: (pull: number, text: string) => Promise<void>;
  config?: AppConfig;
  recording?: Recorded[];
  settings?: Record<EnvName, Record<string, string>>;
  ports?: { staging: number; prod: number };
  tickMs?: number;
  minRequests?: number;
  fixer?: Fixer;
  asker?: Asker;
  aimer?: Reader;
  reviewer?: Reader;
  trialMs?: number;
};

/** Runs one thing at a time, in order. */
export class Queue {
  #last: Promise<unknown> = Promise.resolve();
  run<T>(job: () => Promise<T>): Promise<T> {
    const next = this.#last.then(job, job);
    this.#last = next.catch(() => {});
    return next;
  }
}

/** What Verbier knows about one project. Everything that reads or changes a project goes through here. */
export class Records extends EventEmitter {
  readonly opts: Options;
  readonly store: Store;
  /** Work with Claude that is still going on, by name. */
  readonly jobs = new Map<string, Promise<void>>();
  /** Aborted when Verbier closes. */
  readonly stop = new AbortController();
  closing = false;
  #settingsFile: string;

  constructor(opts: Options) {
    super();
    this.opts = opts;
    mkdirSync(join(opts.data, 'builds'), { recursive: true });
    this.store = new Store(join(opts.data, 'verbier.db'));
    this.#settingsFile = join(opts.data, 'settings.json');
    if (!existsSync(this.#settingsFile)) {
      writeFileSync(this.#settingsFile, JSON.stringify(opts.settings ?? { staging: {}, prod: {} }), { mode: 0o600 });
    }
  }

  changed() {
    this.emit('update');
  }

  // ---- changes -------------------------------------------------------------

  change(id: string): Change {
    const c = this.store.get<Change>(`change:${id}`);
    if (!c) throw new Refused('There is no change with that name.');
    return c;
  }
  changes(): Change[] {
    return this.store.all<Change>('change:');
  }
  save(c: Change) {
    c.updated = Date.now();
    this.store.put(`change:${c.id}`, c);
    this.changed();
  }
  update(id: string, edit: (c: Change) => void): Change {
    const c = this.change(id);
    edit(c);
    this.save(c);
    return c;
  }
  blockers(c: Change): Blocker[] {
    if (this.opts.released) {
      const all = c.report?.settings ?? [];
      return blockers(c, this.opts.released.settings() ?? { staging: all, prod: all }, c.report?.sha);
    }
    const { staging, prod } = this.settings();
    const set = (values: Record<string, string>) => Object.keys(values).filter((k) => values[k]);
    return blockers(c, { staging: set(staging), prod: set(prod) }, this.env('staging')?.live.sha);
  }
  answers(id: string): Answer[] {
    return this.store.get<Answer[]>(`answers:${id}`) ?? [];
  }
  /** Requests Claude wrote for this change. They stay with it through every later version. */
  aimed(id: string): Suggested[] {
    return this.store.get<Suggested[]>(`aimed:${id}`) ?? [];
  }
  lessons(): Lesson[] {
    return this.store.get<Lesson[]>('lessons') ?? [];
  }
  log(tone: Event['tone'], text: string, change: string | null = null, env: EnvName | null = null) {
    // Checking a change again and reaching the same verdict isn't news.
    if (change && this.store.events().find((e) => e.change === change)?.text === text) return void this.changed();
    this.store.log({ at: Date.now(), tone, text, change, env });
    this.changed();
  }

  // ---- environments --------------------------------------------------------

  env(name: EnvName): EnvState {
    return this.store.get<EnvState>(`env:${name}`)!;
  }
  saveEnv(name: EnvName, state: EnvState) {
    this.store.put(`env:${name}`, state);
    this.changed();
  }
  settings(): Record<EnvName, Record<string, string>> {
    return JSON.parse(readFileSync(this.#settingsFile, 'utf8'));
  }
  setSetting(env: EnvName, key: string, value: string) {
    if (
      !/^[A-Z][A-Z0-9_]{0,63}$/.test(key) ||
      ['PORT', 'PATH', 'HOME', 'TMPDIR'].includes(key) ||
      key.startsWith('NODE_')
    )
      throw new Refused('That setting name isn’t allowed.');
    if (!value || value.length > 4000) throw new Refused('Enter a value first.');
    const all = this.settings();
    all[env][key] = value;
    writeFileSync(this.#settingsFile, JSON.stringify(all), { mode: 0o600 });
    this.log('plain', `${key} was added to ${env}.`, null, env); // the value itself is never logged
  }

  // ---- packages ------------------------------------------------------------

  build(sha: string) {
    return build(this.opts.repo, this.opts.data, sha, this.opts.config);
  }

  /** Refuses to run a package that isn't byte for byte the one that was tested. */
  async tested(release: Pick<Release, 'sha' | 'digest'>): Promise<Build> {
    const b = await this.build(release.sha);
    if (b.digest !== release.digest)
      throw new Refused('This package is not the one that was tested, so it will not be run.');
    return b;
  }

  /** The requests every change is compared with. They come from the version given, never from the change itself. */
  recording(from: Build): Recorded[] {
    return this.opts.recording ?? JSON.parse(readFileSync(join(from.dir, 'verbier/recording.json'), 'utf8'));
  }

  /** Notes which programs were started, so that any left over from a crash can be stopped next time. */
  started(...pids: number[]) {
    this.store.put('pids', [...(this.store.get<number[]>('pids') ?? []).slice(-20), ...pids]);
  }
}

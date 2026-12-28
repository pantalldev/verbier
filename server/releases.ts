import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './git.ts';
import type { Hop, Moving, Release, Stage, Version, Waiting } from './line.ts';

/** Runs the GitHub command with the login on this computer. Tests swap in a stand-in. */
export type Gh = (args: string[], body?: string) => Promise<string>;
export const gh: Gh = (args, body) =>
  new Promise((resolve, reject) => {
    const child = spawn('gh', args, { timeout: 60_000 });
    let out = '',
      err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.once('error', (e) =>
      reject(
        new Error(
          (e as NodeJS.ErrnoException).code === 'ENOENT'
            ? 'The GitHub command (gh) isn’t installed on this computer.'
            : e.message,
        ),
      ),
    );
    child.once('close', (code) =>
      code === 0 ? resolve(out) : reject(new Error(err.trim().split('\n')[0] || 'GitHub refused it.')),
    );
    child.stdin.on('error', () => {});
    child.stdin.end(body);
  });

export type Place = {
  /** The app's own repository on GitHub, and the copy of it here. */
  app: string;
  appRepo: string;
  main: string;
  /** The repository that says what runs where, and the app's folder in it. */
  deploy: string;
  folder: string;
  data: string;
  /** The commits that merged pull requests became. */
  merged?: () => string[];
  /** Where to fetch the deployment repository from. */
  address?: string;
};
type Saved = {
  /** Pull requests someone here asked for. They are merged as soon as their checks pass, but only the exact commit that was asked for. */
  wanted: Record<number, string>;
  /** The last commit dev was asked to pick up. */
  nudged?: string;
  events: { at: number; tone: 'good' | 'bad' | 'plain'; text: string }[];
};
const STAGES: Stage[] = ['dev', 'staging', 'production'];
const LINE = /^[ +]*digest: (sha256:[0-9a-f]{64})(?: # ([0-9a-f]{7,40}) ?(.*))?$/;
/** GitHub puts the pull request's number after the title. */
const plain = (title: string) => title.replace(/ \(#?\d+\)$/, '');
const NAMES: Record<Stage, string> = { dev: 'dev', staging: 'staging', production: 'production' };
export class Declined extends Error {}

/** Follows and drives releases that GitHub carries out. GitHub's own rules still decide what may be merged. */
export class Releases extends EventEmitter {
  #at: Place;
  #gh: Gh;
  #file: string;
  #repo: string;
  #saved: Saved;
  #view: Release | null = null;
  #busy: Promise<unknown> = Promise.resolve();
  #timer: NodeJS.Timeout | undefined;
  #closed = false;

  constructor(at: Place, call: Gh = gh) {
    super();
    this.#at = at;
    this.#gh = call;
    this.#file = join(at.data, 'releases.json');
    this.#repo = join(at.data, 'deploy');
    this.#saved = existsSync(this.#file) ? JSON.parse(readFileSync(this.#file, 'utf8')) : { wanted: {}, events: [] };
  }

  view(): (Release & { events: Saved['events'] }) | null {
    return this.#view && { ...this.#view, events: this.#saved.events };
  }
  start() {
    const again = async () => {
      if (this.#closed) return;
      await this.look().catch(() => {});
      if (!this.#closed)
        this.#timer = setTimeout(
          () => void again(),
          this.#view?.moving.length || this.#view?.building ? 15_000 : 60_000,
        );
    };
    void again();
  }
  async close() {
    this.#closed = true;
    clearTimeout(this.#timer);
    await this.#busy;
  }

  #save() {
    writeFileSync(this.#file, JSON.stringify(this.#saved));
    this.emit('update');
  }
  #log(tone: 'good' | 'bad' | 'plain', text: string) {
    if (this.#saved.events[0]?.text === text) return;
    this.#saved.events = [{ at: Date.now(), tone, text }, ...this.#saved.events].slice(0, 60);
    this.#save();
  }
  /** One thing at a time, so two clicks can't open two pull requests. */
  #run<T>(job: () => Promise<T>): Promise<T> {
    const next = this.#busy.then(job, job);
    this.#busy = next.catch(() => {});
    return next;
  }

  /** Reads where everything is, and carries on with anything that was asked for. */
  look() {
    return this.#run(async () => {
      try {
        await this.#look();
      } catch (err) {
        if (this.#view) this.#view = { ...this.#view, error: `GitHub could not be read: ${(err as Error).message}` };
        this.emit('update');
        throw err;
      }
    });
  }

  async #look() {
    const { app, appRepo, deploy, main, folder, address } = this.#at;
    if (!existsSync(this.#repo))
      await git(this.#at.data, [
        'clone',
        '-q',
        '--bare',
        '--',
        address ?? `https://github.com/${deploy}.git`,
        this.#repo,
      ]);
    await Promise.all([
      git(this.#repo, ['fetch', '-q', 'origin', '+refs/heads/main:refs/heads/main']),
      git(appRepo, ['fetch', '-q', 'origin', `+refs/heads/${main}:refs/remotes/origin/${main}`]),
    ]);
    const envs = {} as Release['envs'];
    for (const s of STAGES) {
      const log = (
        await git(this.#repo, [
          'log',
          '-p',
          '-n',
          '30',
          '--format=%x00%cI',
          'refs/heads/main',
          '--',
          `${folder}/${s}/kustomization.yaml`,
        ])
      )
        .split('\0')
        .slice(1);
      const ran: Version[] = log.flatMap((entry) => {
        const [when, ...lines] = entry.split('\n'),
          m = lines
            .filter((l) => l.startsWith('+'))
            .map((l) => LINE.exec(l))
            .find(Boolean);
        return m ? [{ digest: m[1], commit: m[2] ?? '', title: m[3] || 'Unnamed version', at: Date.parse(when) }] : [];
      });
      const file = await git(this.#repo, ['show', `refs/heads/main:${folder}/${s}/kustomization.yaml`]);
      const now = file
        .split('\n')
        .map((l) => LINE.exec(l))
        .find(Boolean);
      if (!now) throw new Error(`${s} has no image`);
      const shared = await git(this.#repo, [
        'grep',
        '-hE',
        'name: [A-Z][A-Z0-9_]+',
        'refs/heads/main',
        '--',
        `${folder}/base`,
        `${folder}/${s}`,
      ]).catch(() => '');
      envs[s] = {
        digest: now[1],
        commit: now[2] ?? '',
        title: now[3] || 'Unnamed version',
        at: ran.find((v) => v.digest === now[1])?.at ?? 0,
        history: ran
          .filter((v, i) => v.digest !== now[1] && ran.findIndex((x) => x.digest === v.digest) === i)
          .slice(0, 10),
        settings: [...new Set([...shared.matchAll(/name: ([A-Z][A-Z0-9_]+)/g)].map((m) => m[1]))],
      };
    }
    const head = await git(appRepo, ['rev-parse', `refs/remotes/origin/${main}`]);
    const moving = await this.#moving(envs);
    let building: Release['building'] = null;
    if (!envs.dev.commit || !head.startsWith(envs.dev.commit)) {
      const runs: { name: string; status: string; conclusion: string; headSha: string }[] = JSON.parse(
        await this.#gh(['run', 'list', '-R', app, '-b', main, '-c', head, '--json', 'name,status,conclusion,headSha']),
      );
      const failed = runs.some(
          (r) => r.status === 'completed' && ['failure', 'timed_out', 'startup_failure'].includes(r.conclusion),
        ),
        done = runs.length > 0 && runs.every((r) => r.status === 'completed');
      building = {
        commit: head.slice(0, 7),
        title: plain(await git(appRepo, ['show', '-s', '--format=%s', head])),
        state: failed ? 'failed' : done ? 'arriving' : 'building',
      };
      // Dev has a timer of its own, but GitHub often runs those hours late.
      if (done && !failed && this.#saved.nudged !== head) {
        await this.#gh(['workflow', 'run', 'dev.yml', '-R', deploy]);
        this.#saved.nudged = head;
        this.#save();
      }
    }
    const waiting = {} as Record<Hop, Waiting[]>;
    for (const [to, from] of [
      ['staging', 'dev'],
      ['production', 'staging'],
    ] as const)
      waiting[to] = await this.#between(envs[to].commit, envs[from].commit);
    this.#view = { app, deploy, envs, moving, building, waiting, reached: await this.#reached(envs) };
    this.emit('update');
  }

  /** What is in one version and not in another. */
  async #between(old: string, next: string): Promise<Waiting[]> {
    if (!old || !next || old === next) return [];
    const out = await git(this.#at.appRepo, [
      'log',
      '--first-parent',
      '-n',
      '30',
      '--format=%h%x09%s',
      `${old}..${next}`,
    ]).catch(() => '');
    return out
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [commit, title] = l.split('\t');
        return { commit, title: plain(title) };
      });
  }

  async #moving(envs: Release['envs']): Promise<Moving[]> {
    const { deploy } = this.#at;
    type Listed = {
      number: number;
      url: string;
      title: string;
      headRefName: string;
      headRefOid: string;
      mergeStateStatus: string;
      isCrossRepository: boolean;
      statusCheckRollup: { name?: string; context?: string; status?: string; state?: string; conclusion?: string }[];
    };
    const open: Listed[] = JSON.parse(
      await this.#gh([
        'pr',
        'list',
        '-R',
        deploy,
        '--state',
        'open',
        '--limit',
        '30',
        '--json',
        'number,url,title,headRefName,headRefOid,mergeStateStatus,isCrossRepository,statusCheckRollup',
      ]),
    );
    const out: Moving[] = [];
    for (const p of open) {
      const to = /^release\/(staging|production)-/.exec(p.headRefName)?.[1] as Hop | undefined;
      if (!to || p.isCrossRepository) continue;
      const checks = p.statusCheckRollup.map((c) => {
        const end = (c.conclusion || c.state || '').toUpperCase();
        return {
          name: c.name ?? c.context ?? 'Check',
          state: /FAILURE|ERROR|TIMED_OUT|CANCELLED/.test(end)
            ? ('failed' as const)
            : /SUCCESS|SKIPPED|NEUTRAL/.test(end)
              ? ('passed' as const)
              : ('running' as const),
        };
      });
      const failed = checks.some((c) => c.state === 'failed'),
        passed =
          !failed && checks.length > 0 && checks.every((c) => c.state === 'passed') && p.mergeStateStatus === 'CLEAN';
      const wanted = this.#saved.wanted[p.number] === p.headRefOid;
      const move: Moving = {
        number: p.number,
        url: p.url,
        to,
        title: plain(p.title.replace(/^(Staging|Production): /, '').replace(/ \(going back\)$/, '')),
        checks,
        wanted,
        state: failed ? 'failed' : passed ? 'passed' : 'checking',
        back: / \(going back\)$/.test(p.title),
      };
      if (passed && wanted) {
        await this.#gh([
          'pr',
          'merge',
          String(p.number),
          '-R',
          deploy,
          '--squash',
          '--match-head-commit',
          p.headRefOid,
        ]);
        delete this.#saved.wanted[p.number];
        this.#log('good', `“${move.title}” is now the version for ${NAMES[to]}.`);
        await git(this.#repo, ['fetch', '-q', 'origin', '+refs/heads/main:refs/heads/main']);
        const file = await git(this.#repo, ['show', `refs/heads/main:${this.#at.folder}/${to}/kustomization.yaml`]),
          now = file
            .split('\n')
            .map((l) => LINE.exec(l))
            .find(Boolean);
        if (now && now[1] !== envs[to].digest)
          envs[to] = {
            ...envs[to],
            history: [envs[to], ...envs[to].history],
            digest: now[1],
            commit: now[2] ?? '',
            title: now[3] || 'Unnamed version',
            at: Date.now(),
          };
        continue;
      }
      if (failed && wanted)
        this.#log(
          'bad',
          `“${move.title}” was not released to ${NAMES[to]}: ${checks
            .filter((c) => c.state === 'failed')
            .map((c) => c.name)
            .join(', ')} failed.`,
        );
      out.push(move);
    }
    return out;
  }

  /** Copies the version from the environment before, or an earlier one of its own. It is finished once every check passes. */
  release(to: Hop, digest?: string) {
    return this.#run(async () => {
      const v = this.#view,
        { deploy, folder } = this.#at;
      if (!v) throw new Declined('Verbier is still reading where things are. Try again in a moment.');
      const from = v.envs[to === 'staging' ? 'dev' : 'staging'],
        next = digest ? v.envs[to].history.find((h) => h.digest === digest) : from;
      if (!next) throw new Declined(`That version was never on ${NAMES[to]}.`);
      if (next.digest === v.envs[to].digest)
        throw new Declined(`${to === 'staging' ? 'Staging' : 'Production'} already has that version.`);
      const other = v.moving.find((m) => m.to === to);
      if (other) throw new Declined(`“${other.title}” is already on its way to ${NAMES[to]}.`);
      const path = `${folder}/${to}/kustomization.yaml`,
        api = (rest: string[], body?: object) =>
          this.#gh(['api', ...rest, ...(body ? ['--input', '-'] : [])], body && JSON.stringify(body)).then((t) =>
            JSON.parse(t),
          );
      const main = (await api([`repos/${deploy}/git/ref/heads/main`])).object.sha as string;
      const file = await api([`repos/${deploy}/contents/${path}?ref=${main}`]),
        text = Buffer.from(file.content, 'base64').toString();
      const edited = text
        .split('\n')
        .map((l) => (LINE.test(l) ? `${/^ */.exec(l)![0]}digest: ${next.digest} # ${next.commit} ${next.title}` : l))
        .join('\n');
      if (edited === text) throw new Declined('There was nothing to change.');
      const name = `${to === 'staging' ? 'Staging' : 'Production'}: ${next.title}${digest ? ' (going back)' : ''}`,
        branch = `release/${to}-${next.commit || next.digest.slice(7, 14)}-${Date.now().toString(36)}`;
      await api(['-X', 'POST', `repos/${deploy}/git/refs`], { ref: `refs/heads/${branch}`, sha: main });
      const made = await api(['-X', 'PUT', `repos/${deploy}/contents/${path}`], {
        message: name,
        content: Buffer.from(edited).toString('base64'),
        sha: file.sha,
        branch,
      });
      const pull = await api(['-X', 'POST', `repos/${deploy}/pulls`], {
        title: name,
        head: branch,
        base: 'main',
        body: digest
          ? `Puts the version from commit \`${next.commit}\` back on ${to}.`
          : `Moves the image from commit \`${next.commit}\` from ${to === 'staging' ? 'dev' : 'staging'} to ${to}.`,
      });
      this.#saved.wanted[pull.number] = made.commit.sha;
      this.#view = {
        ...v,
        moving: [
          ...v.moving,
          {
            number: pull.number,
            url: pull.html_url,
            to,
            title: plain(next.title),
            checks: [],
            wanted: true,
            state: 'checking',
            back: !!digest,
          },
        ],
      };
      this.#log(
        'plain',
        `${digest ? 'Going back to' : 'Releasing'} “${plain(next.title)}” ${digest ? 'on' : 'to'} ${NAMES[to]}. GitHub is checking it first.`,
      );
      this.#save();
    });
  }

  /** Finishes a release someone opened on GitHub, once its checks pass. */
  finish(number: number) {
    return this.#run(async () => {
      if (!this.#view?.moving.some((m) => m.number === number)) throw new Declined('That release is no longer open.');
      const p = JSON.parse(
        await this.#gh(['pr', 'view', String(number), '-R', this.#at.deploy, '--json', 'headRefOid']),
      );
      this.#saved.wanted[number] = p.headRefOid;
      this.#view = {
        ...this.#view,
        moving: this.#view.moving.map((m) => (m.number === number ? { ...m, wanted: true } : m)),
      };
      this.#save();
    });
  }

  /** Closes a release that isn't wanted or didn't pass. Nothing that is running changes. */
  cancel(number: number) {
    return this.#run(async () => {
      const m = this.#view?.moving.find((x) => x.number === number);
      if (!m) throw new Declined('That release is no longer open.');
      await this.#gh(['pr', 'close', String(number), '-R', this.#at.deploy]);
      delete this.#saved.wanted[number];
      this.#view = { ...this.#view!, moving: this.#view!.moving.filter((x) => x.number !== number) };
      this.#log('plain', `“${m.title}” was not released to ${NAMES[m.to]}. Cancelled.`);
      this.#save();
    });
  }

  /** Merges exactly the version that was checked here. GitHub refuses if its own checks haven't passed. */
  merge(number: number, head: string, title: string) {
    return this.#run(async () => {
      try {
        await this.#gh(['pr', 'merge', String(number), '-R', this.#at.app, '--squash', '--match-head-commit', head]);
      } catch (err) {
        throw new Declined(
          /not mergeable|status check|expected|conflict/i.test((err as Error).message)
            ? 'GitHub won’t merge it yet. Its own checks may still be running, or it clashes with something newer.'
            : `GitHub refused it: ${(err as Error).message}`,
        );
      }
      this.#log('good', `“${title}” merged. A build for dev has started.`);
    });
  }

  /** How far each merged change has come. */
  async #reached(envs: Release['envs']): Promise<Release['reached']> {
    const out: Release['reached'] = {};
    for (const commit of this.#at.merged?.() ?? []) {
      for (const s of ['production', 'staging', 'dev'] as const) {
        if (
          envs[s].commit &&
          (await git(this.#at.appRepo, ['merge-base', '--is-ancestor', commit, envs[s].commit]).then(
            () => true,
            () => false,
          ))
        ) {
          out[commit] = s;
          break;
        }
      }
    }
    return out;
  }
}

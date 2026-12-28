import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Build } from './build.ts';
import { replay } from './compare.ts';
import { weighed } from './decisions.ts';
import { weighty } from './gates.ts';
import { git } from './git.ts';
import { Queue, Refused, type Records } from './records.ts';
import { judge, review, reviewer, type Review } from './review.ts';
import { start, type Running } from './runner.ts';
import type { Change } from './types.ts';

/** Raise this whenever the code review asks for something else, so that changes are read again. */
const READING = 'reading 2';

/** Runs the code reviews, one change at a time. What Claude is asked, and how its answer is judged, is in review.ts. */
export class Reviews {
  #records: Records;
  #queue = new Queue();
  constructor(records: Records) {
    this.#records = records;
  }

  /** Has Claude read the change, then lets the running app decide which of its findings are real. */
  start(id: string) {
    const c = this.#records.change(id),
      r = c.report;
    if (!r || this.#records.jobs.has(`review ${id}`)) return;
    const still = () => {
      const now = this.#records.store.get<Change>(`change:${id}`);
      return !this.#records.closing && now?.report?.sha === r.sha && now.status === 'ready';
    };
    const put = (next: Review) => {
      if (still())
        this.#records.update(id, (x) => {
          x.review = next;
          if (next.state === 'done')
            x.decisions = Object.fromEntries(
              Object.entries(x.decisions).filter(
                ([k, d]) => !k.startsWith('review:') || next.findings.some((f) => f.key === k && weighed(f) === d.saw),
              ),
            );
        });
    };
    const job = this.#queue
      .run(async () => {
        if (!still()) return;
        const [live, next] = [await this.#records.build(r.baseSha), await this.#records.build(r.sha)];
        const diff = await git(this.#records.opts.repo, ['diff', '--no-color', '--no-ext-diff', r.baseSha, r.sha]),
          of = createHash('sha256').update(READING).update(diff).digest('hex');
        if (r.simpleOnly) return put({ state: 'done', findings: [], looked: {}, of, skipped: true });
        // What Claude read stays true for the same change, whatever happens to it meanwhile.
        const had = this.#records.store.get<Pick<Review, 'of' | 'findings' | 'looked'>>(`read:${id}`),
          same = had?.of === of ? had : null;
        put({ state: 'running', findings: same?.findings ?? [], looked: same?.looked ?? {}, of });
        const { findings, looked } =
          same ??
          (await review(
            next.dir,
            diff,
            `${c.title}\n${c.says}`,
            this.#records.opts.reviewer ?? reviewer(this.#records.stop.signal),
          ));
        if (!same) this.#records.store.put(`read:${id}`, { of, findings, looked });
        const judged = [];
        for (const f of findings) judged.push(f.trap && !this.#records.closing ? await this.#spring(f, live, next) : f);
        const rank = (f: Review['findings'][number]) =>
          weighty(f) ? (f.proof === 'shown' ? 0 : 1) : f.proof === 'already' ? 3 : 2;
        put({ state: 'done', findings: judged.sort((a, b) => rank(a) - rank(b)), looked, of });
        const n = judged.filter(weighty).length;
        if (still())
          this.#records.log(
            n ? 'bad' : 'good',
            `Code review of “${c.title}” finished: ${n ? `${n} serious ${n === 1 ? 'problem' : 'problems'}` : 'nothing serious'}.`,
            id,
          );
      })
      .catch((err: Error) => {
        if (this.#records.closing) return;
        put({ state: 'failed', findings: [], looked: {}, of: '', error: err.message });
        this.#records.log('bad', `The code review of “${c.title}” didn’t finish: ${err.message}`, id);
      })
      .finally(() => {
        this.#records.jobs.delete(`review ${id}`);
        // It was checked again meanwhile, so what was just read may be out of date.
        const now = this.#records.store.get<Change>(`change:${id}`);
        if (!this.#records.closing && now?.status === 'ready' && now.report?.sha !== r.sha) this.start(id);
      });
    if (!c.review || c.review.state === 'failed')
      this.#records.update(id, (x) => {
        x.review = { state: 'running', findings: [], looked: {}, of: '' };
      });
    this.#records.jobs.set(`review ${id}`, job);
  }

  again(id: string) {
    const c = this.#records.change(id);
    if (c.status !== 'ready' || c.review?.state === 'running') throw new Refused('It can’t be reviewed right now.');
    this.#records.store.put(`read:${id}`, null);
    this.#records.update(id, (x) => {
      delete x.review;
    });
    this.start(id);
  }

  /** Each finding gets its own fresh copies, so one can't disturb the next. */
  async #spring(f: Review['findings'][number], live: Build, next: Build) {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'verbier-proof-'))),
      apps: Running[] = [];
    try {
      const replies = await Promise.all(
        [live, next].map(async (b, i) => {
          const data = join(folder, String(i));
          mkdirSync(data, { recursive: true });
          const app = await start(b, Object.fromEntries(next.config.settings.map((s) => [s, 'check'])), data);
          apps.push(app);
          return replay(app.port, f.trap!.requests);
        }),
      );
      return judge(f, replies[0], replies[1]);
    } catch {
      return { ...f, proof: 'read' as const };
    } finally {
      await Promise.all(apps.map((a) => a.stop()));
      rmSync(folder, { recursive: true, force: true });
    }
  }
}

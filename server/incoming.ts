import { comment, settled } from './comment.ts';
import { combine, git } from './git.ts';
import type { Records } from './records.ts';
import type { Change } from './types.ts';

type Incoming = Pick<Change, 'id' | 'head' | 'author' | 'title' | 'says' | 'pull'>;

/** What is waiting to be released: open pull requests, or branches for a project that isn't on GitHub. */
export async function incoming(records: Records): Promise<Incoming[]> {
  const { repo, pulls, main = 'main' } = records.opts;
  if (pulls) {
    const open = await pulls(),
      ids = new Set(open.map((p) => `pr-${p.number}`));
    await closed(records, ids);
    const out: Incoming[] = open.map((p) => ({
      id: `pr-${p.number}`,
      head: p.head,
      author: p.author,
      title: p.title,
      says: p.says,
      pull: { number: p.number, url: p.url, branch: p.branch },
    }));
    if (records.opts.released) return out;
    // Work merged on GitHub isn't released yet, so it is a change too. Work released from here first is already in.
    const head = await git(repo, ['rev-parse', `refs/remotes/origin/${main}`]).catch(() => null),
      live = records.env('prod').live.sha;
    const joined = head && (await combine(repo, live, head, 'Verbier: merged'));
    const tree = (sha: string) => git(repo, ['rev-parse', `${sha}^{tree}`]);
    if (head && (!joined || (await tree(joined)) !== (await tree(live))))
      out.push({
        id: 'merged',
        head,
        author: 'GitHub',
        title: 'Merged and not released yet',
        says: `Everything merged into ${main} since the last release.`,
      });
    return out;
  }
  const lines = await git(repo, [
    'for-each-ref',
    'refs/heads',
    '--format=%(refname:short)%09%(objectname)%09%(authorname)%09%(subject)',
  ]);
  return lines
    .split('\n')
    .map((l) => l.split('\t'))
    .filter(([id]) => id !== main)
    .map(([id, head, author, title]) => ({ id, head, author, title, says: '' }));
}

/** Notes which pull requests were closed, reopened or merged since the last look. */
async function closed(records: Records, ids: Set<string>) {
  for (const c of records.changes()) {
    if (!c.pull || c.status === 'rolling') continue;
    const open = ids.has(c.id),
      unknown = c.pull.merged === undefined && !!records.opts.mergedAs;
    if (open ? !c.pull.closed : c.pull.closed && !unknown) continue;
    // Undefined means GitHub couldn't say, so it is asked again next time.
    const merged = open ? undefined : await records.opts.mergedAs?.(c.pull.number).catch(() => undefined);
    if (!open && c.pull.closed && merged === undefined) continue;
    records.update(c.id, (x) => {
      const { closed: _, merged: __, ...pull } = x.pull!;
      x.pull = open ? pull : { ...pull, closed: true, ...(merged !== undefined && { merged }) };
    });
  }
}

/** Tells each pull request where it stands, whenever that has changed. */
export async function tell(records: Records) {
  for (const c of records.changes()) {
    if (!records.opts.post || records.closing || !settled(c)) continue;
    const text = comment(c, records.blockers(c), !!records.opts.released),
      last = records.store.get<{ text: string; tried: number; failed?: true }>(`told:${c.id}`);
    if (last?.text === text && (!last.failed || Date.now() - last.tried < 5 * 60_000)) continue;
    try {
      await records.opts.post(c.pull!.number, text);
      records.store.put(`told:${c.id}`, { text, tried: Date.now() });
      records.log('plain', `Result posted on pull request #${c.pull!.number}.`, c.id);
    } catch (err) {
      records.store.put(`told:${c.id}`, { text, tried: Date.now(), failed: true });
      records.log(
        'bad',
        `The result could not be posted on pull request #${c.pull!.number}: ${(err as Error).message}`,
        c.id,
      );
    }
  }
}

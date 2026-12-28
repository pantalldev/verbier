import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { MARK } from './comment.ts';
import { git } from './git.ts';

const run = promisify(execFile);
export type Pull = {
  number: number;
  head: string;
  author: string;
  title: string;
  says: string;
  url: string;
  branch: string;
};

/** "owner/name" when an address is on GitHub. */
export const slug = (address: string): string | null =>
  /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(
    address,
  )?.[1] ?? null;

/** Drafts aren't finished. Ones from forks are left out because anybody can open those on a public repository, and their code would run here by itself. */
export const wanted = (listed: string): Pull[] =>
  JSON.parse(listed)
    .filter((p: any) => !p.isDraft && p.isCrossRepository === false)
    .map((p: any) => ({
      number: p.number,
      head: p.headRefOid,
      author: p.author?.login ?? 'unknown',
      title: p.title,
      says: (p.body ?? '').replace(/^.*Generated with \[Claude Code\].*$/m, '').trim(),
      url: p.url,
      branch: p.headRefName,
    }));

/** The open pull requests with their code, using the GitHub login already on this computer. Only reads. */
export async function openPulls(repo: string, name: string): Promise<Pull[]> {
  const { stdout } = await run(
    'gh',
    [
      'pr',
      'list',
      '-R',
      name,
      '--state',
      'open',
      '--limit',
      '100',
      '--json',
      'number,title,body,headRefName,headRefOid,author,url,isDraft,isCrossRepository',
    ],
    { maxBuffer: 1 << 24, timeout: 30_000 },
  );
  const pulls = wanted(stdout);
  await git(repo, [
    'fetch',
    '-q',
    'origin',
    '+refs/heads/*:refs/remotes/origin/*',
    ...pulls.map((p) => `+refs/pull/${p.number}/head:refs/pulls/${p.number}`),
  ]);
  // GitHub can list a push a moment before its code can be fetched. Those are picked up next time.
  const here = await Promise.all(
    pulls.map((p) =>
      git(repo, ['rev-parse', `refs/pulls/${p.number}`]).then(
        (sha) => sha === p.head,
        () => false,
      ),
    ),
  );
  return pulls.filter((_, i) => here[i]);
}

/** The commit a closed pull request became, or null when it was closed without merging. */
export async function mergedAs(name: string, number: number): Promise<string | null> {
  const { stdout } = await run('gh', ['pr', 'view', String(number), '-R', name, '--json', 'state,mergeCommit'], {
    timeout: 30_000,
  });
  const p = JSON.parse(stdout);
  return p.state === 'MERGED' ? (p.mergeCommit?.oid ?? null) : null;
}

const api = (args: string[], body?: string) =>
  new Promise<string>((resolve, reject) => {
    const child = spawn('gh', ['api', ...args, ...(body === undefined ? [] : ['--input', '-'])], { timeout: 30_000 });
    let out = '',
      err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0 ? resolve(out) : reject(new Error(err.trim().split('\n')[0] || 'GitHub refused it.')),
    );
    child.stdin.on('error', () => {});
    child.stdin.end(body);
  });

/** Keeps one comment on a pull request. Only ever edits one this login wrote. */
export async function postComment(name: string, number: number, text: string): Promise<void> {
  const me = (await api(['user', '--jq', '.login'])).trim();
  const listed = await api([
    `repos/${name}/issues/${number}/comments?per_page=100`,
    '--paginate',
    '--jq',
    '.[] | {id, by: .user.login, body} | @json',
  ]);
  const mine = listed
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .find((c) => c.by === me && c.body.startsWith(MARK));
  await api(
    mine
      ? ['-X', 'PATCH', `repos/${name}/issues/comments/${mine.id}`]
      : ['-X', 'POST', `repos/${name}/issues/${number}/comments`],
    JSON.stringify({ body: text }),
  );
}

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export async function git(repo: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', ['-C', repo, ...args], { maxBuffer: 32 * 1024 * 1024 });
  return stdout.trimEnd();
}

/** Combines a branch with what is live, without touching any working copy. Returns null if they clash. */
export async function combine(repo: string, live: string, head: string, message: string): Promise<string | null> {
  let tree: string;
  try {
    tree = (await git(repo, ['merge-tree', '--write-tree', live, head])).split('\n')[0];
  } catch (err) {
    if ((err as { code?: number }).code === 1) return null;
    throw err;
  }
  // Fixed dates make the result repeatable: same inputs, same commit.
  const date = await git(repo, ['show', '-s', '--format=%cI', head]);
  const { stdout } = await run('git', ['-C', repo, 'commit-tree', tree, '-p', live, '-p', head, '-m', message], {
    env: {
      PATH: process.env.PATH,
      GIT_AUTHOR_NAME: 'Verbier',
      GIT_AUTHOR_EMAIL: 'bot@verbier.localhost',
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: 'Verbier',
      GIT_COMMITTER_EMAIL: 'bot@verbier.localhost',
      GIT_COMMITTER_DATE: date,
    },
  });
  return stdout.trim();
}

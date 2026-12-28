// Runs in GitHub Actions after the checks. Saves each pull request's results as one file on the `results` branch,
// which the interface reads. Only pull requests from the repository itself are recorded, not forks.
// Usage: node server/record.ts <workflow file>
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repo = process.env.GITHUB_REPOSITORY!,
  workflow = process.argv[2];
const gh = (args: string[], input?: string) =>
  execFileSync('gh', args, { encoding: 'utf8', input, maxBuffer: 1 << 26, stdio: ['pipe', 'pipe', 'inherit'] });
const api = <T>(path: string): T => JSON.parse(gh(['api', path]));
const attempt = <T>(job: () => T): T | null => {
  try {
    return job();
  } catch {
    return null;
  }
};

type Pull = {
  number: number;
  title: string;
  body: string;
  url: string;
  state: string;
  headRefOid: string;
  isCrossRepository: boolean;
};
type Run = { id: number; html_url: string; status: string; conclusion: string; event: string; updated_at: string };

const old = attempt(() => api<{ content: string; sha: string }>(`repos/${repo}/contents/results.json?ref=results`));
const before = old && JSON.parse(Buffer.from(old.content, 'base64').toString());

function result(p: Pull) {
  const saved = before?.pulls.find((x: { number: number }) => x.number === p.number)?.result ?? null;
  const { workflow_runs: runs } = api<{ workflow_runs: Run[] }>(
    `repos/${repo}/actions/workflows/${workflow}/runs?head_sha=${p.headRefOid}&event=pull_request`,
  );
  const run = runs.find((r) => r.status === 'completed');
  if (!run || (saved?.run === run.html_url && saved.at === run.updated_at && saved.conclusion)) return saved;
  const dir = mkdtempSync(join(tmpdir(), 'results-'));
  attempt(() => gh(['run', 'download', String(run.id), '-R', repo, '-D', dir]));
  const read = (name: string) => {
    const f = join(dir, name, `${name}.json`);
    return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
  };
  return {
    head: p.headRefOid,
    run: run.html_url,
    at: run.updated_at,
    conclusion: run.conclusion,
    compare: read('compare'),
    rehearsal: read('rehearsal'),
  };
}

const pulls = (
  JSON.parse(
    gh([
      'pr',
      'list',
      '-R',
      repo,
      '--state',
      'all',
      '--limit',
      '50',
      '--json',
      'number,title,body,url,state,headRefOid,isCrossRepository',
    ]),
  ) as Pull[]
)
  .filter((p) => !p.isCrossRepository)
  .map((p) => ({
    number: p.number,
    title: p.title,
    says: p.body.split('🤖')[0].trim(),
    url: p.url,
    state: p.state,
    head: p.headRefOid,
    result: result(p),
  }));

// In the config repository, also say what each environment is set to.
const environments = ['dev', 'staging', 'production'].flatMap((name) => {
  const file = `corner-shop/${name}/kustomization.yaml`;
  const m = existsSync(file) && /digest: (sha256:[0-9a-f]{64}) # (\w+) (.+)/.exec(readFileSync(file, 'utf8'));
  return m ? [{ name, digest: m[1], commit: m[2], title: m[3] }] : [];
});

if (!old && !attempt(() => api(`repos/${repo}/git/ref/heads/results`))) {
  const { object } = api<{ object: { sha: string } }>(`repos/${repo}/git/ref/heads/main`);
  gh(['api', `repos/${repo}/git/refs`, '-f', 'ref=refs/heads/results', '-f', `sha=${object.sha}`]);
}
const text = JSON.stringify({ environments, pulls });
if (before && JSON.stringify(before) === text) console.log('Nothing new.');
else {
  gh(
    ['api', '-X', 'PUT', `repos/${repo}/contents/results.json`, '--input', '-'],
    JSON.stringify({
      message: 'Update results',
      branch: 'results',
      content: Buffer.from(text).toString('base64'),
      ...(old && { sha: old.sha }),
    }),
  );
  console.log(`Saved ${pulls.length} pull requests.`);
}

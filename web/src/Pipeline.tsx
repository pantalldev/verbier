import { useEffect, useState } from 'react';
import type { Verdict } from '../../server/images.ts';
import { Difference } from './Difference.tsx';

const OWNER = 'https://github.com/pantalldev';
const data = (repo: string) => `https://raw.githubusercontent.com/pantalldev/${repo}/results/results.json`;

type Rehearsal = {
  env: string;
  outcome: 'released' | 'rolled_back' | 'unfinished';
  restored: boolean | null;
  tests: { weight: number; passed: boolean; log: string }[];
  /** Ready pods on each image, about once a second. */
  timeline: { t: number; live: number; next: number }[];
};
type Pull = {
  number: number;
  title: string;
  says: string;
  url: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  head: string;
  result: null | {
    head: string;
    run: string;
    at: string;
    conclusion: string;
    compare: (Verdict & { against: string; live: string; next: string }) | null;
    rehearsal: Rehearsal | null;
  };
};
type Results = { environments: { name: string; digest: string; commit: string; title: string }[]; pulls: Pull[] };
type Kind = 'code' | 'release';
type Tone = 'good' | 'bad' | '';

const image = (ref: string) => /sha256:([0-9a-f]{8})/.exec(ref)?.[1];
const when = (at: string) =>
  new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const name = (s: string) => s[0].toUpperCase() + s.slice(1);
const affected = (c: Verdict) => c.differences.reduce((n, d) => n + d.count - (d.overlap ?? 0), 0);
const failedTest = (r: Rehearsal) => r.tests.find((t) => !t.passed);

function standing(p: Pull, kind: Kind): { label: string; reason: string; tone: Tone } {
  const c = p.result?.compare,
    r = p.result?.rehearsal;
  if (p.state === 'MERGED')
    return {
      label: 'Merged',
      reason: kind === 'code' ? 'Dev picks up the new image automatically.' : 'The configuration now uses this image.',
      tone: 'good',
    };
  if (p.state === 'CLOSED') return { label: 'Closed', reason: 'Closed without merging.', tone: '' };
  if (!p.result || p.result.head !== p.head)
    return {
      label: 'Checking',
      reason: 'Results for the latest commit are not in yet. They appear here within five minutes of finishing.',
      tone: '',
    };
  if (c?.blocked.length) return { label: 'Blocked', reason: c.blocked.join(' ').replaceAll('`', ''), tone: 'bad' };
  if (r?.outcome === 'rolled_back') {
    const t = failedTest(r);
    return {
      label: 'Rolled back in rehearsal',
      tone: 'bad',
      reason: `${t ? `${t.log.split('\n').at(-1)} with ${t.weight}% of pods on the new image. ` : ''}${r.restored ? 'Every pod is back on the previous image.' : 'The previous image is not back on every pod.'}`,
    };
  }
  if (!c || (kind === 'release' && r?.outcome !== 'released'))
    return { label: 'Checks did not finish', reason: 'The check run has the details.', tone: 'bad' };
  return { label: 'Ready to approve', reason: 'Merging the pull request approves it.', tone: 'good' };
}

function Table({ pulls, kind, root }: { pulls: Pull[]; kind: Kind; root: string }) {
  return (
    <div className="scroll">
      <table className="list">
        <thead>
          <tr>
            <th>{kind === 'code' ? 'Change' : 'Release'}</th>
            <th>Status</th>
            <th>Differences</th>
            <th>Rollback</th>
            <th>Settings</th>
            {kind === 'release' && <th>Rollout rehearsal</th>}
            <th>Checked</th>
          </tr>
        </thead>
        <tbody>
          {pulls.map((p) => {
            const s = standing(p, kind),
              c = p.result?.compare,
              r = p.result?.rehearsal;
            return (
              <tr key={p.number}>
                <td>
                  <a href={`${root}/${kind}/${p.number}`}>{p.title}</a>
                  <code>#{p.number}</code>
                </td>
                <td className={s.tone}>{s.label}</td>
                <td>
                  {c &&
                    (c.differences.length
                      ? `${c.differences.length}, in ${affected(c)} of ${c.replayed} requests`
                      : 'None')}
                </td>
                <td className={c && !c.undo.safe ? 'bad' : ''}>{c && (c.undo.safe ? 'Safe' : 'Unsafe')}</td>
                <td className={c?.missing.length ? 'bad' : ''}>{c && (c.missing.length ? 'Missing' : 'Complete')}</td>
                {kind === 'release' && (
                  <td className={r && r.outcome !== 'released' ? 'bad' : ''}>
                    {r &&
                      { released: 'Reached 100%', rolled_back: 'Rolled back', unfinished: 'Did not finish' }[r.outcome]}
                  </td>
                )}
                <td>{p.result && when(p.result.at)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Overview({ code, deploy, root }: { code: Results; deploy: Results; root: string }) {
  // A pull request that passed with nothing to compare changed the setup, not a version.
  const live = (pulls: Pull[]) =>
    pulls.filter((p) => p.state !== 'CLOSED' && !(p.result?.conclusion === 'success' && !p.result.compare));
  return (
    <main>
      <h1>Corner Shop</h1>
      <p className="lede">
        Verbier replays the same requests against the current version and the new one before code merges and before each
        release, then rehearses the rollout in a temporary Kubernetes cluster. This is a sample app, and some changes
        contain planted bugs.
      </p>
      <ol className="stages three">
        {deploy.environments.map((e) => (
          <li key={e.name}>
            <b>{name(e.name)}</b>
            <span>{e.title}</span>
            <span>
              Commit{' '}
              <a href={`${OWNER}/corner-shop/commit/${e.commit}`}>
                <code>{e.commit}</code>
              </a>
              , image <code>{image(e.digest)}</code>
            </span>
          </li>
        ))}
      </ol>
      <p className="soft note">
        What <a href={`${OWNER}/verbier-deploy`}>verbier-deploy</a> sets for each environment. No permanent cluster is
        connected yet, so nothing is deployed outside the rehearsals.
      </p>
      <section>
        <h2>
          Releases <span className="soft">pull requests in verbier-deploy</span>
        </h2>
        <Table pulls={live(deploy.pulls)} kind="release" root={root} />
      </section>
      <section>
        <h2>
          Code changes <span className="soft">pull requests in corner-shop</span>
        </h2>
        <Table pulls={live(code.pulls)} kind="code" root={root} />
      </section>
    </main>
  );
}

function Rollout({ r }: { r: Rehearsal }) {
  const top = Math.max(1, ...r.timeline.map((p) => p.live + p.next)),
    peak = Math.max(0, ...r.timeline.map((p) => p.next)),
    last = r.timeline.at(-1)?.t ?? 0;
  return (
    <section>
      <h2>
        Rollout rehearsal{' '}
        <span className="soft">
          {r.env}, {last} seconds
        </span>
      </h2>
      {r.timeline.length > 1 && (
        <>
          <p className="soft">Ready pods on each image, out of {top}</p>
          <svg
            className="chart"
            viewBox={`0 0 ${r.timeline.length * 4} 60`}
            preserveAspectRatio="none"
            role="img"
            aria-label={`The new image reached at most ${peak} ready pods in ${last} seconds`}
          >
            {r.timeline.map((p, i) => (
              <g key={i}>
                <rect
                  className="current"
                  x={i * 4}
                  width="3.4"
                  y={60 - (p.live / top) * 60}
                  height={(p.live / top) * 60}
                />
                <rect
                  className="new"
                  x={i * 4}
                  width="3.4"
                  y={60 - ((p.live + p.next) / top) * 60}
                  height={(p.next / top) * 60}
                />
              </g>
            ))}
          </svg>
          <p className="legend">
            <i className="current" />
            Previous image
            <i className="new" />
            New image
          </p>
        </>
      )}
      {r.tests.length > 0 ? (
        <div className="scroll">
          <table className="checks">
            <thead>
              <tr>
                <th>Canary test</th>
                <th>Result</th>
                <th>Output</th>
              </tr>
            </thead>
            <tbody>
              {r.tests.map((t, i) => (
                <tr key={i}>
                  <th scope="row">{t.weight}% of pods</th>
                  <td className={t.passed ? 'good' : 'bad'}>{t.passed ? 'Passed' : 'Failed'}</td>
                  <td>
                    <pre className="plain">{t.log}</pre>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="soft">{name(r.env)} moves in one step, with health checks but no canary test.</p>
      )}
    </section>
  );
}

function Page({ pull: p, kind, root }: { pull: Pull; kind: Kind; root: string }) {
  const s = standing(p, kind),
    c = p.result?.compare,
    r = p.result?.rehearsal;
  const base = c ? name(c.against) : 'Current';
  const stages: [string, string, Tone][] = [
    [
      'Comparison',
      !c ? 'No result' : c.blocked.length ? 'Blocked' : `${c.replayed} requests replayed`,
      !c ? '' : c.blocked.length ? 'bad' : 'good',
    ],
    ...(kind === 'release'
      ? [
          [
            'Rollout rehearsal',
            !r
              ? 'No result'
              : r.outcome === 'released'
                ? 'Reached 100%'
                : r.outcome === 'rolled_back'
                  ? `Rolled back${failedTest(r) ? ` at ${failedTest(r)!.weight}%` : ''}`
                  : 'Did not finish',
            !r ? '' : r.outcome === 'released' ? 'good' : 'bad',
          ] as [string, string, Tone],
        ]
      : []),
    [
      'Approval',
      { OPEN: 'Not merged', MERGED: 'Merged', CLOSED: 'Closed' }[p.state],
      p.state === 'MERGED' ? 'good' : '',
    ],
  ];
  return (
    <main>
      <p className="crumb">
        <a href={root}>Corner Shop</a> / {kind === 'code' ? 'corner-shop' : 'verbier-deploy'} <code>#{p.number}</code>
      </p>
      <h1>{p.title}</h1>
      <p className="soft says">{p.says.replaceAll('`', '')}</p>
      {p.result && (
        <p className="meta">
          {c && image(c.next) && (
            <>
              {base} <code>{image(c.live)}</code> · new <code>{image(c.next)}</code> ·{' '}
            </>
          )}
          commit <code>{p.result.head.slice(0, 7)}</code> · checked {when(p.result.at)}
        </p>
      )}
      <ol className={`stages ${kind === 'code' ? 'two' : 'three'}`}>
        {stages.map(([title, value, tone]) => (
          <li key={title} className={tone}>
            <b>{title}</b>
            <span>{value}</span>
          </li>
        ))}
      </ol>
      <section className="action">
        <p>
          <b className={s.tone === 'bad' ? 'bad' : ''}>{s.label}.</b> {s.reason}
        </p>
        <div className="row">
          <a className={s.label === 'Ready to approve' ? 'button primary' : 'button'} href={p.url}>
            {s.label === 'Ready to approve' ? 'Approve on GitHub' : 'Open pull request'}
          </a>
          {p.result && <a href={p.result.run}>View check run</a>}
        </div>
      </section>
      {r && <Rollout r={r} />}
      {c && (
        <>
          <section>
            <h2>
              Differences from {c.against}{' '}
              <span className="soft">
                {c.differences.length}, in {affected(c)} of {c.replayed} requests
              </span>
            </h2>
            {!c.differences.length && <p className="soft">Every response was identical.</p>}
            {c.differences.map((d) => (
              <Difference key={d.key} d={d} base={base} />
            ))}
          </section>
          <section>
            <h2>Checks</h2>
            <div className="scroll">
              <table className="checks">
                <thead>
                  <tr>
                    <th>Check</th>
                    <th>Result</th>
                    <th>Evidence</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">Behavior comparison</th>
                    <td className={affected(c) ? 'warn' : 'good'}>
                      {affected(c) ? `${affected(c)} differ` : 'Identical'}
                    </td>
                    <td>
                      {c.replayed} requests replayed: {c.replayed - affected(c)} identical, {affected(c)} different
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">Rollback</th>
                    <td className={c.undo.safe ? 'good' : 'bad'}>{c.undo.safe ? 'Safe' : 'Unsafe'}</td>
                    <td>{c.undo.note}</td>
                  </tr>
                  <tr>
                    <th scope="row">Settings</th>
                    <td className={c.missing.length ? 'bad' : 'good'}>{c.missing.length ? 'Missing' : 'Complete'}</td>
                    <td>
                      {c.missing.length ? (
                        <code>{c.missing.join(', ')}</code>
                      ) : (
                        'Every setting the new image needs is configured'
                      )}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </main>
  );
}

/** Used by the local app and the public site. `path` is empty, or for example "release/4". */
export function Pipeline({ path, root }: { path: string; root: string }) {
  const [results, setResults] = useState<{ code: Results; deploy: Results } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const get = (repo: string): Promise<Results> =>
      fetch(data(repo), { cache: 'no-cache' }).then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.json();
      });
    const load = () =>
      Promise.all([get('corner-shop'), get('verbier-deploy')]).then(
        ([code, deploy]) => {
          setResults({ code, deploy });
          setFailed(false);
        },
        () => setFailed(true),
      );
    void load();
    const timer = setInterval(load, 60_000);
    return () => clearInterval(timer);
  }, []);
  if (!results)
    return (
      <p className={`wait ${failed ? 'bad' : 'soft'}`}>
        {failed ? 'The results could not be loaded from GitHub. Trying again in a minute.' : 'Loading…'}
      </p>
    );
  const [kind, number] = path.split('/') as [Kind, string];
  const pull = (kind === 'code' ? results.code : results.deploy).pulls.find((p) => String(p.number) === number);
  return pull ? <Page pull={pull} kind={kind} root={root} /> : <Overview {...results} root={root} />;
}

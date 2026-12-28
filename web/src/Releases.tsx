import { useState } from 'react';
import type { Hop, Moving, Release, Stage } from '../../server/line.ts';
import type { Act } from './live.ts';
import { when } from './status.ts';

const TITLES: Record<Stage, string> = { dev: 'Dev', staging: 'Staging', production: 'Production' };
const WHO: Record<Stage, string> = {
  dev: 'Gets every merged change by itself',
  staging: 'Where your team tries it',
  production: 'What customers get',
};
const bare = (title: string) => title.replace(/ \(#?\d+\)$/, '');
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function Move({ m, act, busy }: { m: Moving; act: Act; busy: boolean }) {
  const failed = m.checks.filter((c) => c.state === 'failed'),
    left = m.checks.filter((c) => c.state === 'running');
  return (
    <div className="move" aria-live="polite">
      <p>
        <b>
          {m.back ? 'Going back to' : 'On its way:'} “{m.title}”
        </b>
      </p>
      <p className={failed.length ? 'bad' : 'soft'}>
        {failed.length
          ? `Stopped. ${failed.map((c) => c.name).join(' and ')} failed, so nothing changed.`
          : m.state === 'passed'
            ? m.wanted
              ? 'Every check passed. Finishing now.'
              : 'Every check passed. It is waiting for you.'
            : `GitHub is checking it${left.length ? `: ${left.map((c) => c.name.toLowerCase()).join(', ')}` : ''}. ${m.wanted ? 'It finishes by itself if everything passes.' : ''}`}
      </p>
      <div className="row">
        {!m.wanted && m.state !== 'failed' && (
          <button className="primary" disabled={busy} onClick={() => act('finish', { number: m.number })}>
            {m.state === 'passed' ? 'Release it' : 'Release it when it passes'}
          </button>
        )}
        <button disabled={busy} onClick={() => act('cancel', { number: m.number })}>
          {failed.length ? 'Close it' : 'Cancel'}
        </button>
        <a href={m.url} target="_blank" rel="noreferrer">
          See the checks
        </a>
      </div>
    </div>
  );
}

export function Releases({
  line: r,
  act,
  busy,
}: {
  line: (Release & { events: { at: number; tone: string; text: string }[] }) | 'reading';
  act: Act;
  busy: boolean;
}) {
  const [asking, setAsking] = useState<string | null>(null);
  if (r === 'reading')
    return (
      <main>
        <h1>Releases</h1>
        <p className="soft">Reading from GitHub where each version is…</p>
      </main>
    );
  const send = (to: Hop, digest?: string) => {
    setAsking(null);
    void act('release', { to, digest });
  };

  return (
    <main>
      <h1>Releases</h1>
      <p className="soft">
        A merged change goes to dev by itself. You decide when it goes on to staging, and then to production.
      </p>
      {r.error && <p className="bad">{r.error}. This is what was true before that.</p>}
      <ol className="line">
        {(['dev', 'staging', 'production'] as const).map((s) => {
          const env = r.envs[s],
            move = r.moving.find((m) => m.to === s),
            before = s === 'production' ? 'staging' : 'dev';
          const next = s === 'dev' ? [] : r.waiting[s],
            behind = s !== 'dev' && r.envs[before].digest !== env.digest,
            last = env.history[0];
          return (
            <li key={s}>
              <h2>{TITLES[s]}</h2>
              <p className="soft">{WHO[s]}</p>
              <p className="version">
                <b>{bare(env.title)}</b>
                <span className="soft">
                  <code>{env.commit}</code> since {when(env.at)}
                </span>
              </p>
              {s === 'dev' &&
                (r.building ? (
                  <p className={r.building.state === 'failed' ? 'bad' : 'soft'}>
                    {r.building.state === 'failed'
                      ? `“${r.building.title}” could not be built, so dev still has this version.`
                      : `“${r.building.title}” is ${r.building.state === 'building' ? 'being built' : 'arriving'}.`}
                  </p>
                ) : (
                  <p className="soft">Has everything that was merged.</p>
                ))}
              {s !== 'dev' && move && <Move m={move} act={act} busy={busy} />}
              {s !== 'dev' &&
                !move &&
                (behind ? (
                  <div className="move">
                    <p>
                      <b>
                        {next.length
                          ? `${count(next.length, 'change')} waiting`
                          : `${TITLES[before]} has a different version`}
                      </b>
                    </p>
                    {next.length > 0 ? (
                      <ul>
                        {next.map((w) => (
                          <li key={w.commit}>{w.title}</li>
                        ))}
                      </ul>
                    ) : (
                      <p className="soft">“{bare(r.envs[before].title)}”</p>
                    )}
                    {asking === s ? (
                      <>
                        <p>Customers get this once every check passes.</p>
                        <div className="row">
                          <button className="primary" disabled={busy} onClick={() => send(s)}>
                            Release to production
                          </button>
                          <button onClick={() => setAsking(null)}>Cancel</button>
                        </div>
                      </>
                    ) : (
                      <div className="row">
                        <button
                          className="primary"
                          disabled={busy}
                          onClick={() => (s === 'production' ? setAsking(s) : send(s))}
                        >
                          {s === 'staging' ? 'Send to staging' : 'Release to production'}
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="soft">Same version as {before}.</p>
                ))}
              {s !== 'dev' &&
                !move &&
                last &&
                (asking === `back-${s}` ? (
                  <div className="row">
                    <span>
                      {TITLES[s]} goes back to “{bare(last.title)}”.
                    </span>
                    <button className="danger" disabled={busy} onClick={() => send(s, last.digest)}>
                      Go back
                    </button>
                    <button onClick={() => setAsking(null)}>Cancel</button>
                  </div>
                ) : (
                  <div className="row">
                    <button disabled={busy} onClick={() => setAsking(`back-${s}`)}>
                      Go back to the version before
                    </button>
                  </div>
                ))}
            </li>
          );
        })}
      </ol>
      <section>
        <h2>What has to pass</h2>
        <table className="answers rules">
          <tbody>
            <tr>
              <th scope="row">The order</th>
              <td>
                Only a version that has been in the environment before can move on, and it is the same package, not a
                new build.
              </td>
            </tr>
            <tr>
              <th scope="row">The comparison</th>
              <td>
                The new version and the current one get the same requests, going back is tried out, and every setting
                has to be there.
              </td>
            </tr>
            <tr>
              <th scope="row">The rehearsal</th>
              <td>The release is practised in a temporary copy of the setup before the real one changes.</td>
            </tr>
          </tbody>
        </table>
        <p className="soft">
          Releases are recorded in{' '}
          <a href={`https://github.com/${r.deploy}`} target="_blank" rel="noreferrer">
            {r.deploy}
          </a>
          , which says which version each environment should run. The servers follow it.
        </p>
      </section>
      <section>
        <h2>Settings</h2>
        <table className="compare">
          <tbody>
            {(['staging', 'production'] as const).map((s) => (
              <tr key={s}>
                <th scope="row">{TITLES[s]}</th>
                <td>
                  <code>{r.envs[s].settings.join(', ') || 'None'}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {r.events.length > 0 && (
        <section>
          <h2>Activity</h2>
          <table className="log">
            <tbody>
              {r.events.map((e) => (
                <tr key={e.at}>
                  <td>{when(e.at)}</td>
                  <td className={e.tone === 'bad' ? 'bad' : ''}>{e.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </main>
  );
}

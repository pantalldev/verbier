import type { Act, State } from './live.ts';
import { percent, short, time } from './status.ts';

export function Environments({ state, act, busy }: { state: State; act: Act; busy: boolean }) {
  const { prod, staging } = state.envs;
  const now = Math.floor(state.now / 1000);
  const bars = Array.from(
    { length: 60 },
    (_, i) => prod.seconds.find((s) => s.at === now - 60 + i) ?? { at: now - 60 + i, live: 0, next: 0, errors: 0 },
  );
  const top = Math.max(10, ...bars.map((b) => b.live + b.next));
  const h = (n: number) => (n / top) * 60;
  const total = bars.reduce((n, b) => n + b.live + b.next, 0),
    errors = bars.reduce((n, b) => n + b.errors, 0);
  const previous = prod.history[0]; // newest first
  const open = (port: number) => (
    <a href={`http://localhost:${port}/`} target="_blank" rel="noreferrer">
      localhost:{port}
    </a>
  );
  const { live, next } = prod.tally;

  return (
    <main>
      <h1>Environments</h1>
      <div className="scroll">
        <table className="compare">
          <thead>
            <tr>
              <th></th>
              <th>Production</th>
              <th>Staging</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Version</th>
              <td>{prod.live.title}</td>
              <td>{staging.live.title}</td>
            </tr>
            <tr>
              <th scope="row">Package</th>
              <td>
                <code>{short(prod.live.digest)}</code>
              </td>
              <td>
                <code>{short(staging.live.digest)}</code>
                {staging.live.digest === prod.live.digest && <span className="soft"> same as production</span>}
              </td>
            </tr>
            <tr>
              <th scope="row">Previous version</th>
              <td>
                {previous ? (
                  <>
                    {previous.title} <code>{short(previous.digest)}</code>
                  </>
                ) : (
                  'None'
                )}
              </td>
              <td></td>
            </tr>
            <tr>
              <th scope="row">Settings</th>
              <td>
                <code>{prod.settings.join(', ') || 'None'}</code>
              </td>
              <td>
                <code>{staging.settings.join(', ') || 'None'}</code>
              </td>
            </tr>
            <tr>
              <th scope="row">Process</th>
              <td className={prod.running ? '' : 'bad'}>{prod.running ? 'Running' : 'Stopped'}</td>
              <td className={staging.running ? '' : 'bad'}>{staging.running ? 'Running' : 'Stopped'}</td>
            </tr>
            {!state.demo && (
              <tr>
                <th scope="row">Address</th>
                <td>{open(prod.port)}</td>
                <td>{open(staging.port)}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="row">
        <button disabled={busy || (!prod.rollout && !prod.history.length)} onClick={() => act('undo')}>
          {prod.rollout ? 'Roll back rollout' : previous ? `Roll back to “${previous.title}”` : 'Roll back'}
        </button>
      </div>

      {prod.rollout && (
        <section>
          <h2>
            Rollout in progress <span className="soft">{prod.rollout.percent}% of traffic</span>
          </h2>
          <table className="compare">
            <thead>
              <tr>
                <th></th>
                <th>Current</th>
                <th>New</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Version</th>
                <td>{prod.live.title}</td>
                <td>{prod.rollout.title}</td>
              </tr>
              <tr>
                <th scope="row">Requests</th>
                <td>{live.requests}</td>
                <td>{next.requests}</td>
              </tr>
              <tr>
                <th scope="row">Errors</th>
                <td>
                  {live.errors} ({percent(live.errors, live.requests)})
                </td>
                <td className={next.errors ? 'bad' : ''}>
                  {next.errors} ({percent(next.errors, next.requests)})
                </td>
              </tr>
            </tbody>
          </table>
        </section>
      )}

      <section>
        <h2>
          Production traffic <span className="soft">last 60 seconds</span>
        </h2>
        <p>
          {total} requests,{' '}
          <span className={errors ? 'bad' : ''}>
            {errors} errors ({percent(errors, total)})
          </span>
        </p>
        <svg
          className="chart"
          viewBox="0 0 240 60"
          preserveAspectRatio="none"
          role="img"
          aria-label={`${total} requests, ${errors} errors`}
        >
          {bars.map((b, i) => (
            <g key={b.at}>
              <rect className="current" x={i * 4} width="3" y={60 - h(b.live)} height={h(b.live)} />
              <rect className="new" x={i * 4} width="3" y={60 - h(b.live + b.next)} height={h(b.next)} />
              {b.errors > 0 && <rect className="failed" x={i * 4} width="3" y="0" height={Math.max(5, h(b.errors))} />}
            </g>
          ))}
        </svg>
        <p className="legend">
          <i className="current" />
          Current
          <i className="new" />
          New
          <i className="failed" />
          Errors
        </p>
        {!state.demo && (
          <label className="switch">
            <input type="checkbox" checked={state.traffic} onChange={(e) => act('traffic', { on: e.target.checked })} />
            Simulated visitors
          </label>
        )}
        <p className="soft">
          Rollouts go 5%, 50%, 100%, with at least 30 requests on the new version at each step. A rollout is reverted
          when the new version has 2 or more errors and its error rate is over 2 points above the current version.
        </p>
      </section>

      <section>
        <h2>
          Crash checks <span className="soft">{state.lessons.length}</span>
        </h2>
        <p className="soft">Requests that failed during a rollout, replayed against every later change.</p>
        {state.lessons.length > 0 && (
          <table className="log">
            <tbody>
              {state.lessons.map((l) => (
                <tr key={`${l.at}${l.path}`}>
                  <td>{time(l.at)}</td>
                  <td>
                    <code>
                      {l.method} {l.path}
                    </code>
                  </td>
                  <td>{l.title}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section>
        <h2>Activity</h2>
        <table className="log">
          <tbody>
            {state.events.slice(0, 40).map((e, i) => (
              <tr key={i}>
                <td>{time(e.at)}</td>
                <td className={e.tone === 'bad' ? 'bad' : ''}>{e.text}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}

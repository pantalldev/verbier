import { useState } from 'react';
import { weighty } from '../../server/gates.ts';
import type { Area, Finding } from '../../server/review.ts';
import type { Act, Item } from './live.ts';

const AREAS: Record<Area, string> = {
  security: 'Security',
  privacy: 'Privacy',
  data: 'Saved data',
  reliability: 'Reliability',
  speed: 'Speed',
  completeness: 'Completeness',
};
const PROOF: Record<Finding['proof'], string> = {
  shown: 'Confirmed. Verbier tried it and it happened.',
  read: 'Not confirmed. Claude found it by reading the code.',
  already: 'Already true of today’s version, so this change didn’t cause it.',
};

function One({ f, change: c, act, busy }: { f: Finding; change: Item; act: Act; busy: boolean }) {
  const [asking, setAsking] = useState(false),
    [why, setWhy] = useState('');
  const decision = c.decisions[f.key],
    risky = weighty(f),
    answer = decision?.verdict;
  const decide = (verdict: 'expected' | 'wrong' | null) =>
    act(`change/${encodeURIComponent(c.id)}/decide`, { key: f.key, verdict, why }).then((ok) => {
      if (ok) setAsking(false);
    });
  return (
    <article className={`diff ${risky && answer !== 'expected' ? 'serious' : ''}`}>
      <header>
        <div>
          <h3>{f.title}</h3>
          <p className="soft">
            {risky && <b className="bad">Serious</b>}
            <span>{AREAS[f.area]}</span>
            <span>{PROOF[f.proof]}</span>
          </p>
        </div>
        {risky && c.status === 'ready' && !asking && (
          <div className="choose" role="group" aria-label={`What to do about it: ${f.title}`}>
            <button
              aria-pressed={answer === 'wrong'}
              disabled={busy}
              onClick={() => decide(answer === 'wrong' ? null : 'wrong')}
            >
              Needs fixing
            </button>
            <button
              aria-pressed={answer === 'expected'}
              disabled={busy}
              onClick={() => (answer === 'expected' ? decide(null) : setAsking(true))}
            >
              Release anyway
            </button>
          </div>
        )}
      </header>
      {asking && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void decide('expected');
          }}
        >
          <label htmlFor={f.key}>Say why it’s fine to release with this. Your reason is kept with the release.</label>
          <div className="row">
            <input id={f.key} autoFocus value={why} onChange={(e) => setWhy(e.target.value)} />
            <button className="primary" disabled={busy || why.trim().length < 8}>
              Release anyway
            </button>
            <button type="button" onClick={() => setAsking(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {decision?.why && <p>Reason given: {decision.why}</p>}
      <p>{f.harm}</p>
      <details>
        <summary>Technical details</summary>
        <pre>
          {f.file}:{f.line}
          {'\n'}
          {f.code}
          {'\n\n'}Suggested fix: {f.fix}
          {f.trap &&
            `\n\nWhat Verbier ${f.proof === 'read' ? 'tried, without seeing the problem' : 'sent'}:\n${f.trap.requests.map((r) => `${r.method} ${r.path}${r.body === undefined ? '' : ` ${typeof r.body === 'string' ? r.body : JSON.stringify(r.body)}`}`).join('\n')}`}
          {f.got && `\n\nWhat came back (${f.got.status}):\n${f.got.text}`}
        </pre>
      </details>
    </article>
  );
}

export function CodeReview({ change: c, act, busy, demo }: { change: Item; act: Act; busy: boolean; demo: boolean }) {
  const r = c.review,
    [asking, setAsking] = useState(false),
    [why, setWhy] = useState('');
  const me = `change/${encodeURIComponent(c.id)}`;
  if (!r || (r.state === 'running' && !r.findings.length))
    return (
      <section>
        <h2>Code review</h2>
        <p className="soft">
          Claude is reading the change for problems the other checks can’t see, such as security holes. This usually
          takes a few minutes.
        </p>
      </section>
    );
  if (r.state === 'failed')
    return (
      <section>
        <h2>Code review</h2>
        <p className="bad">It didn’t finish: {r.error}</p>
        {c.decisions['review:skip'] ? (
          <p>You chose to release without it: {c.decisions['review:skip'].why}</p>
        ) : asking ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void act(`${me}/decide`, { key: 'review:skip', verdict: 'expected', why });
            }}
          >
            <label htmlFor="skip">Say why it’s fine to release without a code review.</label>
            <div className="row">
              <input id="skip" autoFocus value={why} onChange={(e) => setWhy(e.target.value)} />
              <button className="primary" disabled={busy || why.trim().length < 8}>
                Go without it
              </button>
              <button type="button" onClick={() => setAsking(false)}>
                Cancel
              </button>
            </div>
          </form>
        ) : (
          c.status === 'ready' && (
            <div className="row">
              <button disabled={busy} onClick={() => act(`${me}/review`)}>
                Review it again
              </button>
              <button disabled={busy} onClick={() => setAsking(true)}>
                Go without it
              </button>
            </div>
          )
        )}
      </section>
    );
  if (r.skipped)
    return (
      <section>
        <h2>Code review</h2>
        <p className="soft">Not needed. Only wording changed.</p>
      </section>
    );
  const risky = r.findings.filter(weighty),
    open = risky.filter((f) => !c.decisions[f.key]).length,
    minor = r.findings.filter((f) => !weighty(f));
  return (
    <section>
      <h2>
        Code review{' '}
        <span className="soft">
          {r.state === 'running'
            ? 'trying the findings again on today’s version'
            : !r.findings.length
              ? 'nothing found'
              : !risky.length
                ? 'nothing serious'
                : open
                  ? 'decide on each serious one'
                  : 'all decided'}
        </span>
      </h2>
      {risky.map((f) => (
        <One key={f.key} f={f} change={c} act={act} busy={busy} />
      ))}
      {minor.length > 0 && (
        <details className="minor" open={!risky.length}>
          <summary>
            {minor.length} smaller {minor.length === 1 ? 'thing' : 'things'}, for information
          </summary>
          {minor.map((f) => (
            <One key={f.key} f={f} change={c} act={act} busy={busy} />
          ))}
        </details>
      )}
      <details className="minor" open={!r.findings.length}>
        <summary>What was checked</summary>
        <table className="answers">
          <tbody>
            {(Object.keys(AREAS) as Area[]).map((a) => {
              const n = r.findings.filter((f) => f.area === a && f.proof !== 'already'),
                bad = n.some(weighty);
              return (
                <tr key={a}>
                  <th scope="row">{AREAS[a]}</th>
                  <td className={bad ? 'bad' : n.length ? 'warn' : 'good'}>
                    <b>{n.length ? `${n.length} found` : 'Nothing found'}</b>
                  </td>
                  <td>{r.looked[a]}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </details>
      <p className="soft">
        Claude read the change and the code around it. It can miss things.{demo ? '' : ' '}
        {!demo && c.status === 'ready' && r.state === 'done' && (
          <button className="link" disabled={busy} onClick={() => act(`${me}/review`)}>
            Review it again
          </button>
        )}
      </p>
    </section>
  );
}

import { useEffect, useState, type ReactNode } from 'react';
import { Difference } from './Difference.tsx';
import { CodeReview } from './Review.tsx';
import { backend, type Act, type Item, type State } from './live.ts';
import { weighty } from '../../server/gates.ts';
import { answers } from './plain.ts';
import { percent, short, standing, time, undecided } from './status.ts';

type Props = { change: Item; state: State; act: Act; busy: boolean };
type Tone = 'good' | 'warn' | 'bad' | '';

function Code({ url }: { url: string }) {
  const [code, setCode] = useState<string | null>(null);
  useEffect(() => {
    void backend.get(url).then((r) => setCode(r.code));
  }, [url]);
  return (
    <pre className="code">
      {code === null
        ? 'Loading…'
        : code.split('\n').map((l, i) => (
            <span
              key={i}
              className={/^\+(?!\+\+)/.test(l) ? 'add' : /^-(?!--)/.test(l) ? 'cut' : /^(diff|@@)/.test(l) ? 'at' : ''}
            >
              {l || ' '}
            </span>
          ))}
    </pre>
  );
}

/** Fixing happens where the change was written, so this hands over everything needed to do it there. */
function Copy({ url, main }: { url: string; main: boolean }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className={main ? 'primary' : ''}
      onClick={() =>
        void backend
          .get(url)
          .then((r) => navigator.clipboard.writeText(r.brief))
          .then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 4000);
          })
      }
    >
      {done ? 'Copied. Paste it into Claude Code' : 'Copy what to fix'}
    </button>
  );
}

function Setting({ env, name, act, busy }: { env: string; name: string; act: Act; busy: boolean }) {
  const [value, setValue] = useState('');
  const id = `${env}-${name}`;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void act('setting', { env, key: name, value });
      }}
    >
      <label htmlFor={id}>
        <code>{name}</code> for {env === 'prod' ? 'production' : env}
      </label>
      <div className="row">
        <input id={id} type="password" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} />
        <button disabled={busy || !value}>Save</button>
      </div>
    </form>
  );
}

/** The same findings as the summary, in the terms an engineer would look for. */
function Checks({ change: c }: { change: Item }) {
  const r = c.report;
  const step = (i: number): [string, Tone] => {
    const s = c.steps[i]?.state;
    return s === 'passed'
      ? ['Passed', 'good']
      : s === 'failed'
        ? ['Failed', 'bad']
        : s === 'running'
          ? ['Running', '']
          : ['Pending', ''];
  };
  const missing = c.blockers.filter((b) => b.kind === 'setting'),
    risks = c.review?.findings.filter(weighty).length ?? 0;
  const rows: [string, [string, Tone], ReactNode][] = [
    [
      'Build',
      step(0),
      r ? (
        <>
          Package <code>{short(r.digest)}</code>, commit <code>{short(c.head)}</code> merged onto production{' '}
          <code>{short(r.baseSha)}</code>
        </>
      ) : (
        c.steps[0]?.note
      ),
    ],
    [
      'Unit tests',
      c.steps[1]?.note === 'None' ? ['None', ''] : step(1),
      c.steps[1]?.note === 'None' ? (
        'This project has no tests that can run here'
      ) : c.detail ? (
        <details open>
          <summary>Output</summary>
          <pre>{c.detail}</pre>
        </details>
      ) : r?.testsEdited.length ? (
        <span className="warn">
          Edits existing tests in <code>{r.testsEdited.join(', ')}</code>. A pass is weaker evidence.
        </span>
      ) : r ? (
        'No existing tests edited'
      ) : (
        ''
      ),
    ],
    [
      'Behavior comparison',
      !r
        ? step(2)
        : r.replayed === r.same
          ? ['Identical', 'good']
          : [`${r.replayed - r.same} differ`, undecided(c) ? 'warn' : ''],
      r
        ? `${r.replayed} requests replayed against production and this change: ${r.same} identical, ${r.replayed - r.same} different${r.aimed ? `. ${r.aimed} written for this change by Claude` : ''}${r.unsteady ? `, ${r.unsteady} left out because production answers them differently each time` : ''}${r.lessons ? `. Includes ${r.lessons} crash checks` : ''}`
        : '',
    ],
    [
      'Code review',
      c.review?.state === 'done'
        ? risks
          ? [`${risks} serious`, 'bad']
          : ['Nothing serious', 'good']
        : c.review?.state === 'failed'
          ? ['Failed', 'bad']
          : ['Pending', ''],
      c.review?.state === 'done' && !c.review.skipped
        ? `${c.review.findings.length} findings: ${c.review.findings.filter((f) => f.proof === 'shown').length} confirmed by running them, ${c.review.findings.filter((f) => f.proof === 'read').length} from reading only, ${c.review.findings.filter((f) => f.proof === 'already').length} already in production`
        : (c.review?.error ?? ''),
    ],
    [
      'Rollback',
      step(3),
      r ? (r.undo.safe ? 'Production’s current version works on data written by this change' : r.undo.note) : '',
    ],
  ];
  if (r) {
    rows.push([
      'Coverage of changed lines',
      !r.measured ? ['Not measured', 'warn'] : r.untested.length ? ['Partial', 'warn'] : ['Full', 'good'],
      !r.measured ? (
        'The app exited without reporting coverage'
      ) : r.untested.length ? (
        <details open>
          <summary>
            {r.untested.length} of {r.changedLines} lines not run by any replayed request
          </summary>
          <pre>{r.untested.map((u) => `${u.file}:${u.line}  ${u.code}`).join('\n')}</pre>
        </details>
      ) : (
        `All ${r.changedLines} lines run by replayed requests`
      ),
    ]);
    rows.push([
      'Settings',
      missing.length ? ['Missing', 'bad'] : ['Complete', 'good'],
      missing.length ? (
        missing.map((b) => b.text).join(' ')
      ) : r.settings.length ? (
        <code>{r.settings.join(', ')}</code>
      ) : (
        'No new settings required'
      ),
    ]);
    rows.push([
      'Sensitive files',
      r.careful.length ? ['Touched', 'warn'] : ['None', ''],
      r.careful.length ? <code>{r.careful.join(', ')}</code> : '',
    ]);
  }
  return (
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
          {rows.map(([name, [result, tone], evidence]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              <td className={tone}>{result}</td>
              <td>{evidence}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Trial({ change: c, state, act, busy }: Props) {
  const trial = state.trials[c.id];
  if (!trial) return null;
  return (
    <section className="trial">
      <div className="row">
        <h2>Try it</h2>
        {state.demo ? (
          <p className="soft">
            Do the same thing in both. The prices are the ones each version really gave, for quantities from 1 to 5.
          </p>
        ) : (
          <p className="soft">
            Two private copies on fresh data. Do the same thing in both. Orders here aren’t real, and both close at{' '}
            {new Date(trial.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.
          </p>
        )}
        <button disabled={busy} onClick={() => act(`change/${encodeURIComponent(c.id)}/try`, { on: false })}>
          Close
        </button>
      </div>
      <div className="sides">
        {(['before', 'after'] as const).map((side) => {
          const url = `http://127.0.0.1:${trial[side]}/`,
            name = side === 'before' ? 'Today' : 'With this change';
          const page = backend.trial?.(c.id, side);
          if (page !== undefined)
            return (
              <figure key={side}>
                <figcaption>
                  <b>{name}</b>
                </figcaption>
                <iframe title={name} srcDoc={page} sandbox="allow-scripts allow-forms" />
              </figure>
            );
          return (
            <figure key={side}>
              <figcaption>
                <b>{name}</b>{' '}
                <a href={url} target="_blank" rel="noreferrer">
                  Open in a tab<span className="sr">: {name}</span>
                </a>
              </figcaption>
              <iframe title={name} src={url} sandbox="allow-scripts allow-forms allow-same-origin allow-popups" />
            </figure>
          );
        })}
      </div>
    </section>
  );
}

function Ask({ change: c, state, act, busy }: Props) {
  const [question, setQuestion] = useState('');
  const all = (state.answers[c.id] ?? []).filter((a) => a.head === c.head),
    waiting = all.some((a) => !a.answer);
  const send = (q: string) =>
    void act(`change/${encodeURIComponent(c.id)}/ask`, { question: q }).then((ok) => ok && setQuestion(''));
  return (
    <section>
      <h2>Ask about this change</h2>
      {all.length > 0 && (
        <dl className="asked" aria-live="polite">
          {all.map((a) => (
            <div key={a.at}>
              <dt>{a.question}</dt>
              <dd className={a.failed ? 'bad' : a.answer ? '' : 'soft'}>
                {a.failed && 'Claude couldn’t answer: '}
                {a.answer ?? 'Claude is reading the code and the findings…'}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {(!all.length || state.demo) && (
        <div className="row">
          {[
            'What would a customer notice?',
            'What is the worst that could happen?',
            'What should I try before releasing it?',
          ]
            .filter((q) => !all.some((a) => a.question === q))
            .map((q) => (
              <button key={q} disabled={busy || waiting} onClick={() => send(q)}>
                {q}
              </button>
            ))}
        </div>
      )}
      {!state.demo && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send(question);
          }}
        >
          <label htmlFor="question" className="sr">
            Your question
          </label>
          <div className="row">
            <input
              id="question"
              value={question}
              placeholder="Type a question"
              onChange={(e) => setQuestion(e.target.value)}
            />
            <button disabled={busy || waiting || question.trim().length < 3}>Ask Claude</button>
          </div>
        </form>
      )}
      <p className="soft">
        Claude reads the code and the findings on this page. It can be wrong, and it can’t approve anything.
      </p>
    </section>
  );
}

function Rollout({ change: c, state }: { change: Item; state: State }) {
  const {
    rollout,
    tally: { live, next },
  } = state.envs.prod;
  if (c.status !== 'rolling' || !rollout) return null;
  return (
    <div className="rollout">
      <div className="track" role="img" aria-label={`${rollout.percent}% of customers have this change`}>
        <span style={{ width: `${rollout.percent}%` }} />
        {[5, 50].map((p) => (
          <i key={p} style={{ left: `${p}%` }} />
        ))}
      </div>
      <p>
        <span>
          <b>{next.requests}</b> requests on this change, <b className={next.errors ? 'bad' : ''}>{next.errors}</b>{' '}
          failed ({percent(next.errors, next.requests)})
        </span>{' '}
        <span className="soft">
          {live.requests} on today’s version, {live.errors} failed ({percent(live.errors, live.requests)})
        </span>
      </p>
    </div>
  );
}

export function ChangePage({ change: c, state, act, busy }: Props) {
  const [tab, setTab] = useState<'summary' | 'evidence' | 'code' | 'history'>('summary');
  const [writing, setWriting] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [note, setNote] = useState('');
  const r = c.report;
  const me = `change/${encodeURIComponent(c.id)}`;
  const s = standing(c, state);
  const { prod, staging } = state.envs;

  const inStaging = !!r && staging.live.sha === r.sha;
  const released = c.status === 'live',
    rolling = c.status === 'rolling';
  const canFix = ['ready', 'failed', 'undone', 'sent_back'].includes(c.status);
  const passed = c.steps.filter((x) => x.state === 'passed').length;
  const open = undecided(c),
    total = r?.differences.length ?? 0,
    rejected = Object.values(c.decisions).filter((d) => d.verdict === 'wrong').length;
  const missing = c.blockers.filter((b) => b.kind === 'setting');
  const canStage =
    !state.releases && c.status === 'ready' && !!r && !inStaging && !c.blockers.some((b) => b.gate === 'staging');
  const previous = released && prod.live.changeId === c.id && !prod.rollout ? prod.history[0] : undefined;
  const risky = (c.review?.findings ?? []).filter(weighty),
    waiting = open + risky.filter((f) => !c.decisions[f.key]).length,
    items = total + risky.length;

  const merged = c.pull?.merged,
    at = merged && state.releases && state.releases !== 'reading' ? state.releases.reached[merged] : undefined,
    far = at ? ['dev', 'staging', 'production'].indexOf(at) : -1;
  const stages: [string, string, Tone][] = [
    [
      'Checked',
      c.steps.some((x) => x.state === 'failed')
        ? 'Something failed'
        : passed === 4
          ? 'All checks finished'
          : (c.steps.find((x) => x.state === 'running')?.name ?? 'Not yet'),
      c.steps.some((x) => x.state === 'failed') ? 'bad' : passed === 4 ? 'good' : '',
    ],
    [
      'Reviewed',
      !r
        ? 'Not yet'
        : rejected
          ? `${rejected} marked wrong`
          : c.review?.state === 'failed' && !c.decisions['review:skip']
            ? 'Code review didn’t finish'
            : c.review?.state === 'running' || !c.review
              ? 'Claude is reading the code'
              : r.simpleOnly
                ? 'Not needed, only wording changed'
                : !items
                  ? 'Nothing to decide'
                  : waiting
                    ? `${items - waiting} of ${items} decided`
                    : 'You approved it',
      rejected ? 'bad' : r && !waiting && (c.review?.state === 'done' || c.decisions['review:skip']) ? 'good' : '',
    ],
    ...(state.releases
      ? ([
          ['Merged', merged ? (far >= 0 ? 'On dev' : 'Being built for dev') : 'Not yet', merged ? 'good' : ''],
          ['On staging', far >= 1 ? 'Your team can try it' : 'Not yet', far >= 1 ? 'good' : ''],
          ['Released', far >= 2 ? 'Every customer gets it' : 'Not yet', far >= 2 ? 'good' : ''],
        ] as [string, string, Tone][])
      : ([
          [
            'On staging',
            inStaging ? 'Your team can see it' : released || rolling ? 'Done' : 'Not yet',
            inStaging || released || rolling ? 'good' : '',
          ],
          [
            'Released',
            released
              ? 'Every customer has it'
              : rolling
                ? `${prod.rollout?.percent ?? 0}% of customers`
                : c.status === 'undone'
                  ? 'Taken back'
                  : 'Not yet',
            released ? 'good' : c.status === 'undone' ? 'bad' : '',
          ],
        ] as [string, string, Tone][])),
  ];

  return (
    <main>
      <p className="crumb">
        <a href="#">Changes</a>
      </p>
      <h1>{c.title}</h1>
      {c.says && c.says !== c.title && <p className="says">{c.says}</p>}
      {c.wrote && !['fixing', 'live'].includes(c.status) && (
        <p className="says">
          <b>What Claude says it did:</b> {c.wrote}
        </p>
      )}

      <ol className={`stages ${stages.length > 4 ? 'five' : ''}`}>
        {stages.map(([name, value, tone]) => (
          <li key={name} className={tone}>
            <b>{name}</b>
            <span>{value}</span>
          </li>
        ))}
      </ol>

      <section className={`action ${s.bad ? 'stop' : ''}`} aria-live="polite">
        <div>
          <h2 className={s.bad ? 'bad' : ''}>{s.label}</h2>
          <p>{s.reason}</p>
        </div>
        <Rollout change={c} state={state} />
        {s.next === 'setting' && state.releases && (
          <p>
            Whoever looks after{' '}
            <b>{state.releases === 'reading' ? 'the deployment repository' : state.releases.deploy}</b> has to add{' '}
            {missing
              .flatMap((b) => b.settings!)
              .filter((k, i, a) => a.indexOf(k) === i)
              .join(' and ')}{' '}
            there first.
          </p>
        )}
        {s.next === 'setting' &&
          !state.releases &&
          missing.flatMap((b) =>
            b.settings!.map((k) => <Setting key={b.gate + k} env={b.gate} name={k} act={act} busy={busy} />),
          )}
        {writing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setWriting(false);
              void act(`${me}/fix`, { note }).then((ok) => ok && setNote(''));
            }}
          >
            {!state.demo && (
              <>
                <label htmlFor="note">Anything Claude should know? It already gets everything on this page.</label>
                <textarea id="note" rows={3} autoFocus value={note} onChange={(e) => setNote(e.target.value)} />
              </>
            )}
            <div className="row">
              <button className="primary" disabled={busy}>
                Ask Claude to fix it
              </button>
              <button type="button" onClick={() => setWriting(false)}>
                Cancel
              </button>
              {!state.demo && ['ready', 'failed', 'undone'].includes(c.status) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setWriting(false);
                    void act(`${me}/back`, { note });
                  }}
                >
                  Send back to the author instead
                </button>
              )}
            </div>
          </form>
        ) : undoing && previous ? (
          <div className="row">
            <span>Every customer goes back to “{previous.title}”.</span>
            <button
              className="danger"
              disabled={busy}
              onClick={() => {
                setUndoing(false);
                void act('undo');
              }}
            >
              Undo this release
            </button>
            <button onClick={() => setUndoing(false)}>Cancel</button>
          </div>
        ) : (
          <div className="row">
            {s.next === 'fix' && !c.pull && (
              <button className="primary" disabled={busy} onClick={() => setWriting(true)}>
                Ask Claude to fix it
              </button>
            )}
            {!state.demo &&
              (s.next === 'fix' || (c.pull && (total > 0 || c.review?.findings.length))) &&
              canFix &&
              !c.pull?.closed && <Copy url={`${state.project}/${me}/brief`} main={s.next === 'fix' && !!c.pull} />}
            {s.next === 'merge' && (
              <button className="primary" disabled={busy} onClick={() => act(`${me}/merge`)}>
                Merge it
              </button>
            )}
            {s.next === 'line' && (
              <a className="button primary" href="#/environments">
                Open releases
              </a>
            )}
            {s.next === 'release' && (
              <button className="primary" disabled={busy} onClick={() => act(`${me}/ship`)}>
                Release to customers
              </button>
            )}
            {canStage && (
              <button
                className={s.next === 'staging' ? 'primary' : ''}
                disabled={busy}
                onClick={() => act(`${me}/staging`)}
              >
                Put on staging
              </button>
            )}
            {r && !released && !rolling && !c.pull?.closed && !state.trials[c.id] && (
              <button disabled={busy} onClick={() => act(`${me}/try`)}>
                Try it
              </button>
            )}
            {c.status === 'ready' && r && !c.pull?.closed && (!r.aimed || c.aiming) && (
              <button disabled={busy || c.aiming} onClick={() => act(`${me}/harder`)}>
                {c.aiming ? 'Claude is writing tests…' : 'Test it harder'}
              </button>
            )}
            {!state.demo && inStaging && !released && (
              <a href={`http://localhost:${staging.port}/`} target="_blank" rel="noreferrer">
                Open staging
              </a>
            )}
            {!state.demo && released && (
              <a href={`http://localhost:${prod.port}/`} target="_blank" rel="noreferrer">
                Open the live site
              </a>
            )}
            {rolling && (
              <button className="danger" disabled={busy} onClick={() => act('undo')}>
                Stop and take it back
              </button>
            )}
            {previous && (
              <button disabled={busy} onClick={() => setUndoing(true)}>
                Undo this release
              </button>
            )}
            {c.pull && (
              <a href={c.pull.url} target="_blank" rel="noreferrer">
                Open pull request #{c.pull.number}
              </a>
            )}
          </div>
        )}
        {c.status === 'sent_back' && !c.problem && c.note && (
          <details>
            <summary>What the author was told</summary>
            <pre>{c.note}</pre>
          </details>
        )}
      </section>

      <Trial change={c} state={state} act={act} busy={busy} />

      <div className="tabs" role="tablist">
        {(
          [
            ['summary', 'Summary'],
            ['evidence', 'Technical evidence'],
            ['code', r ? `Code (${r.files.length} ${r.files.length === 1 ? 'file' : 'files'})` : 'Code'],
            ['history', 'History'],
          ] as const
        ).map(([id, name]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            disabled={id === 'code' && !r}
            onClick={() => setTab(id)}
          >
            {name}
          </button>
        ))}
      </div>

      {tab === 'summary' && !r && (
        <p className="soft pending">
          {['checking', 'queued', 'fixing'].includes(c.status)
            ? 'The findings appear here when the checks finish.'
            : 'There are no findings yet. See Technical evidence for what ran.'}
        </p>
      )}
      {tab === 'summary' && r && (
        <>
          <CodeReview change={c} act={act} busy={busy} demo={!!state.demo} />
          {total > 0 && (
            <section>
              <h2>
                What’s different{' '}
                <span className="soft">
                  {r.simpleOnly
                    ? 'only wording files changed, so you don’t have to decide'
                    : open
                      ? 'decide on each one'
                      : 'all decided'}
                </span>
              </h2>
              {r.differences.map((d) => (
                <Difference key={d.key} d={d} change={c} project={state.project} act={act} busy={busy} />
              ))}
            </section>
          )}
          <section>
            <h2>Before you release</h2>
            <table className="answers">
              <tbody>
                {answers(c).map((a) => (
                  <tr key={a.ask}>
                    <th scope="row">{a.ask}</th>
                    <td className={a.tone}>
                      <b>{a.answer}</b>
                    </td>
                    <td>{a.why}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          {!released && <Ask change={c} state={state} act={act} busy={busy} />}
        </>
      )}
      {tab === 'evidence' && (
        <section>
          <p className="meta">
            Branch <code>{c.id}</code>, commit <code>{short(c.head)}</code>, by {c.author}
            {c.attempts > 0 && `, ${c.attempts} ${c.attempts === 1 ? 'fix' : 'fixes'} requested from Claude`}. Updated{' '}
            {time(c.updated)}.
          </p>
          <Checks change={c} />
        </section>
      )}
      {tab === 'code' && r && <Code key={r.sha} url={`${state.project}/${me}/code`} />}
      {tab === 'history' && (
        <table className="log">
          <tbody>
            {state.events
              .filter((e) => e.change === c.id)
              .map((e, i) => (
                <tr key={i}>
                  <td>{time(e.at)}</td>
                  <td className={e.tone === 'bad' ? 'bad' : ''}>{e.text}</td>
                </tr>
              ))}
          </tbody>
        </table>
      )}
    </main>
  );
}

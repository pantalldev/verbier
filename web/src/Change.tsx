import { useEffect, useState, type ReactNode } from 'react';
import { Action } from './Action.tsx';
import { Difference } from './Difference.tsx';
import { CodeReview } from './Review.tsx';
import { backend, type Act, type Item, type State } from './live.ts';
import { weighty } from '../../server/gates.ts';
import { answers } from './plain.ts';
import { short, time, undecided } from './status.ts';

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

/** How far a change has come, one stage after another. */
function stages(c: Item, state: State): [string, string, Tone][] {
  const r = c.report,
    { prod, staging } = state.envs;
  const step = (is: 'failed' | 'running') => c.steps.find((x) => x.state === is),
    passed = c.steps.length > 0 && c.steps.every((x) => x.state === 'passed');
  const checked: [string, string, Tone] = step('failed')
    ? ['Checked', 'Something failed', 'bad']
    : passed
      ? ['Checked', 'All checks finished', 'good']
      : ['Checked', step('running')?.name ?? 'Not yet', ''];
  return [checked, ['Reviewed', ...reviewed(c)], ...(state.releases ? onGitHub() : here())];

  function onGitHub(): [string, string, Tone][] {
    const merged = c.pull?.merged,
      at = merged && state.releases && state.releases !== 'reading' ? state.releases.reached[merged] : undefined,
      far = at ? ['dev', 'staging', 'production'].indexOf(at) : -1;
    return [
      ['Merged', merged ? (far >= 0 ? 'On dev' : 'Being built for dev') : 'Not yet', merged ? 'good' : ''],
      ['On staging', far >= 1 ? 'Your team can try it' : 'Not yet', far >= 1 ? 'good' : ''],
      ['Released', far >= 2 ? 'Every customer gets it' : 'Not yet', far >= 2 ? 'good' : ''],
    ];
  }
  function here(): [string, string, Tone][] {
    const past = c.status === 'live' || c.status === 'rolling';
    const inStaging = !!r && staging.live.sha === r.sha;
    const released: Partial<Record<Item['status'], [string, Tone]>> = {
      live: ['Every customer has it', 'good'],
      rolling: [`${prod.rollout?.percent ?? 0}% of customers`, ''],
      undone: ['Taken back', 'bad'],
    };
    return [
      ['On staging', inStaging ? 'Your team can see it' : past ? 'Done' : 'Not yet', inStaging || past ? 'good' : ''],
      ['Released', ...(released[c.status] ?? (['Not yet', ''] as [string, Tone]))],
    ];
  }
}

function reviewed(c: Item): [string, Tone] {
  const r = c.report;
  if (!r) return ['Not yet', ''];
  const rejected = Object.values(c.decisions).filter((d) => d.verdict === 'wrong').length;
  if (rejected) return [`${rejected} marked wrong`, 'bad'];
  const risky = (c.review?.findings ?? []).filter(weighty),
    items = r.differences.length + risky.length,
    waiting = undecided(c) + risky.filter((f) => !c.decisions[f.key]).length;
  const skipped = !!c.decisions['review:skip'],
    tone = !waiting && (c.review?.state === 'done' || skipped) ? 'good' : '';
  if (c.review?.state === 'failed' && !skipped) return ['Code review didn’t finish', tone];
  if (!c.review || c.review.state === 'running') return ['Claude is reading the code', tone];
  if (r.simpleOnly) return ['Not needed, only wording changed', tone];
  if (!items) return ['Nothing to decide', tone];
  return [waiting ? `${items - waiting} of ${items} decided` : 'You approved it', tone];
}

/** What was found, in plain words, with everything there is to decide. */
function Summary({ change: c, state, act, busy }: Props) {
  const r = c.report!,
    open = undecided(c);
  return (
    <>
      <CodeReview change={c} act={act} busy={busy} demo={!!state.demo} />
      {r.differences.length > 0 && (
        <section id="different">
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
      {c.status !== 'live' && <Ask change={c} state={state} act={act} busy={busy} />}
    </>
  );
}

export function ChangePage({ change: c, state, act, busy }: Props) {
  const [tab, setTab] = useState<'summary' | 'evidence' | 'code' | 'history'>('summary');
  const r = c.report,
    all = stages(c, state);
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

      <ol className={`stages ${all.length > 4 ? 'five' : ''}`}>
        {all.map(([name, value, tone]) => (
          <li key={name} className={tone}>
            <b>{name}</b>
            <span>{value}</span>
          </li>
        ))}
      </ol>

      <Action change={c} state={state} act={act} busy={busy} />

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
      {tab === 'summary' && r && <Summary change={c} state={state} act={act} busy={busy} />}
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
      {tab === 'code' && r && <Code key={r.sha} url={`${state.project}/change/${encodeURIComponent(c.id)}/code`} />}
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

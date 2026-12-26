import { useEffect, useState, type ReactNode } from 'react';
import { Difference } from './Difference.tsx';
import type { Act, Item, State } from './live.ts';
import { short, standing, time, undecided } from './status.ts';

type Props = { change: Item; state: State; act: Act; busy: boolean };
type Tone = 'good' | 'warn' | 'bad' | '';

function Code({ url }: { url: string }) {
  const [code, setCode] = useState<string | null>(null);
  useEffect(() => { void fetch(url).then((r) => r.json()).then((r) => setCode(r.code)); }, [url]);
  return <pre className="code">{code === null ? 'Loading…' : code.split('\n').map((l, i) => <span key={i} className={/^\+(?!\+\+)/.test(l) ? 'add' : /^-(?!--)/.test(l) ? 'cut' : /^(diff|@@)/.test(l) ? 'at' : ''}>{l || ' '}</span>)}</pre>;
}

function Setting({ env, name, act, busy }: { env: string; name: string; act: Act; busy: boolean }) {
  const [value, setValue] = useState('');
  const id = `${env}-${name}`;
  return (
    <form className="row" onSubmit={(e) => { e.preventDefault(); void act('setting', { env, key: name, value }); }}>
      <label htmlFor={id}><code>{name}</code> ({env === 'prod' ? 'production' : env})</label>
      <input id={id} type="password" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} />
      <button disabled={busy || !value}>Save</button>
    </form>
  );
}

/** Every check in one table: what ran, how it went, and the evidence. */
function Checks({ change: c, act, busy }: Omit<Props, 'state'>) {
  const r = c.report;
  const step = (i: number): [string, Tone] => {
    const s = c.steps[i]?.state;
    return s === 'passed' ? ['Passed', 'good'] : s === 'failed' ? ['Failed', 'bad'] : s === 'running' ? ['Running', ''] : ['Pending', ''];
  };
  const missing = c.blockers.filter((b) => b.kind === 'setting');
  const rows: [string, [string, Tone], ReactNode][] = [
    ['Build', step(0), r ? <>Package <code>{short(r.digest)}</code>, commit <code>{short(c.head)}</code> merged onto production <code>{short(r.baseSha)}</code></> : c.steps[0]?.note],
    ['Unit tests', step(1), c.detail ? <details><summary>Output</summary><pre>{c.detail}</pre></details>
      : r?.testsEdited.length ? <span className="warn">Edits existing tests in <code>{r.testsEdited.join(', ')}</code>. A pass is weaker evidence.</span> : r ? 'No existing tests edited' : ''],
    ['Behavior comparison', !r ? step(2) : r.replayed === r.same ? ['Identical', 'good'] : [`${r.replayed - r.same} differ`, undecided(c) ? 'warn' : ''], r ? `${r.replayed} requests replayed against production and this change: ${r.same} identical, ${r.replayed - r.same} different${r.lessons ? `. Includes ${r.lessons} crash checks` : ''}` : ''],
    ['Rollback', step(3), r ? (r.undo.safe ? 'Production’s current version works on data written by this change' : r.undo.note) : ''],
  ];
  if (r) {
    rows.push(['Coverage of changed lines', !r.measured ? ['Not measured', 'warn'] : r.untested.length ? ['Partial', 'warn'] : ['Full', 'good'],
      !r.measured ? 'The app exited without reporting coverage' : r.untested.length ? <details><summary>{r.untested.length} of {r.changedLines} lines not run by any replayed request</summary><pre>{r.untested.map((u) => `${u.file}:${u.line}  ${u.code}`).join('\n')}</pre></details> : `All ${r.changedLines} lines run by replayed requests`]);
    rows.push(['Settings', missing.length ? ['Missing', 'bad'] : ['Complete', 'good'], missing.length ? missing.flatMap((b) => b.settings!.map((k) => <Setting key={b.gate + k} env={b.gate} name={k} act={act} busy={busy} />)) : r.settings.length ? <code>{r.settings.join(', ')}</code> : 'No new settings required']);
    rows.push(['Sensitive files', r.careful.length ? ['Touched', 'warn'] : ['None', ''], r.careful.length ? <code>{r.careful.join(', ')}</code> : '']);
  }
  return (
    <div className="scroll">
      <table className="checks">
        <thead><tr><th>Check</th><th>Result</th><th>Evidence</th></tr></thead>
        <tbody>{rows.map(([name, [result, tone], evidence]) => <tr key={name}><th scope="row">{name}</th><td className={tone}>{result}</td><td>{evidence}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

export function ChangePage({ change: c, state, act, busy }: Props) {
  const [tab, setTab] = useState<'review' | 'code' | 'history'>('review');
  const [fixing, setFixing] = useState(false);
  const [note, setNote] = useState('');
  const r = c.report;
  const me = `change/${encodeURIComponent(c.id)}`;
  const s = standing(c, state);
  const { prod, staging } = state.envs;

  const inStaging = !!r && staging.live.sha === r.sha;
  const real = c.blockers.filter((b) => b.kind !== 'staging');
  const canStage = c.status === 'ready' && !inStaging && !real.some((b) => b.gate === 'staging');
  const canShip = c.status === 'ready' && c.blockers.length === 0;
  const canFix = ['ready', 'failed', 'undone', 'sent_back'].includes(c.status);
  const passed = c.steps.filter((x) => x.state === 'passed').length;
  const open = undecided(c), total = r?.differences.length ?? 0, rejected = Object.values(c.decisions).filter((d) => d.verdict === 'wrong').length;
  const released = c.status === 'live';

  const stages: [string, string, Tone][] = [
    ['Checks', `${passed} of ${c.steps.length || 4} passed`, c.steps.some((x) => x.state === 'failed') ? 'bad' : passed === 4 ? 'good' : ''],
    ['Review', !r ? 'Pending' : !total ? 'No differences' : r.simpleOnly ? 'Not required' : rejected ? `${rejected} rejected` : `${total - open} of ${total} decided`, rejected ? 'bad' : r && !open ? 'good' : ''],
    ['Staging', inStaging ? `Running ${short(r!.digest)}` : released || c.status === 'rolling' ? 'Passed through' : 'Not deployed', inStaging || released || c.status === 'rolling' ? 'good' : ''],
    ['Production', released ? 'Released' : c.status === 'rolling' ? `${prod.rollout?.percent ?? 0}% of traffic` : c.status === 'undone' ? 'Rolled back' : 'Not deployed', released ? 'good' : c.status === 'undone' ? 'bad' : ''],
  ];

  return (
    <main>
      <p className="crumb"><a href="#">Changes</a> / <code>{c.id}</code></p>
      <h1>{c.title}</h1>
      <p className="soft">{c.says}</p>
      <p className="meta">{c.author} · <code>{short(c.head)}</code> · updated {time(c.updated)}{c.attempts > 0 && ` · ${c.attempts} ${c.attempts === 1 ? 'fix' : 'fixes'} requested from Claude`}</p>

      <ol className="stages">{stages.map(([name, value, tone]) => <li key={name} className={tone}><b>{name}</b><span>{value}</span></li>)}</ol>

      <section className="action" aria-live="polite">
        <p><b className={s.bad ? 'bad' : ''}>{s.label}.</b> {s.reason}</p>
        <div className="row">
          {c.status === 'ready' && (inStaging
            ? <button className="primary" disabled={busy || !canShip} onClick={() => act(`${me}/ship`)}>Start rollout at 5%</button>
            : <button className="primary" disabled={busy || !canStage} onClick={() => act(`${me}/staging`)}>Deploy to staging</button>)}
          {c.status === 'rolling' && <button disabled={busy} onClick={() => act('undo')}>Roll back</button>}
          {canFix && <button aria-expanded={fixing} onClick={() => setFixing(!fixing)}>Request fix</button>}
          {inStaging && <a href={`http://localhost:${staging.port}/`} target="_blank" rel="noreferrer">Open staging</a>}
        </div>
        {canFix && fixing && (
          <form onSubmit={(e) => { e.preventDefault(); setFixing(false); void act(`${me}/fix`, { note }); }}>
            <label htmlFor="note">Instructions (optional). The findings on this page are attached automatically.</label>
            <textarea id="note" rows={3} autoFocus value={note} onChange={(e) => setNote(e.target.value)} />
            <div className="row"><button className="primary" disabled={busy}>Fix with Claude</button>
              {c.status !== 'sent_back' && <button type="button" disabled={busy} onClick={() => { setFixing(false); void act(`${me}/back`, { note }); }}>Return to author</button>}</div>
          </form>
        )}
        {c.status === 'sent_back' && c.note && <details><summary>Findings for the author</summary><pre>{c.note}</pre></details>}
      </section>

      <div className="tabs" role="tablist">
        {([['review', 'Review'], ['code', r ? `Code (${r.files.length} ${r.files.length === 1 ? 'file' : 'files'})` : 'Code'], ['history', 'History']] as const).map(([id, name]) => <button key={id} role="tab" aria-selected={tab === id} disabled={id === 'code' && !r} onClick={() => setTab(id)}>{name}</button>)}
      </div>

      {tab === 'review' && (
        <>
          {total > 0 && (
            <section>
              <h2>Differences from production <span className="soft">{total}, in {r!.replayed - r!.same} of {r!.replayed} requests</span></h2>
              {r!.simpleOnly && <p className="soft">Only copy or styling files changed, so approval is not required.</p>}
              {r!.differences.map((d) => <Difference key={d.key} d={d} change={c} project={state.project} act={act} busy={busy} />)}
            </section>
          )}
          <section><h2>Checks</h2><Checks change={c} act={act} busy={busy} /></section>
        </>
      )}
      {tab === 'code' && r && <Code key={r.sha} url={`/api/${state.project}/${me}/code`} />}
      {tab === 'history' && <table className="log"><tbody>{state.events.filter((e) => e.change === c.id).map((e, i) => <tr key={i}><td>{time(e.at)}</td><td className={e.tone === 'bad' ? 'bad' : ''}>{e.text}</td></tr>)}</tbody></table>}
    </main>
  );
}

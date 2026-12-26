import { useEffect, useState } from 'react';
import { ChangePage } from './Change.tsx';
import { Environments } from './Environments.tsx';
import { Pipeline } from './Pipeline.tsx';
import { post, useLive, type Act, type State } from './live.ts';
import { effect } from './plain.ts';
import { GROUPS, standing, time, type Group } from './status.ts';

function Request({ act, busy }: { act: Act; busy: boolean }) {
  const [text, setText] = useState('');
  return (
    <form className="request" onSubmit={(e) => { e.preventDefault(); void act('request', { text }).then((id) => { if (typeof id === 'string') location.hash = encodeURIComponent(id); }); }}>
      <label htmlFor="request">What would you like to change?</label>
      <textarea id="request" rows={2} value={text} placeholder="For example: offer free shipping in the US on orders over $50" onChange={(e) => setText(e.target.value)} />
      <div className="row"><button className="primary" disabled={busy || text.trim().length < 10}>Ask Claude to build it</button><span className="soft">It gets checked like every other change. Customers don’t see it until you release it.</span></div>
    </form>
  );
}

function List({ state, act, busy }: { state: State; act: Act; busy: boolean }) {
  const rows = state.changes.map((c) => ({ c, s: standing(c, state) })).sort((a, b) => a.c.title.localeCompare(b.c.title));
  return (
    <main>
      <h1>Changes</h1>
      <Request act={act} busy={busy} />
      {rows.length > 0 && (
        <div className="scroll">
          <table className="list">
            <thead><tr><th>Change</th><th>Status</th><th>What’s different</th><th>Tests</th><th>Can be undone</th><th>New code tried</th><th>Updated</th></tr></thead>
            {(Object.keys(GROUPS) as Group[]).map((g) => {
              const items = rows.filter((r) => r.s.group === g);
              return items.length > 0 && (
                <tbody key={g}>
                  <tr className="group"><th colSpan={7} scope="rowgroup">{GROUPS[g]} ({items.length})</th></tr>
                  {items.map(({ c, s }) => {
                    const r = c.report, serious = r?.differences.some((d) => d.serious && c.decisions[d.key]?.verdict !== 'expected'), tests = c.steps[1]?.state;
                    return (
                      <tr key={c.id}>
                        <td><a href={`#${encodeURIComponent(c.id)}`}>{c.title}</a></td>
                        <td className={s.bad ? 'bad' : ''}>{s.label}</td>
                        <td className={serious ? 'bad' : ''}>{effect(c)}</td>
                        <td className={tests === 'failed' ? 'bad' : r?.testsEdited.length ? 'warn' : ''}>{tests === 'failed' ? 'Failed' : tests === 'passed' ? (r?.testsEdited.length ? 'Passed, edited' : 'Passed') : ''}</td>
                        <td className={r && !r.undo.safe ? 'bad' : ''}>{r ? (r.undo.safe ? 'Yes' : 'No') : ''}</td>
                        <td className={r?.untested.length ? 'warn' : ''}>{r ? (!r.measured ? 'Not known' : r.untested.length ? `${r.changedLines - r.untested.length} of ${r.changedLines} lines` : 'All') : ''}</td>
                        <td>{time(c.updated)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              );
            })}
          </table>
        </div>
      )}
    </main>
  );
}

export function App() {
  const [project, setProject] = useState(() => localStorage.getItem('project') ?? 'first');
  const { state, connected } = useLive(project);
  const [hash, setHash] = useState(() => location.hash.slice(1));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const read = () => { setHash(location.hash.slice(1)); setError(null); scrollTo(0, 0); };
    addEventListener('hashchange', read);
    return () => removeEventListener('hashchange', read);
  }, []);

  const act: Act = async (path, body) => {
    setBusy(true);
    try { const made = await post(`${state!.project}/${path}`, body); setError(null); return made ?? true; }
    catch (err) { setError((err as Error).message); return false; }
    finally { setBusy(false); }
  };

  if (!state) return <p className="soft wait">{connected ? 'Loading…' : 'Connecting to the Verbier server…'}</p>;
  const environments = hash === '/environments', pipeline = hash.startsWith('/github');
  const change = state.changes.find((c) => c.id === decodeURIComponent(hash));

  return (
    <>
      <header className="bar">
        <a className="name" href="#">Verbier</a>
        <label className="sr" htmlFor="project">Project</label>
        <select id="project" value={state.project} onChange={(e) => { localStorage.setItem('project', e.target.value); location.hash = environments ? '/environments' : ''; setProject(e.target.value); }}>
          {state.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <nav aria-label="Pages">
          <a href="#" aria-current={!environments && !pipeline ? 'page' : undefined}>Changes</a>
          <a href="#/environments" aria-current={environments ? 'page' : undefined}>Environments</a>
          <a href="#/github" aria-current={pipeline ? 'page' : undefined}>GitHub pipeline</a>
        </nav>
        {!connected && <span className="bad">Reconnecting…</span>}
      </header>
      {error && <p className="error" role="alert">{error}</p>}
      {pipeline ? <Pipeline path={hash.slice('/github/'.length)} root="#/github" />
        : environments ? <Environments state={state} act={act} busy={busy} />
        : change ? <ChangePage key={`${state.project}/${change.id}`} change={change} state={state} act={act} busy={busy} />
        : <List state={state} act={act} busy={busy} />}
    </>
  );
}

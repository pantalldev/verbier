import { useEffect, useState } from 'react';
import { ChangePage } from './Change.tsx';
import { Environments } from './Environments.tsx';
import { Pipeline } from './Pipeline.tsx';
import { post, useLive, type State } from './live.ts';
import { GROUPS, short, standing, time, type Group } from './status.ts';

function List({ state }: { state: State }) {
  const rows = state.changes.map((c) => ({ c, s: standing(c, state) })).sort((a, b) => a.c.title.localeCompare(b.c.title));
  return (
    <main>
      <h1>Changes</h1>
      {!rows.length && <p className="soft">No branches yet. Push one to the repository to start its checks.</p>}
      {rows.length > 0 && (
        <div className="scroll">
          <table className="list">
            <thead><tr><th>Change</th><th>Status</th><th>Differences</th><th>Unit tests</th><th>Rollback</th><th>Lines not run</th><th>Commit</th><th>Updated</th></tr></thead>
            {(Object.keys(GROUPS) as Group[]).map((g) => {
              const items = rows.filter((r) => r.s.group === g);
              return items.length > 0 && (
                <tbody key={g}>
                  <tr className="group"><th colSpan={8} scope="rowgroup">{GROUPS[g]} ({items.length})</th></tr>
                  {items.map(({ c, s }) => {
                    const r = c.report, critical = r?.differences.filter((d) => d.serious).length ?? 0, tests = c.steps[1]?.state;
                    return (
                      <tr key={c.id}>
                        <td><a href={`#${encodeURIComponent(c.id)}`}>{c.title}</a><code>{c.id}</code></td>
                        <td className={s.bad ? 'bad' : ''}>{s.label}</td>
                        <td>{r ? <>{r.differences.length}{critical > 0 && <span className="bad"> ({critical} critical)</span>}</> : ''}</td>
                        <td className={tests === 'failed' ? 'bad' : r?.testsEdited.length ? 'warn' : ''}>{tests === 'failed' ? 'Failed' : tests === 'passed' ? (r?.testsEdited.length ? 'Passed, edited' : 'Passed') : ''}</td>
                        <td className={r && !r.undo.safe ? 'bad' : ''}>{r ? (r.undo.safe ? 'Safe' : 'Unsafe') : ''}</td>
                        <td className={r?.untested.length ? 'warn' : ''}>{r ? (r.measured ? `${r.untested.length} of ${r.changedLines}` : 'Not measured') : ''}</td>
                        <td><code>{short(c.head)}</code></td>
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

  const act = async (path: string, body?: unknown) => {
    setBusy(true);
    try { await post(`${state!.project}/${path}`, body); setError(null); }
    catch (err) { setError((err as Error).message); }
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
        : <List state={state} />}
    </>
  );
}

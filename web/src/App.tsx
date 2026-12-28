import { useEffect, useState } from 'react';
import { ChangePage } from './Change.tsx';
import { Environments } from './Environments.tsx';
import { guide, STORY } from './guide.ts';
import { Join } from './Join.tsx';
import { Pipeline } from './Pipeline.tsx';
import { Releases } from './Releases.tsx';
import { backend, useLive, type Act, type State } from './live.ts';
import { effect, reviewed } from './plain.ts';
import { GROUPS, standing, type Group } from './status.ts';

/** Where changes come from. Writing them happens elsewhere. */
function Source({ state }: { state: State }) {
  const github = state.projects.find((p) => p.id === state.project)?.github;
  if (github)
    return (
      <p className="soft">
        Every pull request opened on{' '}
        <a href={`https://github.com/${github}/pulls`} target="_blank" rel="noreferrer">
          {github}
        </a>{' '}
        is reviewed and tested here, and again each time it is updated.
      </p>
    );
  return (
    <p className="soft">
      Build with Claude Code, Codex or anything else. Finished work is reviewed and tested here, and again each time it
      is updated.{' '}
      {state.demo || state.project === 'corner-shop'
        ? 'In this sample shop, these stand in for pull requests.'
        : 'In this project, every branch counts as a change.'}
    </p>
  );
}

/** What to do when there is nothing to look at yet. */
function Nothing({ state }: { state: State }) {
  const github = state.projects.find((p) => p.id === state.project)?.github;
  return (
    <section className="nothing">
      <h2>Nothing to review</h2>
      <p>
        {github
          ? 'No pull requests are open. Build a change on your computer and open one. It shows up here by itself within a minute, and the checks start straight away.'
          : 'Build a change on its own branch. It shows up here by itself, and the checks start straight away.'}
      </p>
      <p>
        If you use Claude Code, you can say:{' '}
        <q>
          {github
            ? 'Make this change on a new branch and open a pull request.'
            : 'Make this change on a new branch and commit it.'}
        </q>
      </p>
    </section>
  );
}

function List({ state }: { state: State }) {
  const rows = state.changes
    .map((c) => ({ c, s: standing(c, state) }))
    .sort((a, b) => a.c.title.localeCompare(b.c.title));
  return (
    <main>
      <h1>Changes</h1>
      <Source state={state} />
      {rows.length === 0 && <Nothing state={state} />}
      {rows.length > 0 && (
        <div className="scroll">
          <table className="list">
            <thead>
              <tr>
                <th>Change</th>
                <th>Status</th>
                <th>Code review</th>
                <th>What’s different</th>
                <th>Tests</th>
                <th>Can be undone</th>
                <th>New code tried</th>
              </tr>
            </thead>
            {(Object.keys(GROUPS) as Group[]).map((g) => {
              const items = rows.filter((r) => r.s.group === g);
              return (
                items.length > 0 && (
                  <tbody key={g}>
                    <tr className="group">
                      <th colSpan={7} scope="rowgroup">
                        {GROUPS[g]} ({items.length})
                      </th>
                    </tr>
                    {items.map(({ c, s }) => {
                      const r = c.report,
                        serious = r?.differences.some((d) => d.serious && c.decisions[d.key]?.verdict !== 'expected'),
                        tests = c.steps[1]?.state;
                      return (
                        <tr key={c.id}>
                          <td>
                            <a href={`#${encodeURIComponent(c.id)}`}>{c.title}</a>
                            {c.pull && <span className="soft"> #{c.pull.number}</span>}
                          </td>
                          <td className={s.bad ? 'bad' : ''}>{s.label}</td>
                          <td className={reviewed(c)[1]}>{reviewed(c)[0]}</td>
                          <td className={serious ? 'bad' : ''}>{effect(c)}</td>
                          <td className={tests === 'failed' ? 'bad' : r?.testsEdited.length ? 'warn' : ''}>
                            {tests === 'failed'
                              ? 'Failed'
                              : tests === 'passed' && c.steps[1].note === 'None'
                                ? 'None'
                                : tests === 'passed'
                                  ? r?.testsEdited.length
                                    ? 'Passed, edited'
                                    : 'Passed'
                                  : ''}
                          </td>
                          <td className={r && !r.undo.safe ? 'bad' : ''}>{r ? (r.undo.safe ? 'Yes' : 'No') : ''}</td>
                          <td className={r?.untested.length ? 'warn' : ''}>
                            {r
                              ? !r.measured
                                ? 'Not known'
                                : r.untested.length
                                  ? `${r.changedLines - r.untested.length} of ${r.changedLines} lines`
                                  : 'All'
                              : ''}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                )
              );
            })}
          </table>
        </div>
      )}
    </main>
  );
}

/** Says what the public demo is, and what to do next in it. */
function Guide({ state, here }: { state: State; here: boolean }) {
  const stop = here && guide(state);
  if (!stop)
    return (
      <p className="notice">
        A recorded run on a sample shop, with real findings and Claude’s real replies. The buttons only change this
        browser tab. <a href={`#${STORY}`}>Follow one change from start to finish</a>
      </p>
    );
  return (
    <aside className="notice guide" aria-label="What to do next" aria-live="polite">
      <b>
        Step {stop.step} of {stop.of}
      </b>
      <p>
        {stop.now} <strong>{stop.next}</strong>
      </p>
      {stop.show && (
        <button
          onClick={() =>
            document.getElementById(stop.show!)?.scrollIntoView({ block: stop.show === 'next' ? 'center' : 'start' })
          }
        >
          Show me
        </button>
      )}
      {state.changes.find((c) => c.id === STORY)?.status === 'live' && <a href="#">See the others</a>}
    </aside>
  );
}

export function App() {
  const [project, setProject] = useState(() => localStorage.getItem('project') ?? 'first');
  const { state, connected } = useLive(project);
  const [hash, setHash] = useState(() => location.hash.slice(1));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const read = () => {
      setHash(location.hash.slice(1));
      setError(null);
      scrollTo(0, 0);
    };
    addEventListener('hashchange', read);
    return () => removeEventListener('hashchange', read);
  }, []);

  const act: Act = async (path, body) => {
    setBusy(true);
    try {
      await backend.post(`${state!.project}/${path}`, body);
      setError(null);
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!state)
    return (
      <p className="soft wait">{import.meta.env.MODE === 'pages' ? 'Loading…' : 'Connecting to the Verbier server…'}</p>
    );
  const environments = hash === '/environments',
    pipeline = hash.startsWith('/github'),
    adding = hash === '/add' && !state.demo;
  const change = state.changes.find((c) => c.id === decodeURIComponent(hash));

  return (
    <>
      <header className="bar">
        <a className="name" href="#">
          Verbier
        </a>
        {state.projects.length > 1 && (
          <>
            <label className="sr" htmlFor="project">
              Project
            </label>
            <select
              id="project"
              value={state.project}
              onChange={(e) => {
                localStorage.setItem('project', e.target.value);
                location.hash = environments ? '/environments' : '';
                setProject(e.target.value);
              }}
            >
              {state.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </>
        )}
        <nav aria-label="Pages">
          <a href="#" aria-current={!environments && !pipeline && !adding ? 'page' : undefined}>
            Changes
          </a>
          <a href="#/environments" aria-current={environments ? 'page' : undefined}>
            {state.releases ? 'Releases' : 'Environments'}
          </a>
          {(state.demo || /^corner-shop/.test(state.project)) && (
            <a href="#/github" aria-current={pipeline ? 'page' : undefined}>
              GitHub pipeline
            </a>
          )}
        </nav>
        {!state.demo && (
          <a className="add" href="#/add" aria-current={adding ? 'page' : undefined}>
            Add a project
          </a>
        )}
        {state.demo && (
          <>
            <a className="source" href="https://github.com/pantalldev/verbier#tested-on-real-bugs">
              Tested on real bugs
            </a>
            <a className="source" href="https://github.com/pantalldev/verbier">
              Source on GitHub
            </a>
          </>
        )}
        {!connected && <span className="bad">Reconnecting…</span>}
      </header>
      {state.demo && !pipeline && <Guide state={state} here={change?.id === STORY} />}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {adding ? (
        <Join
          open={(id) => {
            localStorage.setItem('project', id);
            setProject(id);
            location.hash = '';
          }}
        />
      ) : pipeline ? (
        <Pipeline path={hash.slice('/github/'.length)} root="#/github" />
      ) : environments && state.releases ? (
        <Releases line={state.releases} act={act} busy={busy} />
      ) : environments ? (
        <Environments state={state} act={act} busy={busy} />
      ) : change ? (
        <ChangePage key={`${state.project}/${change.id}`} change={change} state={state} act={act} busy={busy} />
      ) : (
        <List state={state} />
      )}
    </>
  );
}

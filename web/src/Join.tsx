import { useEffect, useState } from 'react';
import type { Joining, Repository } from '../../server/connect.ts';

const get = <T,>(path: string): Promise<T> =>
  fetch(path).then(async (r) => {
    const out = await r.json();
    if (!r.ok) throw new Error(out.error);
    return out;
  });
const STATES = { waiting: 'Waiting', running: 'Working…', passed: 'Done', failed: 'Stopped' };

/** Adds a repository from GitHub, and shows what is being found out about it. */
export function Join({ open }: { open: (id: string) => void }) {
  const [list, setList] = useState<Repository[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [comments, setComments] = useState(false);
  const [job, setJob] = useState<Joining | null>(null);
  const busy = !!job && !job.error && !job.id;

  useEffect(() => {
    get<{ repositories: Repository[] }>('/repositories').then(
      (r) => setList(r.repositories),
      () =>
        setError(
          'Your repositories could not be read from GitHub. Sign in on this computer with “gh auth login”, then reload this page.',
        ),
    );
  }, []);
  useEffect(() => {
    const look = () =>
      void get<{ joining: Joining | null }>('/join').then(
        (r) => setJob(r.joining),
        () => {},
      );
    look();
    const timer = setInterval(look, 1000);
    return () => clearInterval(timer);
  }, []);

  const add = async () => {
    setError(null);
    const res = await fetch('/join', {
      method: 'POST',
      headers: { 'x-verbier': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ name: picked, comments }),
    });
    if (res.ok) {
      setJob({ name: picked!, steps: [] });
      setPicked(null);
    } else setError((await res.json()).error);
  };
  const shown = (list ?? []).filter((r) => `${r.name} ${r.about}`.toLowerCase().includes(filter.trim().toLowerCase()));

  return (
    <main>
      <p className="crumb">
        <a href="#">Changes</a>
      </p>
      <h1>Add a project</h1>
      <p className="soft">
        Pick an app from your GitHub. From then on, every pull request opened on it is tested and reviewed here. Your
        repository isn’t changed.
      </p>
      {error && (
        <p className="bad" role="alert">
          {error}
        </p>
      )}

      {job && (
        <section className={`action ${job.error ? 'stop' : ''}`} aria-live="polite">
          <div>
            <h2 className={job.error ? 'bad' : ''}>
              {job.error ? `${job.name} can’t be added` : job.id ? `${job.name} is ready` : `Adding ${job.name}`}
            </h2>
            <p>
              {job.error ??
                (job.id
                  ? 'Open pull requests are being checked now.'
                  : 'This takes a few minutes, mostly for Claude to read the code. You can leave this page.')}
            </p>
          </div>
          {job.steps.length > 0 && (
            <table className="answers rules">
              <tbody>
                {job.steps.map((s) => (
                  <tr key={s.name}>
                    <th scope="row">{s.name}</th>
                    <td className={s.state === 'passed' ? 'good' : s.state === 'failed' ? 'bad' : 'soft'}>
                      {STATES[s.state]}
                    </td>
                    <td>{s.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {job.detail && (
            <details>
              <summary>Technical details</summary>
              <pre>{job.detail}</pre>
            </details>
          )}
          {job.id && (
            <div className="row">
              <button className="primary" onClick={() => open(job.id!)}>
                Open it
              </button>
            </div>
          )}
        </section>
      )}

      {!busy && (
        <section>
          <h2>Your repositories</h2>
          {list && list.length > 6 && (
            <div className="row">
              <label className="sr" htmlFor="filter">
                Find a repository
              </label>
              <input
                id="filter"
                value={filter}
                placeholder="Find a repository"
                onChange={(e) => setFilter(e.target.value)}
              />
            </div>
          )}
          {!list && !error && <p className="soft">Reading them from GitHub…</p>}
          {list && !shown.length && (
            <p className="soft">{list.length ? 'None match.' : 'Every repository you can change is already here.'}</p>
          )}
          <ul className="repos">
            {shown.map((r) => (
              <li key={r.name}>
                <div>
                  <b>{r.name}</b>
                  {r.about && <p className="soft">{r.about}</p>}
                  <p className="soft">{[r.language, r.private ? 'Private' : 'Public'].filter(Boolean).join(', ')}</p>
                </div>
                {picked === r.name ? (
                  <div className="ask">
                    <p>Verbier copies the code to this computer, runs it in a sandbox and has Claude read it.</p>
                    <label className="switch">
                      <input type="checkbox" checked={comments} onChange={(e) => setComments(e.target.checked)} />
                      Post the result on each pull request, from your GitHub account
                    </label>
                    <div className="row">
                      <button className="primary" onClick={() => void add()}>
                        Add it
                      </button>
                      <button onClick={() => setPicked(null)}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <button
                    onClick={() => {
                      setPicked(r.name);
                      setComments(false);
                    }}
                  >
                    Add<span className="sr"> {r.name}</span>
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

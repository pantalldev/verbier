import { useEffect, useState } from 'react';
import type { Difference as Diff } from '../../server/compare.ts';
import type { Act, Item } from './live.ts';

function Pages({ url }: { url: string }) {
  const [pages, setPages] = useState<{ before: string; after: string } | null>(null);
  useEffect(() => { void fetch(url).then((r) => r.json()).then(setPages); }, [url]);
  if (!pages) return null;
  return (
    <div className="pages">
      {(['before', 'after'] as const).map((side) => (
        <figure key={side}>
          <figcaption>{side === 'before' ? 'Production' : 'This change'}</figcaption>
          <div><iframe title={side === 'before' ? 'The page in production' : 'The page with this change'} sandbox="" srcDoc={pages[side]} tabIndex={-1} /></div>
        </figure>
      ))}
    </div>
  );
}

/** Six lines are enough to see what happened. The page itself is right above. */
function short(text: string) {
  const lines = text.split('\n');
  return lines.length <= 6 ? text : `${lines.slice(0, 5).join('\n')}\n… and ${lines.length - 5} more`;
}

export function Difference({ d, change: c, project, act, busy, base = 'Production' }: { d: Diff; change?: Item; project?: string; act?: Act; busy?: boolean; base?: string }) {
  const path = `change/${encodeURIComponent(c?.id ?? '')}`;
  const decision = c?.decisions[d.key];
  const [why, setWhy] = useState('');
  const [asking, setAsking] = useState(false);
  const decide = (verdict: 'expected' | 'wrong' | null) => act?.(`${path}/decide`, { key: d.key, verdict, why }).then(() => setAsking(false));
  const example = d.example.body === undefined ? '' : typeof d.example.body === 'string' ? d.example.body : JSON.stringify(d.example.body);

  const answer = decision?.verdict;
  const open = c?.status === 'ready' && !c.report?.simpleOnly;
  return (
    <article className={`diff ${d.serious && answer !== 'expected' ? 'serious' : ''}`}>
      <header>
        <div>
          <h3>{d.title}</h3>
          <p className="soft">{d.serious && <b className="bad">Critical{d.learned && ', matches a crash check'}</b>}{d.when && <span>when <code>{d.when}</code></span>}<span>{d.count} of {d.total} requests</span></p>
        </div>
        {open && !asking && (
          <div className="choose" role="group" aria-label={`Decision: ${d.title}`}>
            <button aria-pressed={answer === 'expected'} disabled={busy} onClick={() => (answer === 'expected' ? decide(null) : d.serious ? setAsking(true) : decide('expected'))}>{answer === 'expected' ? 'Approved' : 'Approve'}</button>
            <button aria-pressed={answer === 'wrong'} disabled={busy} onClick={() => decide(answer === 'wrong' ? null : 'wrong')}>{answer === 'wrong' ? 'Rejected' : 'Reject'}</button>
          </div>
        )}
      </header>
      {asking && (
        <form onSubmit={(e) => { e.preventDefault(); void decide('expected'); }}>
          <label htmlFor={`why-${d.key}`}>Reason for approving a critical difference (logged)</label>
          <div className="row">
            <input id={`why-${d.key}`} autoFocus value={why} onChange={(e) => setWhy(e.target.value)} />
            <button className="primary" disabled={busy || why.trim().length < 8}>Approve</button>
            <button type="button" onClick={() => setAsking(false)}>Cancel</button>
          </div>
        </form>
      )}
      {decision?.why && <p>Approved: {decision.why}</p>}
      {c && d.page !== null && <Pages url={`/api/${project}/${path}/page/${d.page}`} />}
      <table>
        <thead><tr><th scope="col">{d.page !== null ? 'Text' : 'Example'}</th><th scope="col">{base}</th><th scope="col">This change</th>{d.impact.length > 0 && <th scope="col">Sum over {d.count} requests</th>}</tr></thead>
        <tbody>{d.fields.map((f) => <tr key={f.field}><th scope="row"><code>{f.field}</code></th><td>{short(f.before)}</td><td>{short(f.after)}</td>{d.impact.length > 0 && <td>{d.impact.find((i) => i.field === f.field)?.change ?? ''}</td>}</tr>)}</tbody>
      </table>
      <details><summary>Example request</summary><pre>{d.example.method} {d.example.path}{'\n'}{example.length > 600 ? `${example.slice(0, 600)}…` : example}</pre></details>
    </article>
  );
}

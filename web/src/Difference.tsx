import { useEffect, useState } from 'react';
import type { Difference as Diff } from '../../server/compare.ts';
import { backend, type Act, type Item } from './live.ts';
import { headerName, headline, label, outcome, purpose, reach, sent } from './plain.ts';

/** Marks the words that changed, so nobody has to play spot the difference. */
function marked(html: string, changed: string): string {
  const start = Math.max(html.search(/<\/head>|<\/style>|<body/i), 0);
  return changed
    .split('\n')
    .filter((l) => l.length > 2 && !/^(\(nothing\)|\(What the page does|\(The rest is|Same words)/.test(l))
    .slice(0, 20)
    .reduce((page, line) => {
      const safe = line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const at = [safe, line].map((l) => page.indexOf(l, start)).find((i) => i >= 0);
      return at === undefined
        ? page
        : `${page.slice(0, at)}<mark style="background:#ffe08a;color:#1b2026">${page.slice(at, at + safe.length)}</mark>${page.slice(at + safe.length)}`;
    }, html);
}

function Pages({ url, words }: { url: string; words: { before: string; after: string } }) {
  const [pages, setPages] = useState<{ before: string; after: string } | null>(null);
  useEffect(() => {
    void backend.get(url).then(setPages);
  }, [url]);
  if (!pages) return null;
  return (
    <div className="pages">
      {(['before', 'after'] as const).map((side) => (
        <figure key={side}>
          <figcaption>{side === 'before' ? 'Today' : 'With this change'}</figcaption>
          <div>
            <iframe
              title={side === 'before' ? 'The page today' : 'The page with this change'}
              sandbox=""
              srcDoc={marked(pages[side], words[side])}
              tabIndex={-1}
            />
          </div>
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

export function Difference({
  d,
  change: c,
  project,
  act,
  busy,
  base = 'Today',
}: {
  d: Diff;
  change?: Item;
  project?: string;
  act?: Act;
  busy?: boolean;
  base?: string;
}) {
  const path = `change/${encodeURIComponent(c?.id ?? '')}`;
  const decision = c?.decisions[d.key];
  const [why, setWhy] = useState('');
  const [asking, setAsking] = useState(false);
  const decide = (verdict: 'expected' | 'wrong' | null) =>
    act?.(`${path}/decide`, { key: d.key, verdict, why }).then(() => setAsking(false));
  const raw =
    d.example.body === undefined
      ? ''
      : typeof d.example.body === 'string'
        ? d.example.body
        : JSON.stringify(d.example.body);
  const example = sent(d.example.body);

  const answer = decision?.verdict;
  const open = c?.status === 'ready' && !c.report?.simpleOnly;
  return (
    <article className={`diff ${d.serious && answer !== 'expected' ? 'serious' : ''}`}>
      <header>
        <div>
          <h3>{headline(d)}</h3>
          <p className="soft">
            {d.serious && <b className="bad">Critical{d.learned && ', crashed a release before'}</b>}
            <span>{reach(d)}</span>
          </p>
        </div>
        {open && !asking && (
          <div className="choose" role="group" aria-label={`Is this right? ${headline(d)}`}>
            <button
              aria-pressed={answer === 'expected'}
              disabled={busy}
              onClick={() => (answer === 'expected' ? decide(null) : d.serious ? setAsking(true) : decide('expected'))}
            >
              This is right
            </button>
            <button
              aria-pressed={answer === 'wrong'}
              disabled={busy}
              onClick={() => decide(answer === 'wrong' ? null : 'wrong')}
            >
              This is wrong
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
          <label htmlFor={`why-${d.key}`}>
            This one is critical, so say why it’s right. Your reason is kept with the release.
          </label>
          <div className="row">
            <input id={`why-${d.key}`} autoFocus value={why} onChange={(e) => setWhy(e.target.value)} />
            <button className="primary" disabled={busy || why.trim().length < 8}>
              This is right
            </button>
            <button type="button" onClick={() => setAsking(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {decision?.why && <p>Reason given: {decision.why}</p>}
      {c && d.page !== null && (
        <Pages
          url={`${project}/${path}/page/${d.page}`}
          words={d.fields.find((f) => f.field === 'page') ?? { before: '', after: '' }}
        />
      )}
      {d.header && (
        <p className="soft">
          {d.fields.length > 1
            ? 'Extra information sent along with the reply. Visitors don’t see it, but it can change how browsers and other programs behave.'
            : purpose(d.fields[0].field)}
        </p>
      )}
      {d.aim && <p className="soft">Found by a request Claude wrote for this change: {d.aim}</p>}
      {example.length > 0 && (
        <p className="sent">
          <span className="soft">For example, with</span>{' '}
          {example.map(([k, v]) => (
            <span key={k}>
              {k} <b>{v}</b>
            </span>
          ))}
        </p>
      )}
      <table>
        <thead>
          <tr>
            <th scope="col">
              <span className="sr">What</span>
            </th>
            <th scope="col">{base}</th>
            <th scope="col">With this change</th>
          </tr>
        </thead>
        <tbody>
          {d.fields.map((f) => {
            const result = d.broke || f.field === 'reply status',
              say = (v: string) => (result ? outcome(v, !d.broke) : short(v));
            return (
              <tr key={f.field}>
                <th scope="row">
                  {result ? 'Result' : f.field === 'page' ? 'Wording' : d.header ? headerName(f.field) : label(f.field)}
                </th>
                <td>{say(f.before)}</td>
                <td>
                  <b>{say(f.after)}</b>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <details>
        <summary>Technical details</summary>
        <pre>
          {d.title}
          {d.when ? `\nwhen ${d.when}` : ''}
          {'\n\n'}
          {d.example.method} {d.example.path}
          {raw && `\n${raw.length > 600 ? `${raw.slice(0, 600)}…` : raw}`}
          {'\n\n'}
          {d.fields.map((f) => `${f.field}: ${short(f.before)} -> ${short(f.after)}`).join('\n')}
        </pre>
      </details>
    </article>
  );
}

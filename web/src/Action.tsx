import { useState } from 'react';
import { backend, type Act, type Item, type State } from './live.ts';
import { percent, standing } from './status.ts';

type Props = { change: Item; state: State; act: Act; busy: boolean };
const address = (c: Item) => `change/${encodeURIComponent(c.id)}`;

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
      {done ? 'Copied. Paste it where you wrote the change' : 'Copy what to fix'}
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

/** The version customers had before this one, when this one can still be taken back. */
const before = (c: Item, { envs: { prod } }: State) =>
  c.status === 'live' && prod.live.changeId === c.id && !prod.rollout ? prod.history[0] : undefined;

type Note = { note: string; setNote: (note: string) => void };
function FixForm({ change: c, state, act, busy, close, note, setNote }: Props & Note & { close: () => void }) {
  const me = address(c);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        close();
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
        <button type="button" onClick={close}>
          Cancel
        </button>
        {!state.demo && ['ready', 'failed', 'undone'].includes(c.status) && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              close();
              void act(`${me}/back`, { note });
            }}
          >
            Send back to the author instead
          </button>
        )}
      </div>
    </form>
  );
}

function UndoForm({ to, act, busy, close }: { to: string; act: Act; busy: boolean; close: () => void }) {
  return (
    <div className="row">
      <span>Every customer goes back to “{to}”.</span>
      <button
        className="danger"
        disabled={busy}
        onClick={() => {
          close();
          void act('undo');
        }}
      >
        Undo this release
      </button>
      <button onClick={close}>Cancel</button>
    </div>
  );
}

/** What can be done with a change right now. The next step is the filled button. */
function Buttons({ change: c, state, act, busy, open }: Props & { open: (form: 'fix' | 'undo') => void }) {
  const r = c.report,
    me = address(c),
    s = standing(c, state),
    { prod, staging } = state.envs;
  const inStaging = !!r && staging.live.sha === r.sha,
    released = c.status === 'live',
    rolling = c.status === 'rolling';
  const canFix = ['ready', 'failed', 'undone', 'sent_back'].includes(c.status);
  const canStage =
    !state.releases && c.status === 'ready' && !!r && !inStaging && !c.blockers.some((b) => b.gate === 'staging');
  const found = !!r?.differences.length || !!c.review?.findings.length;
  const previous = before(c, state);
  return (
    <div className="row">
      {s.next === 'fix' && !c.pull && (
        <button className="primary" disabled={busy} onClick={() => open('fix')}>
          Ask Claude to fix it
        </button>
      )}
      {!state.demo && (s.next === 'fix' || (c.pull && found)) && canFix && !c.pull?.closed && (
        <Copy url={`${state.project}/${me}/brief`} main={s.next === 'fix' && !!c.pull} />
      )}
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
        <button className={s.next === 'staging' ? 'primary' : ''} disabled={busy} onClick={() => act(`${me}/staging`)}>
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
          {c.aiming ? 'Claude is writing tests…' : c.aimFailed ? 'Test it harder again' : 'Test it harder'}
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
        <button disabled={busy} onClick={() => open('undo')}>
          Undo this release
        </button>
      )}
      {c.pull && (
        <a href={c.pull.url} target="_blank" rel="noreferrer">
          Open pull request #{c.pull.number}
        </a>
      )}
    </div>
  );
}

/** Where a change stands, why, and what to do next. */
export function Action(props: Props) {
  const { change: c, state, act, busy } = props;
  const [form, setForm] = useState<'fix' | 'undo' | null>(null);
  const [note, setNote] = useState(''); // kept here, so that cancelling or a refusal doesn't lose it
  const s = standing(c, state),
    previous = before(c, state);
  const missing = c.blockers.filter((b) => b.kind === 'setting');
  const close = () => setForm(null);
  return (
    <section id="next" className={`action ${s.bad ? 'stop' : ''}`} aria-live="polite">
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
      {form === 'fix' ? (
        <FixForm {...props} close={close} note={note} setNote={setNote} />
      ) : form === 'undo' && previous ? (
        <UndoForm to={previous.title} act={act} busy={busy} close={close} />
      ) : (
        <Buttons {...props} open={setForm} />
      )}
      {c.status === 'ready' && c.aimFailed && !c.aiming && (
        <p className="bad">The extra tests weren’t written, so nothing more was tried. {c.aimFailed}</p>
      )}
      {c.status === 'sent_back' && !c.problem && c.note && (
        <details>
          <summary>What the author was told</summary>
          <pre>{c.note}</pre>
        </details>
      )}
    </section>
  );
}

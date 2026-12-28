import { blockers, weighty } from '../../server/gates.ts';
import type { Answer, Change, Event, Step } from '../../server/types.ts';
import type { Backend, State } from './live.ts';

/** One moment of something that really happened, in milliseconds from its start. */
export type Frame = {
  ms: number;
  status: Change['status'];
  progress: string | null;
  steps: Step[];
  percent: number | null;
  tally: State['envs']['prod']['tally'];
  seconds: State['envs']['prod']['seconds'];
  events: Pick<Event, 'tone' | 'text' | 'env'>[];
};
type Reply = [status: number, body: unknown];
export type Version = {
  change: Change;
  code: string;
  pages: Record<string, { before: string; after: string }>;
  answers: Answer[];
  rollout: Frame[] | null;
  shop: { page: string; quotes: Record<string, Reply> };
  /** How this version came to be, when Claude wrote it here, and the state it started from. */
  writing: Frame[] | null;
  /** The same version after Claude wrote requests aimed at it. */
  harder?: Pick<Version, 'change' | 'pages' | 'answers'> & { writing: Frame[] };
};
export type Demo = {
  at: number;
  state: Omit<State, 'demo'>;
  today: Version['shop'];
  versions: Record<string, Version[]>;
};

const LOCAL =
  'This demo replays a recorded run, and that wasn’t part of it. Run Verbier on your Mac to do anything you like.';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The real interface on a recorded run. Clicks change only this browser tab, and nothing is sent anywhere. */
export function demo(file: string): Backend {
  const data: Promise<Demo> = fetch(file).then((r) => {
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  });
  let state: State,
    rec: Demo,
    playing = 0;
  const at: Record<string, number> = {},
    hard: Record<string, boolean> = {};
  const watchers = new Set<(s: State) => void>();
  const ready = data.then((d) => {
    rec = d;
    state = { ...structuredClone(d.state), demo: true };
    refresh();
  });
  const refresh = () => {
    const { staging, prod } = state.envs;
    state = {
      ...state,
      changes: state.changes.map((c) => ({
        ...c,
        blockers: blockers(c, { staging: staging.settings, prod: prod.settings }, staging.live.sha),
      })),
    };
    watchers.forEach((w) => w(state));
  };
  const refuse = (text: string): never => {
    throw new Error(text);
  };
  const find = (id: string) => state.changes.find((c) => c.id === id) ?? refuse('There is no change with that name.');
  const edit = (id: string, by: Partial<Change>) => {
    state.changes = state.changes.map((c) => (c.id === id ? { ...c, ...by, updated: Date.now() } : c));
  };
  const log = (tone: Event['tone'], text: string, change: string | null, env: Event['env'] = null) => {
    state.events = [{ at: Date.now(), tone, text, change, env }, ...state.events];
  };
  const version = (id: string): Version | undefined => {
    const v = rec.versions[id]?.[at[id] ?? 0];
    return v?.harder && hard[id] ? { ...v, ...v.harder, writing: v.writing } : v;
  };

  /** Plays frames back. Long waits for Claude are shortened, rollouts run at their real speed. */
  async function play(id: string, frames: Frame[], longest: number, each: (f: Frame) => boolean) {
    let last = 0;
    const from = state.now;
    for (const f of frames) {
      await wait(Math.min(f.ms - last, longest));
      last = f.ms;
      f.events.forEach((e) => log(e.tone, e.text, id, e.env));
      state.now = from + f.ms;
      if (!each(f)) return;
      refresh();
    }
  }
  async function write(id: string, frames: Frame[], then: Change) {
    // While Claude writes extra tests, the change keeps its earlier findings.
    await play(id, frames, 900, (f) => {
      edit(
        id,
        f.status === 'ready'
          ? { aiming: true }
          : { aiming: false, status: f.status, progress: f.progress, steps: f.steps, report: null, problem: null },
      );
      return true;
    });
    edit(id, { aiming: false });
    // Keep the visitor's own decisions where the real run kept them, never the ones made while recording.
    const mine = Object.entries(find(id).decisions).filter(([key]) => then.decisions[key]);
    edit(id, { ...structuredClone(then), decisions: Object.fromEntries(mine) });
    state.answers = { ...state.answers, [id]: [] };
    refresh();
  }
  async function release(id: string, v: Version) {
    const run = ++playing,
      prod = () => state.envs.prod,
      r = v.change.report!,
      title = find(id).title;
    const set = (by: Partial<ReturnType<typeof prod>>) => {
      state.envs = { ...state.envs, prod: { ...prod(), ...by } };
    };
    const next = { sha: r.sha, digest: r.digest, changeId: id, title };
    const start = Math.floor(state.now / 1000);
    await play(id, v.rollout!, 5000, (f) => {
      if (run !== playing) return false;
      edit(id, { status: f.status });
      set({
        tally: f.tally,
        seconds: [...prod().seconds, ...f.seconds.map((s) => ({ ...s, at: start + s.at }))].slice(-90),
      });
      if (f.percent !== null) set({ rollout: { ...next, percent: f.percent } });
      else if (f.status === 'live') set({ rollout: null, history: [prod().live, ...prod().history], live: next });
      else set({ rollout: null });
      return true;
    });
  }

  async function act(path: string, b: Record<string, unknown>): Promise<void> {
    const [, what, name = '', verb] = /^[^/]+\/(change|undo|traffic|setting)(?:\/([^/]+)\/(\w+))?$/.exec(path) ?? [];
    const { prod, staging } = state.envs;
    if (what === 'undo') {
      if (prod.rollout) {
        const { changeId, title } = prod.rollout;
        playing++;
        state.envs = { ...state.envs, prod: { ...prod, rollout: null } };
        edit(changeId!, { status: 'undone' });
        log(
          'bad',
          `“${title}” rolled back. Requested by a reviewer. All traffic is on the previous version.`,
          changeId,
          'prod',
        );
      } else {
        const [previous, ...history] = prod.history;
        if (!previous) refuse('There is nothing to undo.');
        state.envs = { ...state.envs, prod: { ...prod, live: previous, history } };
        if (prod.live.changeId) edit(prod.live.changeId, { status: 'undone' });
        log('bad', `“${prod.live.title}” rolled back. Requested by a reviewer.`, prod.live.changeId, 'prod');
      }
      return;
    }
    if (what === 'setting') {
      const env = b.env as 'staging' | 'prod',
        key = String(b.key);
      state.envs = { ...state.envs, [env]: { ...state.envs[env], settings: [...state.envs[env].settings, key] } }; // only the name: the value is dropped
      return log('plain', `${key} was added to ${env}.`, null, env);
    }
    if (what !== 'change') refuse(LOCAL);
    const id = decodeURIComponent(name),
      c = find(id),
      v = version(id);
    if (verb === 'decide') {
      const f = c.review?.findings.find((f) => f.key === b.key),
        why = String(b.why ?? '').trim();
      if (f) {
        if (b.verdict === 'expected' && weighty(f) && why.length < 8)
          refuse('Say why it’s fine to release. It will be kept with the release.');
        const { [f.key]: _, ...others } = c.decisions;
        edit(id, {
          decisions: b.verdict
            ? { ...others, [f.key]: { verdict: b.verdict as 'wrong', saw: '', ...(why && { why }) } }
            : others,
        });
        if (b.verdict === 'expected')
          log('plain', `Accepted from the code review of “${c.title}”: ${f.title}. Reason: ${why}`, id);
        return;
      }
      const d = c.report?.differences.find((d) => d.key === b.key) ?? refuse('That difference is no longer open.');
      if (b.verdict === 'expected' && d.serious && why.length < 8)
        refuse('Say why this is right. It will be kept with the release.');
      const { [d.key]: _, ...others } = c.decisions;
      edit(id, {
        decisions: b.verdict
          ? { ...others, [d.key]: { verdict: b.verdict as 'expected', saw: '', ...(why && { why }) } }
          : others,
      });
      if (b.verdict === 'expected' && d.serious)
        log('plain', `Critical difference “${d.title}” approved in “${c.title}”: ${why}`, id);
    } else if (verb === 'staging' || verb === 'ship') {
      const stop = c.blockers.find((x) => x.gate === 'staging' || (verb === 'ship' && x.gate === 'prod'));
      if (stop) refuse(stop.text);
      const r = c.report!;
      if (verb === 'staging') {
        state.envs = {
          ...state.envs,
          staging: {
            ...staging,
            live: { sha: r.sha, digest: r.digest, changeId: id, title: c.title },
            history: [staging.live, ...staging.history],
          },
        };
        log('good', `“${c.title}” deployed to staging.`, id, 'staging');
      } else {
        if (prod.rollout) refuse('Another change is rolling out. Wait for it to finish.');
        if (!v?.rollout) refuse(LOCAL);
        void release(id, v!);
      }
    } else if (verb === 'fix') {
      const next = rec.versions[id]?.[(at[id] ?? 0) + 1] ?? refuse(LOCAL);
      if (
        c.status !== 'undone' &&
        !c.report?.differences.some((d) => d.serious) &&
        !c.review?.findings.some(weighty) &&
        c.report?.undo.safe
      )
        refuse(
          'In this recording, Claude fixes it once something wrong has been found. Test it harder, or release it, to see what.',
        );
      at[id] = (at[id] ?? 0) + 1;
      hard[id] = false;
      edit(id, { status: 'fixing', progress: 'Claude is reading the evidence', report: null, review: undefined });
      void write(id, next.writing!, next.change);
    } else if (verb === 'harder') {
      const more = rec.versions[id]?.[at[id] ?? 0]?.harder ?? refuse(LOCAL);
      if (c.aiming || hard[id]) refuse('It has already been tested harder.');
      edit(id, { aiming: true });
      void wait(2500).then(() => {
        hard[id] = true;
        return write(id, more.writing, more.change);
      });
    } else if (verb === 'ask') {
      const answer = v?.answers.find((a) => a.question === b.question) ?? refuse(LOCAL);
      const put = (a: Answer) => {
        state.answers = {
          ...state.answers,
          [id]: [...(state.answers[id] ?? []).filter((x) => x.question !== a.question), a],
        };
      };
      put({ ...answer, head: c.head, answer: null });
      void wait(1500).then(() => {
        put({ ...answer, head: c.head });
        refresh();
      });
    } else if (verb === 'try') {
      const { [id]: _, ...others } = state.trials;
      state.trials =
        b.on === false ? others : { ...others, [id]: { before: 0, after: 0, until: Date.now() + 20 * 60_000 } };
    } else refuse(LOCAL);
  }

  return {
    watch(_project, show, lost) {
      watchers.add(show);
      ready.then(() => show(state), lost);
      return () => watchers.delete(show);
    },
    async post(path, body) {
      await act(path, (body ?? {}) as Record<string, unknown>);
      refresh();
    },
    async get(path) {
      await ready;
      const [, name, what, n] = /\/change\/([^/]+)\/(code|page)(?:\/(\d+))?$/.exec(path) ?? [];
      const v = version(decodeURIComponent(name))!;
      return what === 'code' ? { code: v.code } : v.pages[n];
    },
    trial(id, side) {
      const after = version(id)!.shop;
      const shop =
        side === 'before' ? rec.today : { page: after.page, quotes: { ...rec.today.quotes, ...after.quotes } };
      return shop.page.replace(
        /<html[^>]*>/,
        (tag) => `${tag}<script>(${shim})(${JSON.stringify(shop.quotes).replace(/</g, '\\u003c')})</script>`,
      );
    },
  };
}

/** How a quote is looked up. The recorder uses it too. */
export function quoteKey(b: {
  items: { sku: string; qty: number }[];
  country: string;
  postcode?: string;
  code?: string;
}): string {
  return [
    b.items[0].sku,
    b.items[0].qty,
    b.country,
    b.country === 'GB' ? (b.postcode ?? '').trim().toUpperCase() : '',
    b.code ?? '',
  ].join('|');
}

/** Runs inside the shop's page: answers its price requests with what the real shop replied when this was recorded. */
const shim = `function (quotes) {
  const key = ${'${quoteKey}'};
  window.fetch = async (url, init) => {
    const found = String(url).endsWith('/quote') && quotes[key(JSON.parse(init.body))];
    if (!found) {
      document.querySelector('output').textContent = 'Not in this recording. Try a quantity from 1 to 5, and for the UK no postcode, SW1A 1AA or IV2 3BW.';
      return new Promise(() => {});
    }
    return new Response(JSON.stringify(found[1]), { status: found[0], headers: { 'content-type': 'application/json' } });
  };
}`.replace('${quoteKey}', () => quoteKey.toString());

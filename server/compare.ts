import { changedWords, isPage, pageTitle } from './pages.ts';
import type { Reply } from './replay.ts';
import { facts, findRule, flatten, show, shower, type Show } from './rule.ts';
import type { Recorded } from './seed.ts';

export type Difference = {
  key: string;
  title: string;
  when: string | null;
  count: number;
  total: number;
  /** How many of `count` only read back something an affected request had saved. */
  echoes?: number;
  fields: { field: string; before: string; after: string }[];
  example: Recorded;
  broke: boolean;
  /** Worth stopping for: something crashed, vanished, or dropped to zero. */
  serious: boolean;
  /** What it adds up to, in money, over the affected requests. */
  impact: { field: string; change: string }[];
  /** Set when the difference is a page, so it can be shown side by side. */
  page: number | null;
  learned: boolean;
  /** Set when it is about a header, not the reply itself. */
  header?: true;
  /** How many of `count` are in another difference too. */
  overlap?: number;
  /** Set when only requests written for this change showed it: what the first of them tried. */
  aim?: string;
};

/** How many requests got a different reply, counting each once. */
export const affected = (differences: Difference[]) => differences.reduce((n, d) => n + d.count - (d.overlap ?? 0), 0);

/** Headers that differ between two runs of the same version, such as a request number. They say nothing about a change. */
export function volatile(was: Reply[], again: Reply[]): string[] {
  const names = was.flatMap((r, i) => {
    const a = r.headers ?? {},
      b = again[i].headers ?? {};
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((n) => a[n] !== b[n]);
  });
  return [...new Set(names)].map((n) => `header ${n}`);
}

/** Losing one of these removes a protection, or signs people out. */
const GUARDS = /^(content-security-policy|strict-transport-security|x-frame-options|x-content-type-options)$/;
const weaker = (name: string, before?: string, after?: string) =>
  before !== undefined &&
  (GUARDS.test(name)
    ? after === undefined
    : name.startsWith('set-cookie ') &&
      (after === undefined ||
        ['httponly', 'secure'].some(
          (r) => before.split('; ').includes(r) && !after.split('; ').includes(r) && after !== 'removed',
        )));

type Move = { path: string; before: string; after: string };
/** Puts lists that only changed order back in the old one, and notes the move. Otherwise one moved item looks like every field changing. */
export function align(a: unknown, b: unknown, path: string, moves: Move[]): unknown {
  if (Array.isArray(a) && Array.isArray(b)) {
    let now: unknown[] = b;
    const plain = (v: unknown) => v === null || typeof v !== 'object';
    const names = (list: unknown[], key: string | null) =>
      list.map((v) => JSON.stringify(key === null ? v : (v as Record<string, unknown>)[key]));
    const keys =
      a.length < 2 || a.length !== b.length
        ? []
        : [...a, ...b].every(plain)
          ? [null]
          : [...a, ...b].some(plain)
            ? []
            : Object.keys(a[0])
                .filter((k) => [...a, ...b].every((v) => k in v && plain(v[k])))
                .sort((x, y) => Number(y === 'id') - Number(x === 'id'));
    const key = keys.find((k) => {
      const [x, y] = [names(a, k), names(b, k)];
      return new Set(x).size === x.length && [...x].sort().join() === [...y].sort().join();
    });
    if (key !== undefined) {
      const [x, y] = [names(a, key), names(b, key)];
      if (x.join() !== y.join()) {
        const tell = (list: string[]) =>
          `${list
            .slice(0, 8)
            .map((v) => show(JSON.parse(v)))
            .join(', ')}${list.length > 8 ? ', …' : ''}`;
        moves.push({ path, before: tell(x), after: tell(y) });
        now = x.map((name) => b[y.indexOf(name)]);
      }
    }
    return now.map((v, i) => align(a[i], v, `${path}${path && '.'}${i}`, moves));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b))
    return Object.fromEntries(
      Object.entries(b).map(([k, v]) => [
        k,
        align((a as Record<string, unknown>)[k], v, `${path}${path && '.'}${k}`, moves),
      ]),
    );
  return b;
}

/** One value that differs between two replies. */
type Field = { field: string; before: string; after: string; appeared: boolean; gone: boolean; zero: boolean };
/** One request, with the reply of each version. */
type Pair = {
  request: Recorded;
  at: number;
  was: Reply;
  now: Reply;
  fields: Field[];
  /** It used to work, or fail differently, and now fails. */
  broke: boolean;
  /** Its reply differs, headers aside. */
  changed: boolean;
};
type Rules = { ignore: string[]; money: string[]; display: Show };

const last = (path: string) => path.split('.').at(-1)!;
const add = <K, V>(map: Map<K, V[]>, key: K, value: V) => map.set(key, [...(map.get(key) ?? []), value]);

/**
 * Finds what is different between the replies of two versions, and puts requests that differ in the same way together,
 * so that one cause is one thing to decide. Requests from `lessonsFrom` on come from problems found earlier.
 */
export function compare(
  requests: Recorded[],
  before: Reply[],
  after: Reply[],
  ignore: string[],
  money: string[] = [],
  ignoreText: string[] = [],
  lessonsFrom = requests.length,
): Difference[] {
  const rules: Rules = { ignore, money, display: shower(money) };
  const patterns = ignoreText.map((p) => new RegExp(p, 'g'));
  const settle = (r: Reply): Reply =>
    typeof r.body === 'string' ? { ...r, body: patterns.reduce((t, p) => t.replace(p, '…'), r.body) } : r;
  const pairs = requests.map((request, at) => pair(request, at, settle(before[at]), settle(after[at]), rules));
  return [...replyDifferences(pairs, rules, lessonsFrom), ...headerDifferences(pairs, rules, lessonsFrom)];
}

function pair(request: Recorded, at: number, was: Reply, reply: Reply, rules: Rules): Pair {
  const moves: Move[] = [];
  const body = align(was.body, reply.body, '', moves);
  const now = moves.length ? { ...reply, body } : reply;
  const broke = now.status !== was.status && (now.status >= 400 || now.status === 0);
  const fields = changedFields(was, now, moves, broke, rules);
  return { request, at, was, now, fields, broke, changed: fields.length > 0 || was.status !== now.status };
}

function changedFields(was: Reply, now: Reply, moves: Move[], broke: boolean, { ignore, display }: Rules): Field[] {
  const kept = (path: string) => !ignore.includes(last(path));
  const plain = { appeared: false, gone: false, zero: false };
  const moved = moves
    .filter((m) => kept(m.path))
    .map((m) => ({ field: `${m.path || 'list'} order`, before: m.before, after: m.after, ...plain }));

  const [a, b] = [flatten(was.body), flatten(now.body)];
  const values = [...new Set([...a.keys(), ...b.keys()])]
    .filter((f) => kept(f) && a.get(f) !== b.get(f))
    .map((field): Field => {
      let [x, y] = [a.get(field), b.get(field)];
      if (isPage(x) && isPage(y)) [x, y] = changedWords(x, y);
      let [before, after] = [display(x, field), display(y, field)];
      // 1 and "1" look the same otherwise.
      if (before === after && typeof x !== typeof y)
        [before, after] = [JSON.stringify(x) ?? before, JSON.stringify(y) ?? after];
      return { field, before, after, appeared: x === undefined, gone: y === undefined, zero: y === 0 };
    });

  const status = { field: 'reply status', before: String(was.status), after: String(now.status), ...plain };
  return [...moved, ...values, ...(was.status !== now.status && !broke ? [status] : [])];
}

const droppedToZero = (p: Pair) => p.fields.filter((f) => f.zero && !f.appeared).map((f) => f.field);

/** Two requests with the same shape changed in the same way. */
function shape(p: Pair): string {
  if (p.broke) return `${p.request.method} ${p.request.path.replace(/\/\d+$/, '/:id')} broke ${p.now.status}`;
  // Dropping to zero is kept apart from an ordinary change: it usually means a step was skipped.
  const dropped = droppedToZero(p);
  if (dropped.length) return dropped.map((f) => `${f}=0`).join(',');
  const how = (f: Field) => {
    if (f.appeared) return '+';
    if (f.gone) return '-';
    if (f.field === 'page') return `:${f.before.replace(/[\d.,]+/g, '#')}`;
    return f.field === 'reply status' ? `:${f.before}>${f.after}` : '';
  };
  return p.fields
    .map((f) => f.field + how(f))
    .sort()
    .join(',');
}

function replyDifferences(pairs: Pair[], rules: Rules, lessonsFrom: number): Difference[] {
  const groups = new Map<string, Pair[]>();
  // Reading back something saved by an earlier request that already differs is an echo, not a new difference.
  const saved = new Map<string, string>(),
    echoes = new Map<string, number>();
  for (const p of pairs.filter((p) => p.changed)) {
    const key = shape(p),
      { method, path } = p.request;
    const id = (p.now.body as { id?: unknown } | null)?.id;
    if (method === 'POST' && id !== undefined) saved.set(`${path}/${id}`, key);
    const source = method === 'GET' && !p.broke ? saved.get(path) : undefined;
    if (source) echoes.set(source, (echoes.get(source) ?? 0) + 1);
    else add(groups, key, p);
  }

  const found = [...groups].map(([key, hits]): Difference => {
    const [first] = hits,
      echoed = echoes.get(key);
    const fields = first.fields.map(({ field, before, after }) => ({ field, before, after }));
    const status = { field: 'status', before: String(first.was.status), after: String(first.now.status) };
    return {
      key,
      title: replyTitle(first),
      when: whenItHappens(hits, pairs, rules.display),
      count: hits.length + (echoed ?? 0),
      ...(echoed && { echoes: echoed }),
      total: pairs.length,
      fields: first.broke ? [status] : fields,
      example: first.request,
      broke: first.broke,
      serious: first.broke || droppedToZero(first).length > 0 || fields.some((f) => f.after === '(not there)'),
      impact: first.broke ? [] : impact(hits, rules),
      page: !first.broke && isPage(first.was.body) && isPage(first.now.body) ? first.at : null,
      learned: hits.some((h) => h.at >= lessonsFrom),
    };
  });
  const zero = (d: Difference) => Number(d.key.includes('=0'));
  return found.sort((a, b) => Number(b.broke) - Number(a.broke) || zero(b) - zero(a) || a.count - b.count);
}

function replyTitle(p: Pair): string {
  if (p.broke)
    return p.now.status >= 500 || p.now.status === 0
      ? 'Requests now fail with a server error'
      : 'Requests are now refused';
  const zero = droppedToZero(p);
  if (zero.length) return `${zero.join(' and ')} drops to zero`;
  const added = p.fields.filter((f) => f.before === '(not there)').map((f) => f.field);
  if (added.length) return `${added.join(' and ')} is new, and changes the result`;
  const page = p.fields.find((f) => f.field === 'page');
  return page ? pageTitle(page) : `${p.fields.map((f) => f.field).join(', ')} changed`;
}

/** Judges the rule against requests of the same kind that did not change at all. */
function whenItHappens(hits: Pair[], pairs: Pair[], display: Show): string | null {
  const kind = ({ request, was }: Pair) => {
    const names = [...flatten(was.body).keys()].filter((k) => k !== 'id');
    return `${request.method} ${typeof request.body} ${names.join()}`;
  };
  const same = kind(hits[0]);
  const known = (p: Pair) => facts(p.request, p.was);
  return findRule(hits.map(known), pairs.filter((p) => !p.changed && kind(p) === same).map(known), display);
}

/** What a difference adds up to in money. */
function impact(hits: Pair[], { money, display }: Rules): Difference['impact'] {
  const sum = (field: string, side: 'was' | 'now') =>
    hits.reduce((n, h) => n + (Number(flatten(h[side].body).get(field)) || 0), 0);
  return money.flatMap((field) => {
    const change = sum(field, 'now') - sum(field, 'was');
    return change ? [{ field, change: `${display(Math.abs(change), field)} ${change < 0 ? 'less' : 'more'}` }] : [];
  });
}

type HeaderChange = { name: string; way: 'new' | 'missing' | 'changed'; hits: Pair[] };
const SIGN = { new: '+', missing: '-', changed: '' };

/** A header is its own difference, apart from the reply it came with. */
function headerDifferences(pairs: Pair[], { ignore }: Rules, lessonsFrom: number): Difference[] {
  const changes = new Map<string, HeaderChange>();
  for (const p of pairs) {
    const [a, b] = [p.was.headers, p.now.headers];
    if (!a || !b) continue;
    // An error page is expected to have other headers than the page it replaced.
    if (p.broke && (p.was.status < 400 || p.now.status >= 500)) continue;
    for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (a[name] === b[name] || ignore.includes(`header ${name}`)) continue;
      const way = a[name] === undefined ? 'new' : b[name] === undefined ? 'missing' : 'changed',
        key = `header ${name}${SIGN[way]}`;
      changes.set(key, { name, way, hits: [...(changes.get(key)?.hits ?? []), p] });
    }
  }

  const serious = ({ name, hits }: HeaderChange) =>
    hits.some((h) => weaker(name, h.was.headers![name], h.now.headers![name]));
  // Headers that changed on exactly the same requests almost always have one cause, so they are one thing to decide.
  const together = new Map<string, HeaderChange[]>();
  for (const [key, change] of changes) {
    const alone = change.name.startsWith('set-cookie ') || serious(change);
    add(together, alone ? key : change.hits.map((h) => h.at).join(), change);
  }

  const counted = new Set<Pair>();
  const key = (c: HeaderChange) => `header ${c.name}${SIGN[c.way]}`;
  return [...together.values()]
    .map((group): Difference => {
      const all = [...group].sort((a, b) => (key(a) < key(b) ? -1 : 1)),
        { hits } = all[0],
        [first] = hits;
      const overlap = hits.filter((h) => h.changed || counted.has(h)).length;
      hits.forEach((h) => counted.add(h));
      return {
        key: all.map(key).join(),
        title: headerTitle(all),
        when: null,
        header: true,
        count: hits.length,
        ...(overlap && { overlap }),
        total: pairs.length,
        fields: all.map(({ name }) => ({
          field: `header ${name}`,
          before: show(first.was.headers![name]),
          after: show(first.now.headers![name]),
        })),
        example: first.request,
        broke: false,
        serious: all.some(serious),
        impact: [],
        page: null,
        learned: hits.some((h) => h.at >= lessonsFrom),
      };
    })
    .sort((a, b) => Number(b.serious) - Number(a.serious) || a.count - b.count);
}

function headerTitle(changes: HeaderChange[]): string {
  const many = changes.length > 1,
    ways = new Set(changes.map((c) => c.way)),
    way = ways.size > 1 ? 'changed' : changes[0].way;
  const names = changes.map((c) => c.name).join(', ');
  return `Header${many ? 's' : ''} ${names} ${way === 'changed' ? way : `${many ? 'are' : 'is'} ${way}`}`;
}

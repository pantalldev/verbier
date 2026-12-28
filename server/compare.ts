import { parse, visitors } from './cookies.ts';
import type { Recorded } from './seed.ts';

export type Reply = { status: number; body: unknown; headers?: Record<string, string> };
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

// These follow the clock, the connection or the content, which is compared anyway.
const PASSING = new Set([
  'date',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-length',
  'age',
  'expires',
  'server-timing',
  'x-response-time',
]);
const PRESENT = new Set(['etag', 'last-modified']);

/** JSON is always UTF-8, so saying so changes nothing. */
const kind = (type: string) => {
  const [what, ...rest] = type
    .toLowerCase()
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  return [what, ...rest.filter((r) => !(r === 'charset=utf-8' && /[/+]json$/.test(what ?? '')))].join('; ');
};

/** The headers worth comparing. A cookie's value is a secret and always new, so only its name and rules are kept. */
export function told(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of headers)
    if (name !== 'set-cookie' && !PASSING.has(name))
      out[name] = PRESENT.has(name) ? 'set' : name === 'content-type' ? kind(value) : value;
  for (const c of headers.getSetCookie().map(parse)) out[`set-cookie ${c.name}`] = c.gone ? 'removed' : c.rules;
  return out;
}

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

export async function replay(target: number | string, requests: Recorded[]): Promise<Reply[]> {
  const base = typeof target === 'string' ? target : `http://127.0.0.1:${target}`;
  const replies: Reply[] = [],
    people = visitors();
  for (const { method, path, body, headers, settle } of requests) {
    try {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: people.send(headers),
        redirect: 'manual',
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
      people.receive(headers, res.headers.getSetCookie());
      const text = await res.text();
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        /* a page, not data */
      }
      if (res.status >= 300 && res.status < 400) parsed = { goesTo: res.headers.get('location') };
      replies.push({ status: res.status, body: parsed, headers: told(res.headers) });
      for (let i = 0; settle && i < 200; i++) {
        const page = await fetch(`${base}${settle.path}`, { signal: AbortSignal.timeout(5000) }).then((r) => r.text());
        if (!page.includes(settle.gone)) break;
        await new Promise((r) => setTimeout(r, 50));
      }
    } catch {
      replies.push({ status: 0, body: 'no answer' });
    }
  }
  return replies;
}

type Flat = Map<string, unknown>;
function flatten(value: unknown, path = '', out: Flat = new Map()): Flat {
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) flatten(v, path ? `${path}.${k}` : k, out);
  } else out.set(path || 'page', value);
  return out;
}

type Show = (v: unknown, field: string) => string;
const shower =
  (money: string[]): Show =>
  (v, field) =>
    typeof v === 'number' && money.includes(field.split('.').at(-1)!)
      ? (v / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
      : show(v);
const show = (v: unknown) => (v === undefined ? '(not there)' : typeof v === 'string' ? v : JSON.stringify(v));

const isPage = (v: unknown): v is string => typeof v === 'string' && /<(!doctype|html|body|title)/i.test(v);
const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': ' ',
};

/** The words a person would see on a page, one piece per line. */
export const words = (html: string) =>
  html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (e) => ENTITIES[e])
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

/** Names a page difference after the first thing that visibly changed. */
function pageTitle({ before, after }: { before: string; after: string }): string {
  const first = (t: string) => t.split('\n')[0];
  const [a, b] = [first(before), first(after)];
  if (a.length > 60 || b.length > 60 || a === 'Same words')
    return after.includes('different order')
      ? 'The page is in a different order'
      : after.includes('when used')
        ? 'The page does something different when used'
        : 'The page looks different';
  if (a === '(nothing)') return `“${b}” was added to the page`;
  if (b === '(nothing)') return `“${a}” is gone from the page`;
  return `“${a}” is now “${b}”`;
}

/** For a page, only the words that changed. */
function changedWords(a: string, b: string): [string, string] {
  const x = words(a),
    y = words(b);
  const only = (p: string[], q: string[]) => p.filter((l) => !q.includes(l)).join('\n');
  const [before, after] = [only(x, y), only(y, x)];
  const SCRIPT = /<script[\s\S]*?<\/script>/gi,
    still = (html: string) => html.replace(SCRIPT, '');
  const shared = (p: string[], q: string[]) => p.filter((l) => q.includes(l)).join('\n');
  const moved =
    x.length === y.length || before || after
      ? shared(x, y) !== shared(y, x) &&
        [...shared(x, y).split('\n')].sort().join() === [...shared(y, x).split('\n')].sort().join()
      : false;
  const acts = JSON.stringify(a.match(SCRIPT)) !== JSON.stringify(b.match(SCRIPT));
  if (before || after)
    return [
      before || '(nothing)',
      `${after || '(nothing)'}${moved ? '\n(The rest is in a different order)' : ''}${acts ? '\n(What the page does when used changed too)' : ''}`,
    ];
  if (moved) return ['Same words', 'Same words, in a different order'];
  return [
    'Same words',
    acts && still(a) === still(b)
      ? 'Same words, but what the page does when used changed'
      : 'Same words, but the layout or styling changed',
  ];
}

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

const facts = (req: Recorded, before: Reply): Flat => {
  const all = flatten(before.body, 'result');
  for (const [k, v] of flatten(req.body ?? {}, 'request')) all.set(k, v);
  return all;
};

const plain = (field: string) => field.replace(/^(request|result)\./, '').replace(/^items\.0\./, 'item ');

/** Looks for one simple rule that is true for every affected request and false for every unchanged one. */
export function findRule(hit: Flat[], miss: Flat[], display: Show = show): string | null {
  const one = simpleRule(hit, miss, display);
  if (one || hit.length < 5) return one;
  // Two conditions fit by luck more easily than one, so they need more cases on both sides,
  // and of those that fit, the one that rules out the most unchanged requests is named.
  let best: { rule: string; ruledOut: number } | null = null;
  for (const [field, value] of hit[0]) {
    if (typeof value !== 'string' || value.length > 60 || !hit.every((f) => f.get(field) === value)) continue;
    const rest = miss.filter((f) => f.get(field) === value);
    if (rest.length === miss.length || rest.length < 5 || rest.length <= (best?.ruledOut ?? 0)) continue;
    const other = simpleRule(hit, rest, display) ?? rangeRule(hit, rest, display);
    if (other) best = { rule: `${plain(field)} is ${show(value)} and ${other}`, ruledOut: rest.length };
  }
  return best?.rule ?? null;
}

function rangeRule(hit: Flat[], miss: Flat[], display: Show): string | null {
  for (const field of hit[0].keys()) {
    if (field === 'result.id') continue;
    const inside = hit.map((f) => f.get(field)),
      outside = miss.map((f) => f.get(field));
    if (![...inside, ...outside].every((v) => typeof v === 'number')) continue;
    const low = Math.min(...(inside as number[])),
      high = Math.max(...(inside as number[]));
    if (outside.some((v) => (v as number) >= low && (v as number) <= high)) continue;
    return low === high
      ? `${plain(field)} is ${display(low, field)}`
      : `${plain(field)} is from ${display(low, field)} to ${display(high, field)}`;
  }
  return null;
}

function simpleRule(hit: Flat[], miss: Flat[], display: Show): string | null {
  if (hit.length < 2 || miss.length < 2) return null;
  for (const field of hit[0].keys()) {
    if (field === 'result.id') continue;
    const inside = hit.map((f) => f.get(field)),
      outside = miss.map((f) => f.get(field));
    if (inside.some((v) => v === undefined)) continue;
    if (![...inside, ...outside].every((v) => v === undefined || typeof v === 'number')) {
      if (inside.every((v) => v === inside[0]) && !outside.includes(inside[0]) && String(inside[0]).length <= 60)
        return `${plain(field)} is ${show(inside[0])}`;
      continue;
    }
    const others = outside.filter((v) => v !== undefined) as number[],
      nums = inside as number[];
    if (!others.length) continue;
    const low = Math.min(...nums),
      high = Math.max(...nums);
    if (low > Math.max(...others)) return `${plain(field)} is ${display(low, field)} or more`;
    if (high < Math.min(...others)) return `${plain(field)} is ${display(high, field)} or less`;
  }
  return null;
}

export function compare(
  requests: Recorded[],
  before: Reply[],
  after: Reply[],
  ignore: string[],
  money: string[] = [],
  ignoreText: string[] = [],
  lessonsFrom = requests.length,
): Difference[] {
  const patterns = ignoreText.map((p) => new RegExp(p, 'g'));
  const settle = (r: Reply): Reply =>
    typeof r.body === 'string' ? { ...r, body: patterns.reduce((t, p) => t.replace(p, '…'), r.body) } : r;
  before = before.map(settle);
  after = after.map(settle);
  const display = shower(money);
  const moves = new Map<number, Move[]>();
  after = after.map((r, i) => {
    const found: Move[] = [],
      body = align(before[i].body, r.body, '', found);
    if (found.length) moves.set(i, found);
    return found.length ? { ...r, body } : r;
  });
  const groups = new Map<string, number[]>();
  const fieldsOf = (i: number) => {
    const a = flatten(before[i].body),
      b = flatten(after[i].body);
    const names = [...new Set([...a.keys(), ...b.keys()])].filter((f) => !ignore.includes(f.split('.').at(-1)!));
    const moved = (moves.get(i) ?? [])
      .filter((m) => !ignore.includes(m.path.split('.').at(-1)!))
      .map((m) => ({
        field: `${m.path || 'list'} order`,
        before: m.before,
        after: m.after,
        appeared: false,
        gone: false,
        zero: false,
      }));
    const [x, y] = [before[i].status, after[i].status];
    const status =
      x !== y && !broke(i)
        ? [{ field: 'reply status', before: String(x), after: String(y), appeared: false, gone: false, zero: false }]
        : [];
    return [
      ...moved,
      ...names
        .filter((f) => a.get(f) !== b.get(f))
        .map((field) => {
          let x = a.get(field),
            y = b.get(field);
          if (isPage(x) && isPage(y)) [x, y] = changedWords(x, y);
          let [was, now] = [display(x, field), display(y, field)];
          if (was === now && typeof x !== typeof y) [was, now] = [JSON.stringify(x) ?? was, JSON.stringify(y) ?? now]; // 1 and "1" look the same otherwise
          return { field, before: was, after: now, appeared: x === undefined, gone: y === undefined, zero: y === 0 };
        }),
      ...status,
    ];
  };
  const broke = (i: number) =>
    after[i].status !== before[i].status && (after[i].status >= 400 || after[i].status === 0);
  /** Reading back something saved by an earlier request that already differs is an echo, not a new difference. */
  const saved = new Map<string, string>();
  const echoes = new Map<string, number>();
  requests.forEach((req, i) => {
    const changed = fieldsOf(i);
    if (!changed.length && before[i].status === after[i].status) return;
    // Dropping to zero is kept apart from an ordinary change: it usually means a step was skipped.
    const dropped = changed.filter((c) => c.zero && !c.appeared).map((c) => `${c.field}=0`);
    const shape = dropped.length
      ? dropped.join(',')
      : changed
          .map(
            (c) =>
              c.field +
              (c.appeared
                ? '+'
                : c.gone
                  ? '-'
                  : c.field === 'page'
                    ? `:${c.before.replace(/[\d.,]+/g, '#')}`
                    : c.field === 'reply status'
                      ? `:${c.before}>${c.after}`
                      : ''),
          )
          .sort()
          .join(',');
    const route = `${req.method} ${req.path.replace(/\/\d+$/, '/:id')}`;
    const key = broke(i) ? `${route} broke ${after[i].status}` : `${shape}`;
    const id = (after[i].body as { id?: unknown } | null)?.id;
    if (req.method === 'POST' && id !== undefined) saved.set(`${req.path}/${id}`, key);
    const source = req.method === 'GET' && !broke(i) ? saved.get(req.path) : undefined;
    if (source) return void echoes.set(source, (echoes.get(source) ?? 0) + 1);
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  const touched = new Set(
    requests.map((_, i) => i).filter((i) => fieldsOf(i).length || before[i].status !== after[i].status),
  );
  // A header is its own difference. An error page is expected to have other headers than the page it replaced.
  const headers = new Map<string, number[]>();
  requests.forEach((_, i) => {
    const a = before[i].headers,
      b = after[i].headers;
    if (!a || !b || (broke(i) && (before[i].status < 400 || after[i].status >= 500))) return;
    for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (a[name] === b[name] || ignore.includes(`header ${name}`)) continue;
      const key = `header ${name}${a[name] === undefined ? '+' : b[name] === undefined ? '-' : ''}`;
      headers.set(key, [...(headers.get(key) ?? []), i]);
    }
  });
  const only = new Set<number>();
  const named = (key: string) => key.slice(7).replace(/[+-]$/, '');
  const serious = (key: string, hits: number[]) =>
    hits.some((h) => weaker(named(key), before[h].headers![named(key)], after[h].headers![named(key)]));
  // Headers that changed on exactly the same requests almost always have one cause, so they are one thing to decide.
  const together = new Map<string, { keys: string[]; hits: number[] }>();
  for (const [key, hits] of headers) {
    const alone = named(key).startsWith('set-cookie ') || serious(key, hits),
      set = alone ? key : hits.join();
    together.set(set, { keys: [...(together.get(set)?.keys ?? []), key].sort(), hits });
  }
  const about = [...together.values()]
    .map(({ keys, hits }): Difference => {
      const i = hits[0],
        fields = keys.map((k) => ({
          field: `header ${named(k)}`,
          before: show(before[i].headers![named(k)]),
          after: show(after[i].headers![named(k)]),
        }));
      const ways = new Set(keys.map((k) => (k.endsWith('+') ? 'new' : k.endsWith('-') ? 'missing' : 'changed'))),
        way = ways.size > 1 ? 'changed' : [...ways][0];
      const again = hits.filter((h) => touched.has(h) || only.has(h)).length;
      hits.forEach((h) => only.add(h));
      return {
        key: keys.join(),
        title: `Header${keys.length > 1 ? 's' : ''} ${keys.map(named).join(', ')} ${way === 'changed' ? way : `${keys.length > 1 ? 'are' : 'is'} ${way}`}`,
        when: null,
        header: true,
        count: hits.length,
        ...(again && { overlap: again }),
        total: requests.length,
        fields,
        example: requests[i],
        broke: false,
        serious: keys.some((k) => serious(k, hits)),
        impact: [],
        page: null,
        learned: hits.some((h) => h >= lessonsFrom),
      };
    })
    .sort((a, b) => Number(b.serious) - Number(a.serious) || a.count - b.count);
  return [...groups]
    .map(([key, hits]): Difference => {
      const i = hits[0];
      const fields = fieldsOf(i).map(({ field, before, after }) => ({ field, before, after }));
      const failed = broke(i);
      const zero = fieldsOf(i)
        .filter((f) => f.zero && !f.appeared)
        .map((f) => f.field);
      const added = fields.filter((f) => f.before === '(not there)').map((f) => f.field);
      const title = failed
        ? after[i].status >= 500 || after[i].status === 0
          ? 'Requests now fail with a server error'
          : 'Requests are now refused'
        : zero.length
          ? `${zero.join(' and ')} drops to zero`
          : added.length
            ? `${added.join(' and ')} is new, and changes the result`
            : fields.some((f) => f.field === 'page')
              ? pageTitle(fields.find((f) => f.field === 'page')!)
              : `${fields.map((f) => f.field).join(', ')} changed`;
      // Judge the rule against requests of the same kind that did not change at all.
      const kind = (n: number) =>
        `${requests[n].method} ${typeof requests[n].body} ${[...flatten(before[n].body).keys()].filter((k) => k !== 'id').join()}`;
      const miss = requests.map((_, n) => n).filter((n) => kind(n) === kind(i) && !touched.has(n));
      const impact = failed
        ? []
        : money.flatMap((field) => {
            const sum = (replies: Reply[]) =>
              hits.reduce((n, h) => n + (Number(flatten(replies[h].body).get(field)) || 0), 0);
            const change = sum(after) - sum(before);
            return change
              ? [{ field, change: `${display(Math.abs(change), field)} ${change < 0 ? 'less' : 'more'}` }]
              : [];
          });
      const gone = fields.some((f) => f.after === '(not there)');
      return {
        serious: failed || zero.length > 0 || gone,
        impact,
        learned: hits.some((h) => h >= lessonsFrom),
        page: !failed && isPage(before[i].body) && isPage(after[i].body) ? i : null,
        key,
        title,
        when: findRule(
          hits.map((n) => facts(requests[n], before[n])),
          miss.map((n) => facts(requests[n], before[n])),
          display,
        ),
        count: hits.length + (echoes.get(key) ?? 0),
        ...(echoes.has(key) && { echoes: echoes.get(key) }),
        total: requests.length,
        fields: failed
          ? [{ field: 'status', before: String(before[i].status), after: String(after[i].status) }]
          : fields,
        example: requests[i],
        broke: failed,
      };
    })
    .sort(
      (a, b) =>
        Number(b.broke) - Number(a.broke) ||
        Number(b.key.includes('=0')) - Number(a.key.includes('=0')) ||
        a.count - b.count,
    )
    .concat(about);
}

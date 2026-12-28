import type { Difference } from '../../server/compare.ts';
import { weighty } from '../../server/gates.ts';
import type { Item } from './live.ts';

const NONE = ['(not there)', '(nothing)'];
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "items.0.unitPrice" reads as "items unit price". */
export const label = (field: string) =>
  field
    .split('.')
    .filter((p) => !/^\d+$/.test(p))
    .map((p) =>
      p
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replaceAll('_', ' ')
        .toLowerCase(),
    )
    .join(' ') || 'reply';
const HEADERS: [RegExp, string][] = [
  [/^set-cookie /, 'What the browser is told to remember, such as staying signed in.'],
  [/^vary$/, 'Tells browsers and caches when a saved copy can’t be reused.'],
  [/^(cache-control|etag|last-modified)$/, 'Decides how long browsers keep a saved copy.'],
  [/^access-control-/, 'Decides which other websites may use this.'],
  [
    /^(content-security-policy|strict-transport-security|x-frame-options|x-content-type-options)/,
    'A protection browsers apply for visitors.',
  ],
  [/^content-type$/, 'Tells browsers what kind of file this is.'],
];
/** What a header is for. Most people have never seen one. */
export const purpose = (field: string) =>
  HEADERS.find(([name]) => name.test(field.slice(7)))?.[1] ??
  'Extra information sent along with the reply. Visitors don’t see it, but other programs may use it.';
export const headerName = (field: string) => field.slice(7).replace(/^set-cookie (.*)$/, 'cookie “$1”');

const NAMES: Record<string, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No content',
  301: 'Moved',
  302: 'Sent elsewhere',
  303: 'Sent elsewhere',
  304: 'Not changed',
  307: 'Sent elsewhere',
  308: 'Moved',
};
/** What a web status code means to someone who has never seen one. */
export const outcome = (code: string, named = false) =>
  code === '0'
    ? 'No answer'
    : `${Number(code) >= 500 ? 'Crashes' : code === '404' ? 'Not found' : Number(code) >= 400 ? 'Refused' : (named && NAMES[code]) || 'Works'} (${code})`;
const labels = (d: Difference, keep: (f: Difference['fields'][number]) => boolean) => [
  ...new Set(
    d.fields
      .filter((f) => f.field !== 'reply status')
      .filter(keep)
      .map((f) => label(f.field)),
  ),
];
const some = (names: string[]) =>
  names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : list(names);
const zero = (v: string) => /^\D?0(\.0+)?$/.test(v);

/** What a customer would notice, in one line. Worked out from the replies, not written by an AI. */
export function headline(d: Difference): string {
  if (d.broke && Number(d.fields[0].before) >= 400)
    return Number(d.fields[0].after) >= 500 || d.fields[0].after === '0'
      ? 'Something that is refused today would crash'
      : 'Something is refused for a different reason';
  if (d.broke)
    return Number(d.fields[0].after) >= 500 || d.fields[0].after === '0'
      ? 'Something that works today would crash'
      : 'Something that works today would be refused';
  if (d.header) {
    const [f] = d.fields,
      name = headerName(f.field);
    if (f.field.startsWith('header set-cookie '))
      return f.before === '(not there)'
        ? `It sets a new ${name}`
        : f.after === '(not there)'
          ? `The ${name} is no longer set`
          : f.after === 'removed'
            ? `The ${name} is deleted`
            : `The rules for the ${name} change`;
    const n = d.fields.length,
      all = (side: 'before' | 'after') => d.fields.every((x) => x[side] === '(not there)');
    const [what, be, change] =
      n > 1 ? [`${n} behind-the-scenes details`, 'are', 'change'] : ['A behind-the-scenes detail', 'is', 'changes'];
    return `${what} ${all('before') ? `${be} new` : all('after') ? `${be} missing` : change}: ${some(d.fields.map((x) => headerName(x.field)))}`;
  }
  const status = d.fields.find((f) => f.field === 'reply status');
  if (status && Number(status.before) >= 400) return 'Something that is refused today would work';
  if (status && d.fields.length === 1)
    return `It answers “${outcome(status.after, true)}” instead of “${outcome(status.before, true)}”`;
  const page = d.fields.find((f) => f.field === 'page');
  if (page) {
    const [a, b] = [page.before.split('\n')[0], page.after.split('\n')[0]];
    if (page.before === 'Same words')
      return page.after.includes('different order')
        ? 'The page says the same things in a different order'
        : page.after.includes('when used')
          ? 'The page does something different when someone uses it'
          : 'The page looks different, with the same words';
    if (a.length > 70 || b.length > 70) return 'The wording on the page changes';
    return a === '(nothing)'
      ? `The page also says “${b}”`
      : b === '(nothing)'
        ? `The page no longer says “${a}”`
        : `The page says “${b}” instead of “${a}”`;
  }
  const order = d.fields.find((f) => f.field.endsWith(' order') && f.field !== 'order');
  if (order) {
    const what = label(order.field.slice(0, -6)),
      rest = labels(d, (f) => !f.field.endsWith(' order'));
    return `The ${what} ${what.endsWith('s') ? 'come' : 'comes'} in a different order${rest.length ? `, and ${some(rest)} ${rest.length > 1 ? 'change' : 'changes'}` : ''}`;
  }
  const dropped = labels(d, (f) => zero(f.after) && !NONE.includes(f.before));
  if (dropped.length)
    return `${upper(some(dropped))} ${dropped.length > 1 ? 'become' : 'becomes'} ${d.fields.find((f) => zero(f.after))!.after}`;
  const gone = labels(d, (f) => NONE.includes(f.after)),
    added = labels(d, (f) => NONE.includes(f.before));
  if (gone.length) return `${upper(some(gone))} ${gone.length > 1 ? 'are' : 'is'} missing`;
  if (added.length) return `${upper(some(added))} ${added.length > 1 ? 'are' : 'is'} new`;
  const names = labels(d, () => true);
  if (names.length === 1 && d.fields[0].before.length + d.fields[0].after.length < 40)
    return `${upper(names[0])} goes from ${d.fields[0].before} to ${d.fields[0].after}`;
  // Only say up or down when every amount that moved went the same way.
  const ways = new Set(d.impact.map((i) => i.change.split(' ').at(-1)));
  const way =
    d.impact.length === names.length && ways.size === 1
      ? ways.has('more')
        ? ['go up', 'goes up']
        : ['go down', 'goes down']
      : ['change', 'changes'];
  return `${upper(some(names))} ${way[names.length > 1 ? 0 : 1]}`;
}

/** When it happens and what it adds up to. */
export function reach(d: Difference): string {
  const n = d.count - (d.echoes ?? 0),
    also = d.echoes ? `, and ${d.echoes} more that read ${d.echoes === 1 ? 'one' : 'them'} back` : '';
  const when = d.when
    ? `Only seen when ${d.when}: ${n} of ${d.total} test requests${also}.`
    : `Seen in ${n} of ${d.total} test requests${also}.`;
  return d.impact.length
    ? `${when} Added up, that is ${list(d.impact.map((i) => `${i.change} ${label(i.field)}`))}.`
    : when;
}

/** The code review in a few words, for the list. */
export function reviewed(c: Item): [string, 'good' | 'warn' | 'bad' | ''] {
  const r = c.review;
  if (!r || !c.report) return ['', ''];
  if (r.state !== 'done') return r.state === 'failed' ? ['Didn’t finish', 'warn'] : ['Running', ''];
  if (r.skipped) return ['Not needed', ''];
  const risky = r.findings.filter(weighty),
    open = risky.filter((f) => c.decisions[f.key]?.verdict !== 'expected').length;
  return risky.length ? [open ? `${open} serious` : 'Accepted', open ? 'bad' : ''] : ['Nothing serious', ''];
}

export type Line = { ask: string; answer: string; tone: 'good' | 'warn' | 'bad' | ''; why?: string };
/** The questions someone would ask before releasing, answered from the checks. */
export function answers(c: Item): Line[] {
  const r = c.report;
  if (!r) return [];
  const serious = r.differences.filter((d) => d.serious).length,
    crash = r.differences.some((d) => d.broke);
  const missing = [...new Set(c.blockers.flatMap((b) => b.settings ?? []))];
  const [review, tone] = reviewed(c),
    risky = c.review?.findings.filter(weighty) ?? [];
  const out: Line[] = [
    c.review?.state !== 'done'
      ? {
          ask: 'Is the code safe?',
          answer: 'Not known',
          tone: 'warn',
          why: c.review?.state === 'failed' ? 'The code review didn’t finish.' : 'Claude is still reading it.',
        }
      : {
          ask: 'Is the code safe?',
          answer: review,
          tone: risky.length ? tone || 'warn' : 'good',
          why: c.review.skipped
            ? 'Only wording changed.'
            : risky.length
              ? `${risky[0].title}.${risky.length > 1 ? ` And ${risky.length - 1} more.` : ''}`
              : 'Claude read the change and the code around it for security, privacy, saved data, reliability, speed and completeness.',
        },
    r.differences.length
      ? {
          ask: 'What would customers notice?',
          answer: count(r.differences.length, 'difference'),
          tone: serious ? 'bad' : '',
          why: `${r.replayed - r.same} of ${r.replayed} test requests got a different reply.${serious ? ` ${serious === 1 ? 'One is' : `${serious} are`} critical.` : ''}`,
        }
      : {
          ask: 'What would customers notice?',
          answer: 'Nothing',
          tone: 'good',
          why: `All ${r.replayed} test requests got the same reply as today.`,
        },
    crash
      ? {
          ask: 'Does it work?',
          answer: 'Not always',
          tone: 'bad',
          why: 'Its own tests pass, but some requests that work today fail.',
        }
      : r.testsEdited.length
        ? {
            ask: 'Does it work?',
            answer: 'Probably',
            tone: 'warn',
            why: 'Its tests pass, but it changed some of them itself, so that proves less.',
          }
        : {
            ask: 'Does it work?',
            answer: 'Yes',
            tone: 'good',
            why:
              c.steps[1]?.note === 'None'
                ? 'It starts, and nothing that works today fails. It has no tests of its own that can run here.'
                : 'It starts, passes its own tests, and nothing that works today fails.',
          },
    r.undo.safe
      ? {
          ask: 'Can it be undone?',
          answer: 'Yes',
          tone: 'good',
          why: 'Today’s version still works on data this one has saved.',
        }
      : { ask: 'Can it be undone?', answer: 'No', tone: 'bad', why: r.undo.note },
    missing.length
      ? { ask: 'Is anything missing?', answer: 'Yes', tone: 'bad', why: `It needs ${list(missing)}.` }
      : {
          ask: 'Is anything missing?',
          answer: 'No',
          tone: 'good',
          why: 'Staging and production have every setting it needs.',
        },
    !r.measured
      ? {
          ask: 'Was all of the new code tried?',
          answer: 'Not known',
          tone: 'warn',
          why: 'The app closed before it could report that.',
        }
      : r.untested.length
        ? {
            ask: 'Was all of the new code tried?',
            answer: 'Not all',
            tone: 'warn',
            why: `${r.untested.length} of ${count(r.changedLines, 'new or changed line')} never ran, so nobody has seen ${r.untested.length === 1 ? 'it' : 'them'} work.`,
          }
        : {
            ask: 'Was all of the new code tried?',
            answer: 'Yes',
            tone: 'good',
            why: r.changedLines
              ? `${r.changedLines === 1 ? 'The one new or changed line' : `All ${r.changedLines} new or changed lines`} ran during the comparison.`
              : 'No running code changed.',
          },
  ];
  out.push(
    r.aimed
      ? {
          ask: 'Were its edges tested?',
          answer: 'Yes',
          tone: 'good',
          why: `Claude read the change and wrote ${count(r.aimed, 'request')} for it, and Verbier replayed ${r.aimed === 1 ? 'it' : 'them'} on both versions.${r.differences.some((d) => d.aim) ? ' They found something the usual ones didn’t.' : ''}`,
        }
      : {
          ask: 'Were its edges tested?',
          answer: 'Not yet',
          tone: 'warn',
          why: 'Only the usual requests ran. Nothing was written for this change in particular.',
        },
  );
  if (r.careful.length)
    out.push({
      ask: 'Does it touch anything sensitive?',
      answer: 'Yes',
      tone: 'warn',
      why: `It changes ${count(r.careful.length, 'file')} marked as sensitive, such as prices or saved data.`,
    });
  return out;
}

export const effect = (c: Item): string => {
  const d = c.report?.differences;
  if (!d) return '';
  return d.length
    ? `${headline(d.find((x) => x.serious) ?? d[0])}${d.length > 1 ? `, and ${d.length - 1} more` : ''}`
    : 'Nothing customers would notice';
};

/** A request body as a short list of names and values instead of code. */
export function sent(body: unknown): [string, string][] {
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return [['text', String(body).slice(0, 200)]];
    }
  }
  if (body === null || typeof body !== 'object') return [];
  return Object.entries(body)
    .flatMap(([k, v]): [string, string][] =>
      v !== null && typeof v === 'object'
        ? Array.isArray(v)
          ? v.map((x, i): [string, string] => [
              `${label(k)}${v.length > 1 ? ` ${i + 1}` : ''}`,
              x !== null && typeof x === 'object'
                ? sent(x)
                    .map(([a, b]) => `${a} ${b}`)
                    .join(', ')
                : String(x),
            ])
          : sent(v).map(([a, b]): [string, string] => [`${label(k)} ${a}`, b])
        : [[label(k), String(v)]],
    )
    .slice(0, 12);
}

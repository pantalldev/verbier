import { parse, visitors } from './cookies.ts';
import type { Recorded } from './seed.ts';

export type Reply = { status: number; body: unknown; headers?: Record<string, string> };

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

/** Sends the requests to an app one after another, as the visitors who first made them, and collects the replies. */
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

const failed = (r: Reply) => r.status >= 500 || r.status === 0;
/** How many requests fail now that didn't before. What failed already isn't the change's doing. */
export const newlyFailing = (before: Reply[], after: Reply[]) =>
  after.filter((r, i) => failed(r) && !failed(before[i])).length;

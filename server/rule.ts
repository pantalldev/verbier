import type { Recorded } from './seed.ts';
import type { Reply } from './replay.ts';

/** A reply's values by name, such as "items.0.price". */
export type Flat = Map<string, unknown>;
export function flatten(value: unknown, path = '', out: Flat = new Map()): Flat {
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) flatten(v, path ? `${path}.${k}` : k, out);
  } else out.set(path || 'page', value);
  return out;
}

/** Writes a value the way a person would read it. */
export type Show = (v: unknown, field: string) => string;
export const show = (v: unknown) => (v === undefined ? '(not there)' : typeof v === 'string' ? v : JSON.stringify(v));
/** The same, with the named fields shown as money. They hold whole cents. */
export const shower =
  (money: string[]): Show =>
  (v, field) =>
    typeof v === 'number' && money.includes(field.split('.').at(-1)!)
      ? (v / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
      : show(v);

/** Everything known about a request before the change: what was sent, and what came back. */
export const facts = (req: Recorded, before: Reply): Flat => {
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

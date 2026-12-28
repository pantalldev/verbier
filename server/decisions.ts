import type { Difference } from './compare.ts';
import { weighty } from './gates.ts';
import { Refused, type Records } from './records.ts';
import type { Finding } from './review.ts';
import type { Change, Decision } from './types.ts';

/** What a person saw when they decided. If any of it changes, they are asked again. */
export const seen = (d: Difference) => JSON.stringify([d.when, d.fields, d.serious]);
export const weighed = (f: Finding) => JSON.stringify([f.code, f.serious, f.proof]);

/** Records what a person says about one difference or finding. No verdict takes the earlier one back. */
export function decide(records: Records, id: string, key: string, verdict: Decision['verdict'] | null, why = '') {
  const c = records.change(id);
  if (key === 'review:skip' || c.review?.findings.some((f) => f.key === key))
    return decideFinding(records, c, key, verdict, why.trim());
  const d = c.report?.differences.find((d) => d.key === key);
  if (c.status !== 'ready' || !d) throw new Refused('That difference is no longer open.');
  // A routine difference takes one click. A serious one takes a reason, which goes on the record.
  if (verdict === 'expected' && d.serious && why.trim().length < 8)
    throw new Refused('Say why this is right. It will be kept with the release.');
  records.update(id, (c) => {
    if (verdict) c.decisions[key] = { verdict, saw: seen(d), ...(why.trim() && { why: why.trim().slice(0, 500) }) };
    else delete c.decisions[key];
  });
  if (verdict === 'expected' && d.serious)
    records.log('plain', `Critical difference “${d.title}” approved in “${c.title}”: ${why.trim()}`, id);
}

function decideFinding(records: Records, c: Change, key: string, verdict: Decision['verdict'] | null, why: string) {
  const f = c.review!.findings.find((f) => f.key === key),
    risky = !f || weighty(f);
  if (c.status !== 'ready' || (!f && (c.review?.state !== 'failed' || verdict === 'wrong')))
    throw new Refused('That is no longer open.');
  if (verdict === 'expected' && risky && why.length < 8)
    throw new Refused('Say why it’s fine to release. It will be kept with the release.');
  records.update(c.id, (x) => {
    if (verdict) x.decisions[key] = { verdict, saw: f ? weighed(f) : '', ...(why && { why: why.slice(0, 500) }) };
    else delete x.decisions[key];
  });
  if (verdict === 'expected' && risky)
    records.log(
      'plain',
      f
        ? `Accepted from the code review of “${c.title}”: ${f.title}. Reason: ${why}`
        : `“${c.title}” may be released without a code review. Reason: ${why}`,
      c.id,
    );
}

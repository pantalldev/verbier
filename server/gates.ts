import type { Finding } from './review.ts';
import type { Blocker, Change, EnvName } from './types.ts';

/** Findings that stand in the way until someone decides. */
export const weighty = (f: Finding) => f.serious && f.proof !== 'already';

/** Everything standing between a change and staging or production. The public demo uses these same rules. */
export function blockers(c: Change, settings: Record<EnvName, string[]>, onStaging: string | undefined): Blocker[] {
  const out: Blocker[] = [];
  const r = c.report;
  if (c.problem) out.push({ gate: 'staging', kind: 'failed', text: c.problem });
  if (c.status === 'undone')
    out.push({
      gate: 'prod',
      kind: 'undone',
      text: 'Rolled back after errors in production. A new version is required.',
    });
  if (c.status === 'fixing')
    out.push({ gate: 'staging', kind: 'sent_back', text: c.progress ?? 'Claude is working on it.' });
  if (c.status === 'sent_back')
    out.push({ gate: 'staging', kind: 'sent_back', text: 'Returned to the author. A new version is required.' });
  if (!r) return out;
  for (const gate of ['staging', 'prod'] as const) {
    const missing = r.settings.filter((s) => !settings[gate].includes(s));
    if (missing.length)
      out.push({
        gate,
        kind: 'setting',
        settings: missing,
        text: `${gate === 'prod' ? 'Production' : 'Staging'} is missing ${missing.join(', ')}.`,
      });
  }
  if (!r.undo.safe) out.push({ gate: 'prod', kind: 'undo', text: r.undo.note });
  const found = c.review?.findings ?? [];
  if (c.review?.state === 'failed' && c.decisions['review:skip']?.verdict !== 'expected')
    out.push({ gate: 'prod', kind: 'review', text: 'The code review didn’t finish. Run it again.' });
  else if (!c.review || c.review.state === 'running')
    out.push({ gate: 'prod', kind: 'review', text: 'The code review isn’t finished.' });
  if (c.aiming) out.push({ gate: 'prod', kind: 'edges', text: 'Claude is still writing tests for what it changes.' });
  const risky = found.filter((f) => weighty(f) && !c.decisions[f.key]);
  if (risky.length)
    out.push({
      gate: 'prod',
      kind: 'finding',
      text: `The code review found ${risky.length === 1 ? 'a serious problem that needs' : `${risky.length} serious problems that need`} a decision.`,
    });
  const wrong = [...r.differences, ...found].filter((d) => c.decisions[d.key]?.verdict === 'wrong').length;
  const open = r.simpleOnly ? [] : r.differences.filter((d) => !c.decisions[d.key]);
  if (wrong)
    out.push({
      gate: 'prod',
      kind: 'wrong',
      text: `${wrong === 1 ? 'One thing was' : `${wrong} things were`} marked as wrong.`,
    });
  if (open.length)
    out.push({
      gate: 'prod',
      kind: 'decide',
      text: `${open.length === 1 ? 'One difference needs' : `${open.length} differences need`} a decision.`,
    });
  if (onStaging !== r.sha) out.push({ gate: 'prod', kind: 'staging', text: 'It must be deployed to staging first.' });
  return out;
}

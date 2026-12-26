import type { Item, State } from './live.ts';

export type Group = 'action' | 'running' | 'closed';
export const GROUPS: Record<Group, string> = { action: 'Needs action', running: 'In progress', closed: 'Closed' };
export type Standing = { group: Group; label: string; reason: string; bad?: boolean };

export const undecided = (c: Item) => (c.report && !c.report.simpleOnly ? c.report.differences.filter((d) => !c.decisions[d.key]).length : 0);
export const short = (sha: string) => sha.slice(0, 8);
export const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
export const percent = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : '0%');

/** The list and the change page both use this, so they always agree. */
export function standing(c: Item, state: State): Standing {
  const rollout = state.envs.prod.rollout;
  switch (c.status) {
    case 'queued': return { group: 'running', label: 'Queued', reason: 'Waiting for earlier checks to finish.' };
    case 'checking': return { group: 'running', label: 'Checking', reason: `Running: ${c.steps.find((s) => s.state === 'running')?.name ?? 'checks'}.` };
    case 'fixing': return { group: 'running', label: 'Claude is fixing', reason: `${c.progress ?? 'Working'}.` };
    case 'sent_back': return { group: 'closed', label: 'Returned to author', reason: 'A new commit on this branch restarts the checks.' };
    case 'live': return { group: 'closed', label: 'Released', reason: 'Rolled out to 100% of production traffic.' };
    case 'rolling': return { group: 'running', label: `Rolling out, ${rollout?.percent ?? 0}%`, reason: state.traffic ? `Serving ${rollout?.percent ?? 0}% of production traffic.` : 'Paused: no traffic to measure. Turn on simulated traffic under Environments.' };
    case 'undone': {
      const why = state.events.map((e) => (e.change === c.id ? /\d+ of its first \d+ requests failed/.exec(e.text)?.[0] : undefined)).find(Boolean);
      return { group: 'action', label: 'Rolled back', bad: true, reason: `${why ? `${why[0].toUpperCase()}${why.slice(1)} in production. ` : ''}A new version is required.` };
    }
  }
  const stop = c.blockers.filter((b) => b.kind !== 'staging');
  const kinds = new Set(stop.map((b) => b.kind));
  const reason = stop.map((b) => b.text).join(' ');
  if (kinds.has('failed')) return { group: 'action', label: 'Checks failed', bad: true, reason };
  if (kinds.has('undo')) return { group: 'action', label: 'No safe rollback', bad: true, reason };
  if (kinds.has('wrong')) return { group: 'action', label: 'Rejected', bad: true, reason };
  if (kinds.has('decide')) return { group: 'action', label: 'Review required', reason };
  if (kinds.has('setting')) return { group: 'action', label: 'Setting missing', reason };
  return c.blockers.length ? { group: 'action', label: 'Ready for staging', reason: 'All production requirements are met except staging.' } : { group: 'action', label: 'Ready for production', reason: 'All requirements are met.' };
}

import { weighty } from '../../server/gates.ts';
import type { Item, State } from './live.ts';

export type Group = 'action' | 'running' | 'closed';
export const GROUPS: Record<Group, string> = { action: 'Needs you', running: 'In progress', closed: 'Done' };
export type Next = 'review' | 'fix' | 'setting' | 'staging' | 'release' | 'merge' | 'line' | null;
export type Standing = { group: Group; label: string; reason: string; next: Next; bad?: boolean };

export const undecided = (c: Item) =>
  c.report && !c.report.simpleOnly ? c.report.differences.filter((d) => !c.decisions[d.key]).length : 0;
export const short = (sha: string) => sha.slice(0, 8);
export const time = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
/** Leaves out the day only when it is today. */
export const when = (at: number) => {
  const d = new Date(at);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};
export const percent = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : '0%');

/** The list and the change page both use this, so they always agree. */
export function standing(c: Item, state: State): Standing {
  const { prod, staging } = state.envs;
  const of = (group: Group, label: string, reason: string, next: Next = null, bad = false): Standing => ({
    group,
    label,
    reason,
    next,
    bad,
  });
  if (state.releases && c.pull?.closed) {
    if (!c.pull.merged)
      return of(
        'closed',
        c.pull.merged === null ? 'Closed without merging' : 'Pull request closed',
        'Nothing from it was released.',
      );
    const at = state.releases === 'reading' ? undefined : state.releases.reached[c.pull.merged];
    if (state.releases === 'reading') return of('running', 'Merged', 'Reading from GitHub how far it has come.');
    if (at === 'production')
      return of('closed', 'Released', 'It is in the version for production, so every customer gets it.', 'line');
    if (at === 'staging')
      return of(
        'action',
        'On staging',
        'Your team can try it there. Customers get it when you release it to production.',
        'line',
      );
    if (at === 'dev')
      return of('action', 'On dev', 'It is merged. Send it to staging when you want your team to try it.', 'line');
    return of('running', 'Merged, going to dev', 'GitHub is building it. It goes to dev by itself.', 'line');
  }
  if (c.pull?.closed && !['live', 'rolling'].includes(c.status))
    return of(
      'closed',
      'Pull request closed',
      'It was closed or merged on GitHub. Merged work appears as a change of its own until it is released.',
    );
  switch (c.status) {
    case 'queued':
      return of('running', 'Waiting to be checked', 'Another change is being checked first.');
    case 'checking':
      return of(
        'running',
        'Being checked',
        'It is running next to the live version to see what is different. This takes a few seconds.',
      );
    case 'fixing':
      return of(
        'running',
        'Claude is working on it',
        `${c.progress ?? 'Working'}. It will be checked when Claude finishes.`,
      );
    case 'sent_back':
      return of('closed', 'Sent back', 'It is with its author. A new version will be checked automatically.', 'fix');
    case 'live':
      return of(
        'closed',
        'Released',
        prod.live.changeId === c.id
          ? 'This is the version every customer sees now.'
          : 'Every customer has it. Newer releases have followed.',
      );
    case 'rolling':
      return of(
        'running',
        `Releasing, ${prod.rollout?.percent ?? 0}%`,
        state.traffic
          ? `${prod.rollout?.percent ?? 0}% of customers have it. It goes further by itself while it works, and comes back by itself if it doesn’t.`
          : 'Paused, because nobody is visiting. Turn on simulated visitors under Environments.',
      );
    case 'undone': {
      const why = state.events
        .map((e) => (e.change === c.id ? /\d+ of its first \d+ requests failed/.exec(e.text)?.[0] : undefined))
        .find(Boolean);
      return of(
        'action',
        'Taken back',
        `${why ? `${why[0].toUpperCase()}${why.slice(1)}, so` : 'It was undone, and'} every customer is back on the version before. It needs fixing before it can go out again.`,
        'fix',
        true,
      );
    }
  }
  const stop = c.blockers.filter((b) => b.kind !== 'staging');
  const has = (kind: string) => stop.some((b) => b.kind === kind);
  if (has('failed')) return of('action', 'Doesn’t work yet', stop.find((b) => b.kind === 'failed')!.text, 'fix', true);
  if (has('undo'))
    return of(
      'action',
      'Can’t be undone',
      'If something went wrong after release, going back would break the site. It has to be built differently first.',
      'fix',
      true,
    );
  if (has('wrong'))
    return of(
      'action',
      'Has something wrong',
      'You marked something as wrong, so it can’t be released until that is fixed.',
      'fix',
      true,
    );
  const risky = (c.review?.findings ?? []).filter((f) => weighty(f) && !c.decisions[f.key]);
  if (risky.some((f) => f.proof === 'shown'))
    return of(
      'action',
      'Has a serious problem',
      `${risky.find((f) => f.proof === 'shown')!.title}. Verbier tried it, and it happened.`,
      'fix',
      true,
    );
  if (risky.length)
    return of(
      'action',
      'Needs your review',
      `The code review found ${risky.length === 1 ? 'a possible serious problem' : `${risky.length} possible serious problems`}. Say what should happen with ${risky.length === 1 ? 'it' : 'each one'}.`,
      'review',
    );
  if (has('setting'))
    return of(
      'action',
      'Missing a setting',
      'It needs a value that only your team has, such as a partner’s key.',
      'setting',
    );
  if (has('decide')) {
    const n = undecided(c);
    return of(
      'action',
      'Needs your review',
      `${n === 1 ? 'One thing behaves' : `${n} things behave`} differently from today. Say whether ${n === 1 ? 'it is' : 'each one is'} what you want.`,
      'review',
    );
  }
  if (has('review'))
    return c.review?.state === 'failed'
      ? of(
          'action',
          'Not reviewed',
          'The code review didn’t finish. Run it again, or say why it can go without one.',
          'review',
        )
      : of(
          'running',
          'Being reviewed',
          'It passed the other checks. Claude is reading the code for problems they can’t see.',
        );
  if (has('edges'))
    return of(
      'running',
      'Being tested harder',
      'Nothing is wrong so far. Claude is writing requests aimed at what this change touches, and it will be checked again with them.',
    );
  if (state.releases)
    return of(
      'action',
      'Ready to merge',
      'It passed every check. Merging builds it and puts it on dev by itself. Staging and production wait for you.',
      'merge',
    );
  return c.report && staging.live.sha === c.report.sha
    ? of(
        'action',
        'Ready to release',
        'It is on staging, where only your team can see it. Releasing starts with 5% of customers.',
        'release',
      )
    : of(
        'action',
        'Ready for staging',
        'It passed every check. Put it on staging, where only your team can see it, before customers get it.',
        'staging',
      );
}

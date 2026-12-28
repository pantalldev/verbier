import { standing } from './status.ts';
import type { State } from './live.ts';

/** The change the public demo opens on. */
export const STORY = 'discount-codes';
/** `show` is the part of the page the next step is in. */
export type Stop = { step: number; of: number; now: string; next: string; show?: 'next' | 'different' };

/** Leads a visitor through one change. It is worked out from where the change is, so it always fits what is on screen. */
export function guide(state: State): Stop | null {
  const c = state.changes.find((c) => c.id === STORY);
  if (!c) return null;
  const at = (step: number, now: string, next: string, show?: Stop['show']): Stop => ({ step, of: 5, now, next, show });
  const s = standing(c, state);
  if (!c.report)
    return at(
      2,
      'Claude has all the evidence and is fixing its own change. When it finishes, every check runs again.',
      'Nothing to do. This part is sped up.',
    );
  if (!c.wrote && c.status === 'ready')
    return at(
      1,
      'Verbier checks finished changes, so that people who don’t read code can release them. This is a real run on a sample shop, recorded. Claude added discount codes, and the shop’s own tests pass, but large orders no longer pay tax.',
      s.next === 'fix'
        ? 'See the evidence below, then press “Ask Claude to fix it”.'
        : 'Mark “Tax becomes $0.00” as wrong, then ask Claude to fix it.',
      s.next === 'fix' ? 'next' : 'different',
    );
  if (c.status === 'rolling')
    return at(
      5,
      'It goes to 5% of customers, then half, then everyone. If it failed more often than the version before, it would come back by itself.',
      'Nothing to do. This takes about twenty seconds, as it really did.',
    );
  if (c.status === 'live')
    return at(
      5,
      'Every customer has it, and nobody had to read any code.',
      'Six other changes are waiting, and four of them hide a problem.',
    );
  if (s.next === 'review')
    return at(
      3,
      'Tax is charged again. What is still different has to be what you wanted, and only a person can say that.',
      'Answer each one under “What’s different”.',
      'different',
    );
  if (s.next === 'staging')
    return at(
      4,
      'You approved everything, so it can move. Staging is a copy that only the team can see.',
      'Press “Put on staging”.',
      'next',
    );
  if (s.next === 'release')
    return at(5, 'It is on staging, the exact package that was tested.', 'Press “Release to customers”.', 'next');
  return at(
    3,
    'It is held back because something about it was marked as wrong or undone. This recording holds one fix.',
    'Change your answer, or reload the page to start again.',
  );
}

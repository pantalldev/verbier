import { headline, reach } from '../web/src/plain.ts';
import { weighty } from './gates.ts';
import type { Finding } from './review.ts';
import type { Blocker, Change } from './types.ts';

export const MARK = '<!-- verbier -->';
/** Text from code or from Claude can't tag people, hide things or break the layout. */
const safe = (s: string) =>
  s
    .replace(/\s+/g, ' ')
    .replace(/[\\`*_[\]|~#]/g, '\\$&')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/@/g, '@\u200b');
const code = (s: string) => {
  const text = s.replace(/\s+/g, ' ').trim(),
    fence = '`'.repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map((m) => m.length)) + 1);
  return `${fence} ${text} ${fence}`;
};
const PROOF: Record<Finding['proof'], string> = {
  shown: 'Confirmed by running it.',
  read: 'Not confirmed: found by reading the code.',
  already: 'Already true today, so not caused by this change.',
};

/** Whether there is a result worth telling. */
export const settled = (c: Change) =>
  !!c.pull &&
  !c.pull.closed &&
  (['failed', 'live', 'undone'].includes(c.status) ||
    (c.status === 'ready' && !!c.review && c.review.state !== 'running'));

/** What the pull request is told. Leaves out reasons people typed, raw replies and test output, which may not be meant for everyone. */
export function comment(c: Change, blockers: Blocker[], merges = false): string {
  const r = c.report,
    found = c.review?.findings ?? [],
    stop = blockers.filter((b) => b.kind !== 'staging');
  const verdict = (key: string) => {
    const v = c.decisions[key]?.verdict;
    return v === 'expected' ? ' **Accepted.**' : v === 'wrong' ? ' **Needs fixing.**' : '';
  };
  const bad =
    c.status === 'failed' ||
    c.status === 'undone' ||
    !!(r && !r.undo.safe) ||
    stop.some((b) => b.kind === 'wrong') ||
    found.some((f) => weighty(f) && f.proof === 'shown' && c.decisions[f.key]?.verdict !== 'expected');
  const title =
    c.status === 'live'
      ? 'Released'
      : c.status === 'undone'
        ? 'Released, then taken back'
        : bad
          ? 'Needs fixing'
          : stop.length
            ? 'Needs a decision'
            : merges
              ? 'Ready to merge'
              : 'Ready for staging';
  const one = (f: Finding) => [
    `- **${safe(f.title)}**${verdict(f.key)}`,
    `  ${safe(f.harm)} ${PROOF[f.proof]}`,
    `  ${code(`${f.file}:${f.line}`)} Suggested fix: ${safe(f.fix)}`,
  ];
  const serious = found.filter(weighty),
    minor = found.filter((f) => !weighty(f));
  return [
    MARK,
    `### Verbier: ${title}`,
    '',
    ...(c.status === 'live' ? [] : stop.map((b) => `- ${safe(b.text)}`)),
    '',
    ...(serious.length ? ['**Serious problems in the code**', '', ...serious.flatMap(one), ''] : []),
    ...(r?.differences.length
      ? [
          '**What behaves differently**',
          '',
          ...r.differences.map(
            (d) => `- ${d.serious ? '**Critical:** ' : ''}${safe(headline(d))}. ${safe(reach(d))}${verdict(d.key)}`,
          ),
          '',
        ]
      : []),
    ...(minor.length
      ? [
          `<details><summary>${minor.length} smaller ${minor.length === 1 ? 'thing' : 'things'} from the code review</summary>`,
          '',
          ...minor.flatMap(one),
          '',
          '</details>',
          '',
        ]
      : []),
    ...(r
      ? [
          '| Check | Result |',
          '|---|---|',
          `| Unit tests | ${c.steps[1]?.note === 'None' ? 'None that can run here' : 'Passed'} |`,
          `| Compared with today | ${r.replayed} requests, ${r.replayed === r.same ? 'all the same' : `${r.replayed - r.same} different`} |`,
          `| Code review | ${c.review?.state === 'failed' ? 'Didn’t finish' : c.review?.skipped ? 'Not needed, only wording changed' : serious.length ? `${serious.length} serious` : 'Nothing serious found'} |`,
          `| Can be undone | ${r.undo.safe ? 'Yes' : 'No'} |`,
          `| New code tried | ${!r.measured ? 'Not known' : r.untested.length ? `${r.changedLines - r.untested.length} of ${r.changedLines} lines` : 'All'} |`,
          '',
        ]
      : []),
    `<sub>Checked ${c.head.slice(0, 7)}. This comment is updated on every push. The code review is written by Claude and can be wrong.</sub>`,
  ]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
}

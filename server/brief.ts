import type { Answer, Blocker, Change, Lesson } from './types.ts';

/** A ready-to-paste message for whoever wrote the change, with the evidence included. */
export function brief(c: Change, note: string, lessons: Lesson[]): string {
  const lines = [`Please fix the branch "${c.pull?.branch ?? c.id}" (${c.title}).`, ''];
  if (note.trim()) lines.push(note.trim(), '');
  if (c.problem) lines.push(`- ${c.problem}`);
  if (c.detail) lines.push('', 'Test output:', c.detail, '');
  if (c.status === 'undone') {
    lines.push(
      '- It failed in production and was rolled back. The live version handles these requests, and the new one must too:',
    );
    for (const l of lessons.filter((l) => l.from === c.id))
      lines.push(`    ${l.method} ${l.path} ${typeof l.body === 'string' ? l.body : JSON.stringify(l.body ?? {})}`);
  }
  const r = c.report;
  for (const d of r?.differences.filter((d) => c.decisions[d.key]?.verdict !== 'expected') ?? []) {
    lines.push(`- ${d.title}${d.when ? ` when ${d.when}` : ''} (${d.count} of ${d.total} replayed requests).`);
    for (const f of d.fields) lines.push(`    ${f.field}: ${f.before} -> ${f.after}`);
    lines.push(
      `    Example: ${d.example.method} ${d.example.path} ${JSON.stringify(d.example.body ?? {}).slice(0, 1500)}`,
    );
  }
  for (const f of c.review?.findings.filter(
    (f) => f.proof !== 'already' && c.decisions[f.key]?.verdict !== 'expected',
  ) ?? []) {
    lines.push(`- ${f.title}. ${f.harm}`, `    ${f.file}:${f.line}: ${f.code}`, `    Suggested fix: ${f.fix}`);
    if (f.proof === 'shown')
      lines.push(
        `    To see it: ${f
          .trap!.requests.map(
            (q) =>
              `${q.method} ${q.path}${q.body === undefined ? '' : ` ${typeof q.body === 'string' ? q.body : JSON.stringify(q.body)}`}`,
          )
          .join(', then ')
          .slice(0, 1500)}`,
      );
    else lines.push('    Found by reading the code, not by running it. Check that it is real first.');
  }
  if (r && !r.undo.safe)
    lines.push(`- ${r.undo.note} Make the database change in steps that both versions can live with.`);
  if (r?.untested.length)
    lines.push(`- These changed lines never ran: ${r.untested.map((u) => `${u.file}:${u.line}`).join(', ')}.`);
  lines.push(
    '',
    `Add a test that fails before the fix and passes after it.${c.pull ? ' Then push to the same pull request.' : ''}`,
  );
  return lines.join('\n');
}

/** What is known about a change, for Claude to answer questions from. */
export function facts(c: Change, blockers: Blocker[], earlier: Answer[]): string {
  const r = c.report!;
  return [
    `The change: ${c.title}`,
    c.says,
    '',
    'The findings:',
    `- ${r.replayed} requests were sent to the live version and to this change. ${r.same} replies were identical.`,
    ...r.differences.flatMap((d) => [
      `- ${d.title}${d.when ? ` when ${d.when}` : ''}, in ${d.count - (d.echoes ?? 0)} requests${d.echoes ? `, and ${d.echoes} more that only read those back` : ''}. ${d.impact.map((i) => `Total: ${i.change} ${i.field}`).join(', ')}`,
      ...d.fields.map((f) => `    ${f.field}: ${f.before} -> ${f.after}`),
      `    Example: ${d.example.method} ${d.example.path} ${JSON.stringify(d.example.body ?? {}).slice(0, 800)}`,
    ]),
    ...(c.review?.findings ?? []).map(
      (f) =>
        `- Code review, ${f.proof === 'shown' ? 'shown by running it' : f.proof === 'already' ? 'already true of the live version' : 'only from reading the code'}${f.serious ? ', serious' : ''}: ${f.title}. ${f.harm}`,
    ),
    `- Undo: ${r.undo.note}`,
    `- ${r.measured ? `${r.untested.length} of ${r.changedLines} changed lines never ran in the comparison.` : 'How much of the new code ran is not known.'}`,
    ...blockers.map((b) => `- Still needed: ${b.text}`),
    '',
    'The code that changed:',
    r.files.join(', '),
    ...(earlier.length
      ? ['', 'Already asked:', ...earlier.flatMap((a) => [`Q: ${a.question}`, `A: ${a.answer}`])]
      : []),
  ].join('\n');
}

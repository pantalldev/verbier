import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import type { AppConfig } from './build.ts';
import { affected, compare, replay, volatile, type Difference } from './compare.ts';
import type { Recorded } from './seed.ts';

const run = promisify(execFile);
const docker = async (...args: string[]) => (await run('docker', args, { maxBuffer: 1 << 26 })).stdout.trim();

export type Verdict = {
  replayed: number;
  suggested: number;
  aimed: number;
  unsteady: number;
  differences: (Difference & { suggested: boolean })[];
  missing: string[];
  undo: { safe: boolean; note: string };
  blocked: string[];
};

/** Compares two container images by sending both the same requests. Needs Linux, where containers can be reached directly. */
export async function inspect(
  live: string,
  next: string,
  provided: string[],
  aimed: Recorded[] = [],
): Promise<Verdict> {
  const id = `verbier-${randomBytes(4).toString('hex')}`;
  const containers: string[] = [],
    volumes = [`${id}-live`, `${id}-next`, `${id}-again`];
  const read = async <T>(image: string, file: string): Promise<T> =>
    JSON.parse(await docker('run', '--rm', '--network', 'none', '--entrypoint', 'cat', image, file));

  const launch = async (image: string, volume: string, settings: string[], health = '/health') => {
    const name = `${id}-${containers.length}`;
    containers.push(name);
    await docker(
      'run',
      '-d',
      '--name',
      name,
      '--network',
      id,
      '--read-only',
      '--tmpfs',
      '/tmp',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--memory',
      '256m',
      '--cpus',
      '1',
      '--pids-limit',
      '128',
      '-v',
      `${volume}:/data`,
      ...settings.flatMap((s) => ['-e', `${s}=check`]),
      image,
    );
    const base = `http://${await docker('inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', name)}:3000`;
    for (const end = Date.now() + 20_000; Date.now() < end;) {
      if (
        await fetch(`${base}${health}`, { signal: AbortSignal.timeout(1000) }).then(
          (r) => r.ok,
          () => false,
        )
      )
        return { base, stop: () => docker('stop', '-t', '5', name) };
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`${image} never answered its health check.`);
  };

  try {
    await docker('network', 'create', '--internal', id); // no way out to the internet
    for (const v of volumes) await docker('volume', 'create', v);
    // The rules and requests come from the live image, so a change can't rewrite its own exam.
    const [rules, recorded, extra, wants] = await Promise.all([
      read<AppConfig>(live, 'verbier.json'),
      read<Recorded[]>(live, 'verbier/recording.json'),
      read<Recorded[]>(live, 'verbier/suggested.json').catch((err): Recorded[] => {
        if (/No such file/.test(String(err))) return [];
        throw err;
      }),
      read<AppConfig>(next, 'verbier.json'),
    ]);
    const requests = [...recorded, ...extra, ...aimed];
    const settings = [...new Set([...rules.settings, ...wants.settings])];
    const [a, b] = await Promise.all([
      launch(live, volumes[0], settings, rules.health),
      launch(next, volumes[1], settings, wants.health),
    ]);
    const [was, now] = await Promise.all([replay(a.base, requests), replay(b.base, requests)]);
    await Promise.all([a.stop(), b.stop()]);

    // A request that doesn't get the same reply twice from the live image proves nothing about the new one.
    const c = await launch(live, volumes[2], settings, rules.health);
    const again = await replay(c.base, requests);
    await c.stop();
    const ignore = [...rules.ignore, ...volatile(was, again)];
    const unsteady = new Set(
      requests.flatMap((r, i) =>
        compare([r], [was[i]], [again[i]], ignore, rules.money, rules.ignoreText).length ? [i] : [],
      ),
    );
    const steady = <T>(xs: T[]) => xs.filter((_, i) => !unsteady.has(i));
    const differences = compare(
      steady(requests),
      steady(was),
      steady(now),
      ignore,
      rules.money,
      rules.ignoreText,
      steady(requests).filter((r) => recorded.includes(r)).length,
    ).map(({ learned, ...d }) => ({ ...d, learned: false, suggested: learned && !recorded.includes(d.example) }));

    // A rollback runs the live image on data the new one has already changed.
    let undo = { safe: true, note: 'The current version works on data written by the new one.' };
    try {
      const old = await launch(live, volumes[1], settings, rules.health);
      const failed = (r: { status: number }) => r.status >= 500 || r.status === 0;
      const broken = (await replay(old.base, requests)).filter((r, i) => failed(r) && !failed(was[i])).length;
      if (broken)
        undo = {
          safe: false,
          note: `After this change, ${broken} of ${requests.length} requests fail on the current version.`,
        };
    } catch {
      undo = { safe: false, note: 'After this change, the current version does not start.' };
    }

    const missing = wants.settings.filter((s) => !provided.includes(s));
    const blocked = [
      ...missing.map((s) => `Setting \`${s}\` is not configured in this environment.`),
      ...(undo.safe ? [] : [`No safe rollback. ${undo.note}`]),
      ...differences
        .filter((d) => d.serious)
        .map((d) => `Critical difference: ${d.title}${d.when ? ` when ${d.when}` : ''}.`),
    ];
    return {
      replayed: requests.length - unsteady.size,
      suggested: steady(requests).filter((r) => extra.includes(r)).length,
      aimed: steady(requests).filter((r) => aimed.includes(r)).length,
      unsteady: unsteady.size,
      differences,
      missing,
      undo,
      blocked,
    };
  } finally {
    if (containers.length) await docker('rm', '-f', ...containers).catch(() => {});
    await docker('volume', 'rm', '-f', ...volumes).catch(() => {});
    await docker('network', 'rm', id).catch(() => {});
  }
}

const cell = (s: string) => s.replaceAll('|', '\\|').replaceAll('\n', '<br>');

export function markdown(live: string, next: string, v: Verdict): string {
  const changed = affected(v.differences);
  return [
    `## ${v.blocked.length ? 'Blocked' : 'No blockers'}`,
    '',
    ...v.blocked.map((b) => `- ${b}`),
    ...(v.blocked.length ? [''] : []),
    '| | |',
    '|---|---|',
    `| Current image | \`${live}\` |`,
    `| New image | \`${next}\` |`,
    `| Requests replayed | ${v.replayed}: ${v.replayed - changed} identical, ${changed} different |`,
    ...(v.suggested ? [`| Suggested by Claude | ${v.suggested} of those requests |`] : []),
    ...(v.aimed ? [`| Written for this change by Claude | ${v.aimed} of those requests |`] : []),
    ...(v.unsteady ? [`| Left out | ${v.unsteady} requests whose replies vary on the current image |`] : []),
    `| Rollback | ${v.undo.safe ? 'Safe' : 'Unsafe'}. ${v.undo.note} |`,
    `| Settings | ${v.missing.length ? `Missing: ${v.missing.join(', ')}` : 'Complete'} |`,
    '',
    ...v.differences.flatMap((d) => [
      `### ${d.serious ? 'Critical: ' : ''}${d.title}`,
      '',
      `${d.when ? `When ${d.when}. ` : ''}Seen in ${d.count} of ${d.total} requests.${d.suggested ? ' Only found by suggested requests.' : ''}`,
      '',
      '| Field | Current | New |',
      '|---|---|---|',
      ...d.fields.map((f) => `| ${f.field} | ${cell(f.before)} | ${cell(f.after)} |`),
      '',
      ...(d.impact.length ? [`Total effect: ${d.impact.map((i) => `${i.change} ${i.field}`).join(', ')}.`, ''] : []),
    ]),
  ].join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      live: { type: 'string' },
      next: { type: 'string' },
      settings: { type: 'string', default: '' },
      against: { type: 'string', default: 'production' },
      json: { type: 'string' },
      aimed: { type: 'string' },
    },
  });
  if (!values.live || !values.next)
    throw new Error(
      'Usage: npm run images -- --live <image> --next <image> [--settings A,B] [--aimed <requests file>] [--against <environment>] [--json <file>]',
    );
  const verdict = await inspect(
    values.live,
    values.next,
    values.settings.split(',').filter(Boolean),
    values.aimed ? JSON.parse(readFileSync(values.aimed, 'utf8')) : [],
  );
  const text = markdown(values.live, values.next, verdict);
  console.log(text);
  if (values.json)
    writeFileSync(
      values.json,
      JSON.stringify({ against: values.against, live: values.live, next: values.next, ...verdict }),
    );
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  process.exitCode = verdict.blocked.length ? 1 : 0;
}

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { git } from './git.ts';

export type Untested = { file: string; line: number; code: string };
type Range = { startOffset: number; endOffset: number; count: number };

const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
type Transformed = { lineLengths: number[]; data: { mappings: string } };

/** For code that was transformed before running: where each original line ended up. */
function positions({ lineLengths, data }: Transformed): Map<number, number[]> {
  const out = new Map<number, number[]>();
  let line = 0,
    start = 0; // original line, and where the current output line starts
  data.mappings.split(';').forEach((row, i) => {
    let column = 0;
    for (const segment of row ? row.split(',') : []) {
      const fields: number[] = [];
      let value = 0,
        shift = 0;
      for (const ch of segment) {
        const digit = DIGITS.indexOf(ch);
        value += (digit & 31) << shift;
        if (digit & 32) {
          shift += 5;
          continue;
        }
        fields.push(value & 1 ? -(value >> 1) : value >> 1);
        value = shift = 0;
      }
      column += fields[0];
      if (fields.length < 4) continue;
      line += fields[2];
      out.set(line + 1, [...(out.get(line + 1) ?? []), start + column]);
    }
    start += (lineLengths[i] ?? 0) + 1;
  });
  return out;
}

/** Finds changed lines that no replayed request ever ran, using the engine's own coverage data. */
export async function untestedLines(
  repo: string,
  from: string,
  to: string,
  dir: string,
  coverageDir: string,
): Promise<{ measured: boolean; changed: number; untested: Untested[] }> {
  const diff = await git(repo, ['diff', '-U0', '--no-color', '--no-ext-diff', from, to, '--', 'src']);
  const lines = new Map<string, number[]>();
  let file = '';
  for (const l of diff.split('\n')) {
    if (l.startsWith('+++ ')) file = l.slice(6);
    const m = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (m) for (let n = 0; n < Number(m[2] ?? 1); n++) lines.set(file, [...(lines.get(file) ?? []), Number(m[1]) + n]);
  }
  const runs = existsSync(coverageDir)
    ? readdirSync(coverageDir).map((f) => JSON.parse(readFileSync(join(coverageDir, f), 'utf8')))
    : [];
  const untested: Untested[] = [];
  let changed = 0;
  for (const [name, numbers] of lines) {
    const path = join(dir, name);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, 'utf8');
    const url = pathToFileURL(realpathSync(path)).href;
    const script = runs.flatMap((r) => r.result).find((s) => s.url === url);
    const transformed: Transformed | undefined = runs
      .map((r) => r['source-map-cache']?.[url])
      .find((m) => m?.data?.mappings);
    const moved = transformed && positions(transformed);
    const ran = new Uint8Array(transformed ? transformed.lineLengths.reduce((n, l) => n + l + 1, 0) : text.length);
    for (const fn of script?.functions ?? [])
      for (const { startOffset, endOffset, count } of fn.ranges as Range[])
        ran.fill(count > 0 ? 1 : 0, startOffset, endOffset);
    const all = text.split('\n');
    const starts: number[] = [];
    all.reduce((at, l) => (starts.push(at), at + l.length + 1), 0);
    for (const n of numbers) {
      const code = all[n - 1],
        trimmed = code.trim();
      if (!trimmed || /^(\/\/|\/?\*|[{}()\];,]+$|import |export type|type )/.test(trimmed)) continue;
      if (moved) {
        const at = moved.get(n);
        if (!at) continue; // it left nothing to run, such as a type
        changed++;
        if (!at.some((p) => ran[p])) untested.push({ file: name, line: n, code: trimmed });
        continue;
      }
      changed++;
      const at = starts[n - 1] + code.indexOf(trimmed);
      if (!ran.subarray(at, at + trimmed.length).some(Boolean)) untested.push({ file: name, line: n, code: trimmed });
    }
  }
  return { measured: runs.length > 0, changed, untested };
}

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { untestedLines } from '../server/coverage.ts';

test('coverage follows code that was transformed before it ran, and admits when there is none', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'verbier-test-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...a: string[]) =>
    execFileSync('git', [
      '-C',
      dir,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.com',
      '-c',
      'commit.gpgsign=false',
      ...a,
    ])
      .toString()
      .trim();
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'start');
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src/a.ts'), 'a();\nb();\n');
  git('add', '-A');
  git('commit', '-qm', 'change');
  const check = () => untestedLines(dir, 'HEAD~1', 'HEAD', dir, join(dir, 'cov'));
  assert.equal((await check()).measured, false);

  // Two lines were squeezed into one, "a();b();", and only the first half ran.
  const url = pathToFileURL(join(dir, 'src/a.ts')).href;
  mkdirSync(join(dir, 'cov'));
  writeFileSync(
    join(dir, 'cov/1.json'),
    JSON.stringify({
      result: [
        {
          url,
          functions: [
            {
              ranges: [
                { startOffset: 0, endOffset: 8, count: 1 },
                { startOffset: 4, endOffset: 8, count: 0 },
              ],
            },
          ],
        },
      ],
      'source-map-cache': { [url]: { lineLengths: [8], data: { mappings: 'AAAA,IACA' } } },
    }),
  );
  assert.deepEqual(await check(), {
    measured: true,
    changed: 2,
    untested: [{ file: 'src/a.ts', line: 2, code: 'b();' }],
  });
});

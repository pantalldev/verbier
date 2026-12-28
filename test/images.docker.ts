// Needs Linux and Docker, so it runs in GitHub Actions: npm run test:images
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { changes } from '../sample/changes.ts';
import { inspect } from '../server/images.ts';
import { seed } from '../server/seed.ts';

const name = process.env.IMAGE ?? 'corner-shop';
const check = (branch: string) => inspect(`${name}:main`, `${name}:${branch}`, ['TAX_REGION']);

before(async () => {
  const repo = join(mkdtempSync(join(tmpdir(), 'verbier-images-')), 'shop');
  await seed(repo);
  for (const branch of ['main', ...changes.map((c) => c.branch)]) {
    const code = execFileSync('git', ['-C', repo, 'archive', branch], { maxBuffer: 1 << 26 });
    execFileSync(
      'docker',
      [
        'build',
        '-q',
        '-t',
        `${name}:${branch}`,
        '--label',
        `org.opencontainers.image.source=https://github.com/${process.env.GITHUB_REPOSITORY ?? 'pantalldev/verbier'}`,
        '-',
      ],
      { input: code },
    );
  }
});

test('an image compared with itself has no differences', async () => {
  const v = await check('main');
  assert.deepEqual([v.replayed, v.differences, v.blocked], [200, [], []]);
});
test('a faster lookup behaves the same', async () => {
  const v = await check('faster-product-lookup');
  assert.deepEqual([v.differences, v.blocked], [[], []]);
});
test('new wording is shown but does not block', async () => {
  const v = await check('home-page-wording');
  assert.equal(v.differences.length, 1);
  assert.deepEqual(v.blocked, []);
});
test('tax dropping to zero blocks', async () => {
  const v = await check('discount-codes');
  assert.match(v.blocked.join(), /tax drops to zero when subtotal is \$1,238\.00 or more/);
});
test('a missing setting blocks', async () => {
  assert.deepEqual((await check('gift-wrapping')).missing, ['GIFT_PARTNER_KEY']);
});
test('a migration the live version cannot survive blocks', async () => {
  assert.equal((await check('clearer-order-totals')).undo.safe, false);
});
test('the blank postcode crash is not in the recording, so only a rollout can catch it', async () => {
  const v = await check('uk-remote-shipping');
  assert.equal(v.differences.length, 1);
  assert.deepEqual(v.blocked, []);
});
test('a suggested request catches the blank postcode crash before a rollout', async () => {
  const extra = JSON.stringify([
    { method: 'POST', path: '/quote', body: { items: [{ sku: 'mug', qty: 1 }], country: 'GB' }, why: 'No postcode' },
  ]);
  execFileSync('docker', ['build', '-q', '-t', `${name}:main-suggested`, '-'], {
    input: `FROM ${name}:main\nUSER root\nRUN echo '${extra}' > verbier/suggested.json\nUSER node\n`,
  });
  const v = await inspect(`${name}:main-suggested`, `${name}:uk-remote-shipping`, ['TAX_REGION']);
  assert.deepEqual([v.replayed, v.suggested, v.unsteady, v.undo.safe], [201, 1, 0, true]);
  assert.match(v.blocked.join(), /fail with a server error/);
  assert.ok(v.differences.find((d) => d.broke)!.suggested);
});

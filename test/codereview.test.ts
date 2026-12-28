import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { git } from '../server/git.ts';
import type { Pull } from '../server/pulls.ts';
import { slug, wanted } from '../server/pulls.ts';
import { read, review, sprung } from '../server/review.ts';
import { applyChange } from '../server/seed.ts';
import { sample, setup, until } from './help.ts';

const LEAK = "    const file = join('photos', decodeURIComponent(req.url!.slice(8)));";
const finding = (more: object = {}) => ({
  area: 'security',
  serious: true,
  title: 'Anyone can download the shop’s private files',
  harm: 'Strangers could read them.',
  fix: 'Only allow known names.',
  file: 'src/server.ts',
  code: LEAK,
  trap: { requests: [{ method: 'GET', path: '/photos/..%2Fsrc%2Fdb.ts' }], contains: 'export function saveOrder' },
  ...more,
});
const says = (...findings: object[]) => JSON.stringify({ looked: { security: 'Checked the new address.' }, findings });

test('a hole the comparison can’t see is found, proved and stops the release', async (t) => {
  let brief = '',
    asked = 0;
  const { engine } = await setup(t, sample('product-photos'), 20, undefined, undefined, undefined, {
    reviewer: async (_f, b) => {
      asked++;
      if (/Cover all six areas/.test(b)) brief = b;
      return says(
        finding(),
        finding({ title: 'Made up', code: 'nothing like this is there' }),
        finding({
          title: 'Wrong guess',
          code: "  if (route === 'GET /products') return",
          trap: { requests: [{ method: 'GET', path: '/products' }], status: 500 },
        }),
        finding({
          title: 'Old news',
          code: "  return [404, { error: 'not found' }];",
          trap: { requests: [{ method: 'GET', path: '/nowhere' }], status: 404 },
        }),
      );
    },
  });
  const c = engine.change('product-photos'),
    id = c.id;
  assert.deepEqual(c.report!.differences, [], 'every ordinary reply is the same');
  assert.match(brief, /The change:[\s\S]*photos/);
  assert.deepEqual(
    c.review!.findings.map((f) => [f.title, f.proof]),
    [
      ['Anyone can download the shop’s private files', 'shown'],
      ['Wrong guess', 'read'],
      ['Old news', 'already'],
    ],
  );
  assert.match(c.review!.findings[0].got!.text, /saveOrder/);
  await engine.toStaging(id);
  await assert.rejects(engine.ship(id), /2 serious problems/);
  assert.throws(() => engine.decide(id, c.review!.findings[0].key, 'expected'), /Say why/);
  engine.decide(id, c.review!.findings[0].key, 'wrong');
  engine.decide(id, c.review!.findings[1].key, 'expected', 'Tried it and it works');
  await assert.rejects(engine.ship(id), /marked as wrong/);
  assert.match(engine.brief(id), /private files[\s\S]*To see it: GET \/photos/);
  assert.doesNotMatch(engine.brief(id), /Old news|Wrong guess/);
  engine.recheck(id);
  await engine.settled();
  assert.deepEqual(
    [asked, Object.keys(engine.change(id).decisions).length],
    [3, 2],
    'the same change isn’t read twice, and decisions stand',
  );
});

test('a review that fails says so, and going without one takes a reason', async (t) => {
  const { engine } = await setup(
    t,
    sample('home-page-wording', 'faster-product-lookup'),
    20,
    undefined,
    undefined,
    undefined,
    {
      reviewer: async () => {
        throw new Error('Not signed in.');
      },
    },
  );
  const id = 'faster-product-lookup';
  assert.deepEqual(
    [engine.change(id).review!.state, engine.change('home-page-wording').review!.skipped],
    ['failed', true],
  );
  await engine.toStaging(id);
  await assert.rejects(engine.ship(id), /didn’t finish/);
  assert.throws(() => engine.decide(id, 'review:skip', 'expected', 'ok'), /Say why/);
  engine.decide(id, 'review:skip', 'expected', 'Read by a person instead');
  await engine.ship(id);
});

test('an answer only counts when it shows something', () => {
  const here = fileURLToPath(new URL('../sample/shop', import.meta.url));
  const one = (more: object) =>
    read(says({ ...finding(), code: "if (route === 'GET /') return [200, home(all())];", ...more }), here).findings[0];
  assert.equal(
    one({ trap: { requests: [{ method: 'GET', path: '/' }], status: 200 } }).trap,
    undefined,
    'answering is not a problem',
  );
  assert.equal(
    one({ trap: { requests: [{ method: 'GET', path: '//elsewhere.example/' }], status: 500 } }).trap,
    undefined,
  );
  assert.throws(() => one({ file: '../../package.json', code: '"name": "verbier",' }), /code that exists/);
  assert.throws(() => read('I found nothing', here), /readable/);
  assert.equal(
    sprung({ requests: [], status: 500 }, { status: 0, body: 'no answer' }),
    true,
    'stopping is worse than an error',
  );
  assert.equal(sprung({ requests: [], contains: '{"a": 1}' }, { status: 200, body: { a: 1 } }), true);
});

test('pull requests are the changes: opened, pushed to, closed and merged', async (t) => {
  let open: Pull[] = [];
  const pulls = async () => open;
  const { engine, repo } = await setup(t, sample('discount-codes'), 20, undefined, undefined, undefined, { pulls });
  const sha = (ref: string) => git(repo, ['rev-parse', ref]);
  const pull = async (ref: string): Promise<Pull> => ({
    number: 7,
    head: await sha(ref),
    author: 'someone',
    title: 'Discounts',
    says: 'SAVE10',
    url: 'https://github.com/a/b/pull/7',
    branch: ref,
  });
  assert.deepEqual(engine.snapshot().changes, [], 'a branch without a pull request is nobody’s business');
  open = [await pull('discount-codes')];
  await engine.scan();
  await engine.settled();
  assert.deepEqual([engine.change('pr-7').status, engine.change('pr-7').review!.state], ['ready', 'done']);
  assert.throws(() => engine.fix('pr-7', ''), /where it was written/);
  assert.match(engine.brief('pr-7'), /branch "discount-codes"[\s\S]*push to the same pull request/);
  await applyChange(
    repo,
    {
      branch: 'discount-codes',
      title: 'x',
      says: '',
      edits: [{ file: 'src/copy.ts', find: 'Everyday', put: 'Every day' }],
    },
    'discount-codes',
  );
  open = [await pull('discount-codes')];
  await engine.scan();
  await engine.settled();
  assert.deepEqual(
    [engine.change('pr-7').head, engine.change('pr-7').report!.files.includes('src/copy.ts')],
    [open[0].head, true],
    'a push starts it again',
  );
  open = [];
  await git(repo, ['update-ref', 'refs/remotes/origin/main', await sha('discount-codes')]);
  await engine.scan();
  assert.equal(engine.change('pr-7').pull!.closed, true);
  await assert.rejects(engine.toStaging('pr-7'), /closed/);
  await until('the merge to be checked', () => engine.change('merged').status === 'ready', 60_000);
  assert.deepEqual(
    [slug('https://github.com/a/b.git'), slug('git@github.com:a/b.git'), slug('/some/folder')],
    ['a/b', 'a/b', null],
  );
});

test('code from strangers and drafts is never picked up', () => {
  const pr = (number: number, more: object) => ({
    number,
    headRefOid: 'x',
    author: { login: 'a' },
    title: 't',
    body: 'Why.\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)',
    url: 'u',
    headRefName: 'b',
    isDraft: false,
    isCrossRepository: false,
    ...more,
  });
  assert.deepEqual(
    wanted(
      JSON.stringify([
        pr(1, {}),
        pr(2, { isCrossRepository: true }),
        pr(3, { isDraft: true }),
        pr(4, { isCrossRepository: undefined }),
      ]),
    ).map((p) => [p.number, p.says]),
    [[1, 'Why.']],
  );
});

test('a pull request gets one comment, updated only when something changed, with nothing private in it', async (t) => {
  const posts: [number, string][] = [];
  let open: Pull[] = [];
  const { engine, repo } = await setup(t, sample('product-photos'), 20, undefined, undefined, undefined, {
    pulls: async () => open,
    reviewer: async () => says(finding({ harm: 'Ask @someone <img src=x> | about it.' })),
    post: async (n, text) => {
      posts.push([n, text]);
    },
  });
  open = [
    {
      number: 9,
      head: await git(repo, ['rev-parse', 'product-photos']),
      author: 'a',
      title: 'Photos',
      says: '',
      url: 'https://github.com/a/b/pull/9',
      branch: 'product-photos',
    },
  ];
  await engine.scan();
  await engine.settled();
  await engine.tell();
  await engine.tell();
  assert.equal(posts.length, 1);
  const [n, text] = posts[0];
  assert.equal(n, 9);
  assert.match(
    text,
    /^<!-- verbier -->\n### Verbier: Needs fixing[\s\S]*private files[\s\S]*Confirmed by running it[\s\S]*all the same/,
  );
  assert.doesNotMatch(text, /@someone|<img|export function saveOrder/, 'no tagging, no markup, no raw replies');
  engine.decide('pr-9', engine.change('pr-9').review!.findings[0].key, 'expected', 'My private reason');
  await engine.tell();
  assert.match(posts[1][1], /Ready for staging[\s\S]*Accepted/);
  assert.doesNotMatch(posts[1][1], /My private reason/);
});

test('when GitHub does the releasing, only what was checked can be merged, and the main branch is followed', async (t) => {
  let open: Pull[] = [],
    into: string | null = null,
    asked = 0;
  const { engine, repo } = await setup(t, sample('discount-codes'), 20, undefined, undefined, undefined, {
    pulls: async () => open,
    released: { settings: () => null },
    mergedAs: async () => {
      if (!asked++) throw new Error('offline');
      return into;
    },
  });
  const head = await git(repo, ['rev-parse', 'discount-codes']);
  await git(repo, ['update-ref', 'refs/remotes/origin/main', 'main']);
  open = [
    {
      number: 7,
      head,
      author: 'a',
      title: 'Discounts',
      says: '',
      url: 'https://github.com/a/b/pull/7',
      branch: 'discount-codes',
    },
  ];
  await engine.scan();
  await engine.settled();
  assert.throws(() => engine.mergeable('pr-7'), /./, 'a difference nobody decided on stops it');
  for (const d of engine.change('pr-7').report!.differences) engine.decide('pr-7', d.key, 'expected', 'Meant to');
  assert.deepEqual(engine.mergeable('pr-7'), { number: 7, head, title: 'Discounts' });
  await assert.rejects(engine.toStaging('pr-7'), /through GitHub/);
  assert.throws(() => engine.undo(), /through GitHub/);
  open = [];
  into = head;
  await git(repo, ['update-ref', 'refs/remotes/origin/main', head]);
  await engine.scan();
  assert.deepEqual(
    [engine.change('pr-7').pull!.closed, engine.change('pr-7').pull!.merged],
    [true, undefined],
    'GitHub could not say, so nothing is guessed',
  );
  await engine.scan();
  assert.equal(engine.change('pr-7').pull!.merged, head);
  assert.equal(engine.env('prod').live.sha, head, 'new changes are now compared with it');
  assert.equal(engine.snapshot().changes.length, 1);
  assert.throws(() => engine.mergeable('pr-7'), /closed/);
});

test('two readings are joined, and a third drops what doesn’t hold unless the app can be asked', async () => {
  const here = fileURLToPath(new URL('../sample/shop', import.meta.url)),
    code = "if (route === 'GET /') return [200, home(all())];";
  const one = (area: string, title: string, trap?: object) => finding({ area, title, code, trap });
  let last = '',
    broken = false;
  const ask = async (_: string, brief: string) => {
    if (/Cover all six areas/.test(brief))
      return says(
        one('security', 'A'),
        one('data', 'B'),
        one('privacy', 'Can be tried', { requests: [{ method: 'GET', path: '/' }], status: 500 }),
      );
    if (/worked before/.test(brief))
      return says(one('security', 'A again'), one('reliability', 'C'), one('speed', 'D'));
    last = brief;
    return broken
      ? 'I could not say'
      : JSON.stringify({
          checked: [
            { n: 1, holds: true, serious: false },
            { n: 2, holds: false },
            { n: 3, holds: false },
            { n: 4, holds: true, serious: true, same: 1 },
            { n: 5, holds: true, same: 2 },
          ],
        });
  };
  const { findings } = await review(here, 'the diff', 'x', ask);
  assert.deepEqual(
    findings.map((f) => [f.title, f.serious]),
    [
      ['A', false],
      ['Can be tried', true],
      ['D', true],
    ],
  );
  assert.match(last, /5\. D/);
  broken = true;
  assert.equal((await review(here, 'the diff', 'x', ask)).findings.length, 5, 'no clear answer changes nothing');
});

test('an unreadable answer is asked for once more, and only once', async () => {
  const here = fileURLToPath(new URL('../sample/shop', import.meta.url));
  let asked = 0,
    good = 2;
  const ask = async () => (++asked > good ? says() : '{"looked": {"data": "it says "no""}');
  assert.deepEqual((await review(here, 'the diff', 'x', ask)).findings, []);
  assert.equal(asked, 4);
  asked = 0;
  good = 99;
  await assert.rejects(review(here, 'the diff', 'x', ask), /readable/);
});

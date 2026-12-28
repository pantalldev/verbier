import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { affected, compare, volatile } from '../server/compare.ts';
import { replay, type Reply } from '../server/replay.ts';
import type { Recorded } from '../server/seed.ts';
import { headline } from '../web/src/plain.ts';
import { setup } from './help.ts';

async function serve(t: TestContext, handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return (server.address() as AddressInfo).port;
}
/** A shop that remembers a basket for each visitor, with a new random cookie every time it runs. */
function baskets(second = (n: number): number => n): RequestListener {
  const sessions = new Map<string, number>();
  return (req, res) => {
    const id = /(?:^|; )sid=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    const known = id !== undefined && sessions.has(id);
    if (req.url === '/logout') {
      sessions.delete(id!);
      return void res.writeHead(200, { 'set-cookie': 'sid=; Max-Age=0' }).end('{"bye":true}');
    }
    const now = known ? id : crypto.randomUUID();
    if (req.method === 'POST') {
      sessions.set(now, (sessions.get(now) ?? 0) + 1);
      if (!known) res.setHeader('set-cookie', `sid=${now}; HttpOnly; Path=/`);
    }
    const n = sessions.get(now) ?? 0;
    res
      .writeHead(n > 1 ? second(200) : 200)
      .end(JSON.stringify({ basket: n, theme: /theme=(\w+)/.exec(req.headers.cookie ?? '')?.[1] }));
  };
}
const as = (who: string, method = 'POST', path = '/'): Recorded => ({
  method,
  path,
  headers: { Cookie: `theme=dark; sid=old-${who}` },
});
const visits: Recorded[] = [
  { method: 'POST', path: '/' },
  as('ann'),
  { method: 'POST', path: '/' },
  as('bob', 'GET'),
  as('ann'),
  as('ann', 'POST', '/logout'),
  as('ann', 'GET'),
  as('bob', 'GET'),
];

test('recorded visitors keep their own session, and lose it when they sign out', async (t) => {
  const replies = await replay(await serve(t, baskets()), visits);
  assert.deepEqual(
    replies.map((r) => (r.body as { basket?: number }).basket),
    [1, 2, 1, 1, 3, undefined, 0, 1],
  );
  assert.equal(
    (replies[1].body as { theme: string }).theme,
    'dark',
    'a cookie the app never gave out is sent as recorded',
  );
  assert.deepEqual(
    [replies[0].headers!['set-cookie sid'], replies[5].headers!['set-cookie sid']],
    ['httponly; path=/', 'removed'],
    'the secret itself is not kept',
  );
});

test('a cookie that is renewed is followed', async (t) => {
  let live = 0;
  const replies = await replay(
    await serve(t, (req, res) => {
      const ok = live > 0 && req.headers.cookie === `sid=v${live}`;
      if (live === 0 || ok) res.setHeader('set-cookie', `sid=v${++live}`);
      res.end(JSON.stringify({ ok }));
    }),
    [
      { method: 'GET', path: '/' },
      ...['a', 'b', 'b', 'c'].map((v) => ({ method: 'GET', path: '/', headers: { cookie: `sid=${v}` } })),
    ],
  );
  assert.deepEqual(
    replies.slice(1).map((r) => r.body),
    Array(4).fill({ ok: true }),
  );
});

test('a bug that only returning visitors meet is found', async (t) => {
  const [was, now] = await Promise.all([
    replay(await serve(t, baskets()), visits),
    replay(
      await serve(
        t,
        baskets(() => 500),
      ),
      visits,
    ),
  ]);
  assert.deepEqual(
    compare(visits, was, now, []).map((d) => [d.broke, d.count]),
    [[true, 2]],
  );
});

const get: Recorded = { method: 'GET', path: '/' };
const reply = (headers: Record<string, string>, status = 200, body: unknown = { a: 1 }): Reply => ({
  status,
  body,
  headers,
});
const one = (a: Reply, b: Reply, ignore: string[] = []) => compare([get], [a], [b], ignore);

test('a header is reported once, and only stops a release when it protects someone', () => {
  const many = compare(
    [get, get, get],
    [1, 2, 3].map((n) => reply({ vary: 'Origin', 'x-n': `${n}` })),
    [4, 5, 6].map((n) => reply({ 'x-n': `${n}` })),
    [],
  );
  assert.deepEqual(
    many.map((d) => [d.title, d.count, d.serious, d.fields[0].after]),
    [['Headers vary, x-n changed', 3, false, '(not there)']],
  );
  assert.equal(affected(many), 3, 'three requests, each counted once');
  assert.equal(one(reply({ 'x-frame-options': 'DENY' }), reply({}))[0].serious, true);
  assert.equal(one(reply({}), reply({ 'x-frame-options': 'DENY' }))[0].serious, false);
  assert.equal(
    one(reply({ 'set-cookie sid': 'httponly; path=/' }), reply({ 'set-cookie sid': 'path=/' }))[0].serious,
    true,
  );
  assert.deepEqual(one(reply({ vary: 'Origin' }), reply({}), ['header vary']), []);
  assert.equal(headline(one(reply({ vary: 'Origin' }), reply({}))[0]), 'A behind-the-scenes detail is missing: vary');
});

test('headers that change by themselves, or because the reply failed, are not differences', () => {
  const live = [reply({ 'x-request-id': '1', vary: 'a' })],
    again = [reply({ 'x-request-id': '2', vary: 'a' })];
  assert.deepEqual(volatile(live, again), ['header x-request-id']);
  assert.deepEqual(compare([get], live, [reply({ 'x-request-id': '3', vary: 'a' })], volatile(live, again)), []);
  assert.equal(one(reply({ vary: 'a' }), reply({}, 500)).length, 1, 'only the crash');
  const refused = one(reply({ 'x-app': 'ran' }, 404), reply({}, 414));
  assert.deepEqual(
    refused.map((d) => d.title),
    ['Requests are now refused', 'Header x-app is missing'],
  );
  assert.equal(affected(refused), 1);
});

test('headers with one cause are one difference, and a protection is never buried among them', () => {
  const lost = one(
    reply({ etag: 'set', 'cache-control': 'public', 'x-frame-options': 'DENY', 'set-cookie a': 'no limits' }),
    reply({}),
  );
  assert.deepEqual(
    lost.map((d) => [d.title, d.serious, d.overlap]),
    [
      ['Header x-frame-options is missing', true, 1],
      ['Header set-cookie a is missing', true, 1],
      ['Headers cache-control, etag are missing', false, undefined],
    ].map(([a, b, c]) => [a, b, c]),
  );
  assert.equal(affected(lost), 1);
  assert.equal(headline(lost[2]), '2 behind-the-scenes details are missing: cache-control and etag');
});

test('naming the usual encoding of JSON is not a change', async (t) => {
  const type = async (value: string) =>
    replay(await serve(t, (_, res) => res.writeHead(200, { 'content-type': value }).end('{}')), [get]);
  const plain = await type('application/json');
  assert.deepEqual(compare([get], plain, await type('application/json;charset=UTF-8'), []), []);
  assert.equal(compare([get], plain, await type('text/html; charset=utf-8'), []).length, 1);
});

test('a different success is explained instead of left blank', () => {
  const [d] = one(reply({}, 201), reply({}, 200));
  assert.deepEqual(
    [d.fields, d.serious, headline(d)],
    [
      [{ field: 'reply status', before: '201', after: '200' }],
      false,
      'It answers “OK (200)” instead of “Created (201)”',
    ],
  );
  assert.equal(
    headline(one(reply({}, 404, { error: 'x' }), reply({}, 200))[0]),
    'Something that is refused today would work',
  );
  assert.equal(headline(one(reply({}, 201, { a: 1 }), reply({}, 200, { a: 2 }))[0]), 'A goes from 1 to 2');
});

test('the engine reports a header a change adds, without calling anything else different', async (t) => {
  const { engine } = await setup(t, [
    {
      branch: 'tag',
      title: 'Tag replies',
      says: 'Adds a header.',
      edits: [
        {
          file: 'src/server.ts',
          find: "res.writeHead(status, { 'content-type'",
          put: "res.writeHead(status, { 'x-shop': crypto.randomUUID(), 'content-type'",
        },
      ],
    },
  ]);
  const c = engine.change('tag'),
    r = c.report!;
  assert.deepEqual(
    [c.status, r.differences.map((d) => [d.key, d.count]), r.same],
    ['ready', [['header x-shop+', r.replayed]], 0],
  );
});

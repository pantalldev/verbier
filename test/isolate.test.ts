import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup } from './help.ts';

test('an app that listens on every address is only reachable from this computer', async (t) => {
  const { engine } = await setup(t, [
    {
      branch: 'open',
      title: 'Open',
      says: '',
      edits: [{ file: 'src/server.ts', find: "'127.0.0.1'", put: "'0.0.0.0'" }],
    },
  ]);
  await engine.toStaging('open');
  const { pid } = engine.routers.staging.live!;
  const { stdout } = await promisify(execFile)('lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN']);
  assert.match(stdout, /127\.0\.0\.1:/);
  assert.doesNotMatch(stdout, /\*:/);
});

test('an app can reach its own data and nothing else', async (t) => {
  const neighbour = createServer((_, res) => res.end('hello')).listen(0, '127.0.0.1');
  await once(neighbour, 'listening');
  t.after(() => neighbour.close());
  const { port } = neighbour.address() as { port: number };
  assert.equal(
    (await fetch(`http://127.0.0.1:${port}`)).status,
    200,
    'the neighbour is reachable from outside the sandbox',
  );
  const probe = `import { readFileSync, writeFileSync } from 'node:fs';
const attempt = async (f: () => unknown) => { try { await f(); return 'allowed'; } catch { return 'blocked'; } };
const found = {
  ownData: await attempt(() => writeFileSync(process.env.HOME + '/note', 'x')),
  home: await attempt(() => readFileSync('${process.env.HOME}/.zshrc')),
  tmp: await attempt(() => writeFileSync('/tmp/verbier-escape', 'x')),
  ownCode: await attempt(() => writeFileSync(new URL('./copy.ts', import.meta.url), 'x')),
  internet: await attempt(() => fetch('https://example.com')),
  otherPorts: await attempt(() => fetch('http://127.0.0.1:${port}')),
  secrets: Object.keys(process.env).filter((k) => /TOKEN|KEY|SECRET/.test(k)).join(),
};
`;
  const { engine } = await setup(t, [
    {
      branch: 'probe',
      title: 'Probe',
      says: '',
      edits: [
        { file: 'src/server.ts', find: 'const db = open(', put: `${probe}const db = open(` },
        {
          file: 'src/server.ts',
          find: "if (route === 'GET /products') return [200, all()];",
          put: "if (route === 'GET /products') return [200, all()];\n  if (route === 'GET /found') return [200, found];",
        },
      ],
    },
  ]);
  for (const d of engine.change('probe').report!.differences)
    engine.decide('probe', d.key, 'expected', 'Checked by the test');
  await engine.toStaging('probe');
  const found = await fetch(`http://127.0.0.1:${engine.ports.staging}/found`).then((r) => r.json());
  assert.deepEqual(found, {
    ownData: 'allowed',
    home: 'blocked',
    tmp: 'blocked',
    ownCode: 'blocked',
    internet: 'blocked',
    otherPorts: 'blocked',
    secrets: 'GIFT_PARTNER_KEY',
  });
});

import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import type { Build } from './build.ts';
import { contain, pages } from './isolate.ts';

export type Running = {
  port: number;
  pid: number;
  build: Build;
  child: ChildProcess;
  log: string[];
  exited: boolean;
  stop(): Promise<void>;
};

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer().once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What an app is told about its surroundings. Nothing from Verbier's own environment is passed on. */
function surroundings(build: Build, data: string, extra: Record<string, string>): Record<string, string> {
  const fixed = Object.fromEntries(
    Object.entries(build.config.env ?? {}).map(([k, v]) => [
      k,
      v.replaceAll('{data}', data).replaceAll('{app}', build.dir),
    ]),
  );
  return { PATH: '/usr/bin:/bin', HOME: data, TMPDIR: join(data, 'tmp'), ...extra, ...fixed };
}

/** Starts one version of the app and waits until it answers. */
export async function start(
  build: Build,
  settings: Record<string, string>,
  data: string,
  onExit?: () => void,
): Promise<Running> {
  const port = await freePort();
  const { serve, start: begin } = build.config;
  const command = contain(
    serve ? [pages, join(build.dir, serve)] : [...begin.slice(0, -1), join(build.dir, begin.at(-1)!)],
    { read: build.read, write: data },
  );
  const child = spawn(command.file, command.args, {
    cwd: build.dir,
    env: { ...surroundings(build, data, settings), PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const app: Running = {
    port,
    pid: child.pid ?? -1,
    build,
    child,
    log: [],
    exited: false,
    async stop() {
      if (app.exited) return;
      const gone = new Promise<void>((r) => child.once('exit', () => r()));
      child.kill('SIGTERM');
      const force = setTimeout(() => child.kill('SIGKILL'), 4000);
      await gone;
      clearTimeout(force);
    },
  };
  const keep = (chunk: Buffer) => {
    app.log.push(...chunk.toString().split('\n').filter(Boolean));
    if (app.log.length > 200) app.log.splice(0, app.log.length - 200);
  };
  child.stdout!.on('data', keep);
  child.stderr!.on('data', keep);
  child.once('error', () => (app.exited = true));
  child.once('exit', () => {
    app.exited = true;
    onExit?.();
  });
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && !app.exited) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}${build.config.health ?? '/health'}`, {
        signal: AbortSignal.timeout(1000),
      });
      await res.arrayBuffer();
      if (res.ok) return app;
    } catch {
      /* not up yet */
    }
    await sleep(40);
  }
  await app.stop();
  throw new Error(app.log.slice(-3).join('\n') || 'It never answered its health check.');
}

export function runTests(build: Build, data: string): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const command = contain(build.config.tests, { read: build.read, write: data });
    const child = spawn(command.file, command.args, {
      cwd: build.dir,
      env: surroundings(build, data, {}),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    child.once('error', (err) => resolve({ ok: false, output: String(err) }));
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, output: output.slice(-4000) });
    });
  });
}

/** After a crash, stops an app we left behind. Checks it is really ours first: process ids get reused. */
export function stopLeftover(pid: number, buildsDir: string) {
  try {
    const command = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
    if (command.includes(buildsDir)) process.kill(pid, 'SIGTERM');
  } catch {
    /* already gone */
  }
}

import { createHash } from 'node:crypto';
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Running } from './runner.ts';

export type Tally = { requests: number; errors: number };
export type Second = { at: number; live: number; next: number; errors: number };

const hopByHop = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
  'proxy-authorization',
]);

/** The front door for one environment. It decides which version each visitor gets. */
export class Router {
  live: Running | null = null;
  next: Running | null = null;
  percent = 0;
  tally: { live: Tally; next: Tally } = { live: { requests: 0, errors: 0 }, next: { requests: 0, errors: 0 } };
  seconds: Second[] = [];
  /** Called with a request the new version failed on. */
  onFailure: ((r: { method: string; path: string; body?: string; type?: string }) => void) | null = null;
  #busy = new Map<Running, number>();
  #server: Server;

  constructor() {
    this.#server = createServer((req, res) => void this.#handle(req, res));
  }
  listen(port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      this.#server.once('error', reject);
      this.#server.listen(port, '127.0.0.1', () => resolve((this.#server.address() as { port: number }).port));
    });
  }
  close() {
    this.#server.close();
    this.#server.closeAllConnections();
  }
  resetTally() {
    this.tally = { live: { requests: 0, errors: 0 }, next: { requests: 0, errors: 0 } };
  }
  /** Waits for requests already in flight, so switching versions never cuts one off. */
  async drained(app: Running) {
    for (let i = 0; i < 100 && (this.#busy.get(app) ?? 0) > 0; i++) await new Promise((r) => setTimeout(r, 30));
    this.#busy.delete(app);
  }

  /** The same visitor always lands on the same version during a rollout. */
  #picksNext(visitor: string) {
    return createHash('sha256').update(visitor).digest().readUInt16BE(0) / 65536 < this.percent / 100;
  }

  #count(which: 'live' | 'next', failed: boolean) {
    const at = Math.floor(Date.now() / 1000);
    if (this.seconds.at(-1)?.at !== at) this.seconds.push({ at, live: 0, next: 0, errors: 0 });
    if (this.seconds.length > 90) this.seconds.shift();
    this.seconds.at(-1)![which]++;
    this.tally[which].requests++;
    if (failed) {
      this.seconds.at(-1)!.errors++;
      this.tally[which].errors++;
    }
  }

  async #handle(req: IncomingMessage, res: ServerResponse) {
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for await (const c of req) {
        size += c.length;
        if (size > 1_000_000) return void res.writeHead(413).end();
        chunks.push(c);
      }
    } catch {
      return void res.destroy();
    }

    const cookie = /(?:^|; )visitor=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
    const visitor = cookie ?? crypto.randomUUID();
    const which = this.next && this.#picksNext(visitor) ? 'next' : 'live';
    const app = which === 'next' ? this.next : this.live;
    if (!app) return void res.writeHead(503).end('Nothing is running here yet.');

    const attempt = (target: Running, side: 'live' | 'next', retry: boolean) => {
      this.#busy.set(target, (this.#busy.get(target) ?? 0) + 1);
      let finished = false;
      const done = (failed: boolean) => {
        if (finished) return;
        finished = true;
        this.#busy.set(target, Math.max(0, (this.#busy.get(target) ?? 1) - 1));
        this.#count(side, failed);
      };
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !hopByHop.has(k)));
      const out = request(
        { host: '127.0.0.1', port: target.port, method: req.method, path: req.url, headers, timeout: 15_000 },
        (reply) => {
          const back = Object.fromEntries(Object.entries(reply.headers).filter(([k]) => !hopByHop.has(k)));
          if (!cookie)
            back['set-cookie'] = [
              ...(reply.headers['set-cookie'] ?? []),
              `visitor=${visitor}; Path=/; HttpOnly; SameSite=Lax`,
            ];
          res.writeHead(reply.statusCode ?? 502, { ...back, 'x-verbier-version': target.build.sha.slice(0, 7) });
          reply.pipe(res);
          reply.once('end', () => {
            const failed = (reply.statusCode ?? 500) >= 500;
            done(failed);
            if (failed && side === 'next')
              this.onFailure?.({
                method: req.method!,
                path: req.url!,
                body: size ? Buffer.concat(chunks).toString() : undefined,
                type: req.headers['content-type'],
              });
          });
          reply.once('error', () => {
            done(true);
            res.destroy();
          });
        },
      );
      out.once('timeout', () => out.destroy(new Error('timeout')));
      out.once('error', (err: NodeJS.ErrnoException) => {
        done(true);
        // Refused means the new version never saw the request, so it is safe to give it to the live one.
        if (retry && err.code === 'ECONNREFUSED' && this.live && this.live !== target)
          return attempt(this.live, 'live', false);
        if (res.headersSent) res.destroy();
        else res.writeHead(502).end('This version did not answer.');
      });
      res.once('close', () => done(false));
      out.end(Buffer.concat(chunks));
    };
    attempt(app, which, which === 'next');
  }
}

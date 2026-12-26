import { createServer, type IncomingMessage } from 'node:http';
import { all } from './catalog.ts';
import { home } from './copy.ts';
import { getOrder, open, saveOrder } from './db.ts';
import { price, type Order } from './pricing.ts';

const db = open(process.env.DB_PATH ?? ':memory:');

async function body(req: IncomingMessage): Promise<Order> {
  let text = '';
  for await (const chunk of req) text += chunk;
  return JSON.parse(text);
}

async function handle(req: IncomingMessage): Promise<[number, unknown]> {
  const route = `${req.method} ${req.url}`;
  if (route === 'GET /health') return [200, { ok: true }];
  if (route === 'GET /') return [200, home(all().length)];
  if (route === 'GET /products') return [200, all()];
  if (route === 'POST /quote') return [200, price(await body(req))];
  if (route === 'POST /orders') {
    const order = await body(req);
    const quote = price(order);
    return [201, { id: saveOrder(db, order.country, quote.total), ...quote }];
  }
  if (route.startsWith('GET /orders/')) {
    const order = getOrder(db, Number(req.url!.slice(8)));
    return order ? [200, order] : [404, { error: 'not found' }];
  }
  return [404, { error: 'not found' }];
}

const server = createServer(async (req, res) => {
  let status: number, out: unknown;
  try {
    [status, out] = await handle(req);
  } catch (err) {
    const bad = err instanceof RangeError || err instanceof SyntaxError;
    if (!bad) console.error(err);
    [status, out] = bad ? [400, { error: (err as Error).message }] : [500, { error: 'internal error' }];
  }
  const html = typeof out === 'string';
  res.writeHead(status, { 'content-type': html ? 'text/html; charset=utf-8' : 'application/json' });
  res.end(html ? out : JSON.stringify(out));
});

server.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1');
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
  server.closeIdleConnections();
});

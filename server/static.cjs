// Serves a folder of finished pages the way common web hosts do: /about finds about.html or about/index.html, and 404.html is used when there is one.
const { createServer } = require('node:http');
const { createReadStream, realpathSync, statSync } = require('node:fs');
const { extname, join, normalize, sep } = require('node:path');
const root = realpathSync(process.argv[2]);
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
};
const file = (path) => {
  try {
    const real = realpathSync(path);
    return (real === root || real.startsWith(root + sep)) && statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
};
createServer((req, res) => {
  let path;
  try {
    path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  } catch {
    return res.writeHead(400).end();
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405, { allow: 'GET, HEAD' }).end();
  const at = join(root, path),
    found = file(at) ?? file(join(at, 'index.html')) ?? file(at.replace(/\/$/, '') + '.html');
  const send = found ?? file(join(root, '404.html'));
  res.writeHead(found ? 200 : 404, send ? { 'content-type': TYPES[extname(send)] ?? 'application/octet-stream' } : {});
  if (!send || req.method === 'HEAD') return res.end();
  createReadStream(send).pipe(res);
}).listen(process.env.PORT);

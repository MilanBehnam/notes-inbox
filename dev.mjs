// Local run, notes kept in memory: node dev.mjs → http://localhost:8787 (key: dev-key-for-local-only)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

process.env.SECRET ??= 'dev-key-for-local-only';
process.env.CONFIG ??= JSON.stringify({ total: 5, types: ['link', 'idea', 'wishlist', 'reminder', 'other'], limits: { link: 2 } });
const { handler } = await import('./src/index.mjs');

const port = Number(process.env.PORT) || 8787;
createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path !== '/api') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(await readFile(new URL('./docs/index.html', import.meta.url)));
  }
  let body = '';
  for await (const chunk of req) body += chunk;
  const r = await handler({ rawPath: path, requestContext: { http: { method: req.method } }, headers: req.headers, body, isBase64Encoded: false });
  res.writeHead(r.statusCode, r.headers).end(r.body);
}).listen(port, () => console.log(`http://localhost:${port}`));

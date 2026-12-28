import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const port = Number(process.env.PORT ?? 4310);
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.xml': 'application/xml', '.txt': 'text/plain', '.png': 'image/png' };
const redirects = { '/old-about': '/about-redirect', '/about-redirect': '/about.html' };

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (redirects[url.pathname]) {
    res.writeHead(301, { location: redirects[url.pathname] });
    return res.end();
  }
  const file = path.join(root, url.pathname.endsWith('/') ? `${url.pathname}index.html` : url.pathname);
  if (!file.startsWith(root)) {
    res.writeHead(403);
    return res.end();
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': `${types[path.extname(file)] ?? 'application/octet-stream'}; charset=utf-8`, 'x-powered-by': 'Express', 'set-cookie': 'session=abc123; Path=/' });
    res.end(body);
  } catch {
    res.writeHead(path.extname(file) ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>Página</title></head><body><p>Ops</p></body></html>');
  }
}).listen(port, () => console.log(`demo site on http://localhost:${port}`));

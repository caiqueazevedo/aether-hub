import http from 'node:http';
import { createReadStream } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { listReports, loadReport, resolveReportFile } from './reports.js';
import { createJobs } from './jobs.js';
import { loadPosts } from './content.js';
import { homePage, jobPage } from './views/audits.js';
import { reportPage, categoryPage, adsensePage } from './views/report.js';
import { blogIndexPage, postPage, aboutPage } from './views/content.js';
import { layout, escapeHtml } from './ui.js';

const MIME = { '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const MAX_BODY = 64 * 1024;

function send(res, status, html, headers = {}) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'same-origin',
    'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'",
    ...headers
  });
  res.end(html);
}

const notFound = (res) => send(res, 404, layout({ title: 'Não encontrado', body: '<h1>Página não encontrada</h1><p><a href="/">Voltar para as auditorias</a></p>' }));

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('Formulário grande demais.'));
        req.destroy();
      } else {
        chunks.push(chunk);
      }
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function isLocalRequest(req, port) {
  const host = req.headers.host ?? '';
  const hostname = host.replace(/:\d+$/, '');
  if (!LOCAL_HOSTS.has(hostname)) return false;
  const origin = req.headers.origin;
  if (origin && origin !== 'null') {
    try {
      const parsed = new URL(origin);
      if (!LOCAL_HOSTS.has(parsed.hostname) || Number(parsed.port || 80) !== port) return false;
    } catch {
      return false;
    }
  } else if (origin === 'null') {
    return false;
  }
  return true;
}

function sameToken(a, b) {
  const left = Buffer.from(String(a ?? ''));
  const right = Buffer.from(String(b ?? ''));
  return left.length === right.length && timingSafeEqual(left, right);
}

export function createWebServer({ reportsDir, port = 4400, jobs = createJobs(reportsDir), token = randomBytes(24).toString('hex') } = {}) {
  const server = http.createServer(async (req, res) => {
    try {
      const actualPort = server.address()?.port ?? port;
      if (!isLocalRequest(req, actualPort)) {
        send(res, 403, 'Acesso permitido só pelo próprio computador (localhost).', { 'content-type': 'text/plain; charset=utf-8' });
        return;
      }
      const url = new URL(req.url, `http://localhost:${actualPort}`);
      const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);

      if (req.method === 'POST' && url.pathname === '/auditorias') {
        const form = new URLSearchParams(await readBody(req));
        if (!sameToken(form.get('token'), token)) {
          send(res, 403, layout({ title: 'Formulário expirado', body: '<h1>Formulário expirado</h1><p>Recarregue a página e tente de novo.</p><p><a href="/">Voltar</a></p>' }));
          return;
        }
        try {
          const job = jobs.start(form);
          send(res, 303, '', { location: `/auditorias/${job.id}` });
        } catch (error) {
          send(res, 400, homePage({ reports: await listReports(reportsDir), jobs: jobs.list(), token, error: error.message, values: Object.fromEntries(form) }));
        }
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        send(res, 405, 'Método não permitido.', { 'content-type': 'text/plain; charset=utf-8', allow: 'GET, HEAD, POST' });
        return;
      }

      if (!parts.length) {
        send(res, 200, homePage({ reports: await listReports(reportsDir), jobs: jobs.list(), token }));
        return;
      }
      if (parts[0] === 'auditorias' && parts.length === 2) {
        const job = jobs.get(parts[1]);
        if (!job) return notFound(res);
        send(res, 200, jobPage(job));
        return;
      }
      if (parts[0] === 'relatorios' && parts.length >= 2) {
        if (parts[2] === 'arquivos' && parts.length > 3) {
          const file = await resolveReportFile(reportsDir, parts[1], parts.slice(3).join('/'));
          const type = file && MIME[path.extname(file).toLowerCase()];
          if (!type) return notFound(res);
          res.writeHead(200, { 'content-type': type, 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; sandbox" });
          createReadStream(file).pipe(res);
          return;
        }
        const report = await loadReport(reportsDir, parts[1]);
        if (!report) return notFound(res);
        if (parts.length === 2) {
          send(res, 200, reportPage(report));
          return;
        }
        if (parts.length === 3 && parts[2] === 'adsense') {
          if (!report.adsense) return notFound(res);
          send(res, 200, adsensePage(report));
          return;
        }
        const category = parts.length === 3 && report.categories.find((item) => item.id === parts[2]);
        if (!category) return notFound(res);
        send(res, 200, categoryPage(report, category));
        return;
      }
      if (parts[0] === 'blog') {
        const posts = await loadPosts();
        if (parts.length === 1) {
          send(res, 200, blogIndexPage(posts));
          return;
        }
        const post = parts.length === 2 && posts.find((item) => item.slug === parts[1]);
        if (!post) return notFound(res);
        send(res, 200, postPage(post, posts));
        return;
      }
      if (parts[0] === 'sobre' && parts.length === 1) {
        send(res, 200, aboutPage());
        return;
      }
      notFound(res);
    } catch (error) {
      send(res, 500, layout({ title: 'Erro', body: `<h1>Algo deu errado</h1><pre>${escapeHtml(error.message)}</pre>` }));
    }
  });
  return { server, token, jobs };
}

export async function startWebServer({ reportsDir, port = 4400, host = '127.0.0.1' } = {}) {
  const app = createWebServer({ reportsDir, port });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(port, host, resolve);
  });
  return app;
}

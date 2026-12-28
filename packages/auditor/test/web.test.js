import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createWebServer } from '../src/web/server.js';
import { analyzeResponsive } from '../src/responsive/analyze.js';
import { buildScenarios } from '../src/responsive/scenarios.js';
import { scoreCategory, scoreOverall, grade } from '../src/core/scoring.js';
import { DEFAULT_CATEGORY_WEIGHTS } from '../src/core/config.js';
import { check } from '../src/core/check.js';
import { overridesFromForm } from '../src/web/jobs.js';

const metrics = (overrides = {}) => ({ viewport: { width: 390, height: 844, dpr: 3 }, overflowPx: 0, bodyClips: false, wideElements: [], wideElementCount: 0, longWords: [], longWordCount: 0, textElements: 30, smallText: 0, smallTextExamples: [], bodyFontPx: 16, clippedText: [], clippedTextCount: 0, images: { total: 1, overflowing: [], distorted: [], blurry: [] }, fixedCoverage: 0, fixedElements: [], ...overrides });

async function fixture(dir) {
  const id = '2026-12-14T10-00-00';
  const reportDir = path.join(dir, id);
  await mkdir(path.join(reportDir, 'screens'), { recursive: true });
  await writeFile(path.join(reportDir, 'screens', 'resp-a.jpg'), 'jpeg');
  const scenarios = buildScenarios({ only: ['mobile-390x844-portrait', 'desktop-1366x768-landscape'] });
  const url = 'http://localhost:3000/';
  const responsive = analyzeResponsive({
    origin: 'http://localhost:3000',
    scenarios,
    results: [
      { scenarioId: 'mobile-390x844-portrait', url, metrics: metrics({ overflowPx: 50, wideElements: [{ element: 'table', beyondPx: 50, content: true }] }), screenshot: path.join(reportDir, 'screens', 'resp-a.jpg') },
      { scenarioId: 'desktop-1366x768-landscape', url, metrics: metrics() }
    ]
  });
  const seoChecks = [check({ id: 'seo-title', title: 'Título', weight: 3, score: 0.5, recommendation: 'Escreva títulos.' }), check({ id: 'seo-lang', title: 'Idioma', weight: 1, score: 1 })];
  const categories = [
    { id: 'seo', name: 'SEO', checks: seoChecks, data: null },
    { id: 'responsive', name: 'Responsividade', checks: responsive.checks, data: responsive.data }
  ].map((category) => ({ ...category, score: scoreCategory(category.checks) }));
  const overall = scoreOverall(categories, DEFAULT_CATEGORY_WEIGHTS);
  const report = { url, finishedAt: '2026-12-14T10:00:00.000Z', mode: 'browser', pagesAudited: [{ url, finalUrl: url, status: 200 }], overall: { score: overall, grade: grade(overall) }, weights: DEFAULT_CATEGORY_WEIGHTS, categories, improvements: [], notes: [], outputDir: reportDir };
  await writeFile(path.join(reportDir, 'report.json'), JSON.stringify(report));
  return id;
}

async function withServer(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'auditor-web-'));
  const started = [];
  const jobs = { start: (form) => { started.push(form); return { id: 'job-1' }; }, get: () => null, list: () => [] };
  const { server, token } = createWebServer({ reportsDir: dir, jobs, token: 'segredo' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ dir, base, token, started });
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test('serves the report, category, blog and about screens', async () => {
  await withServer(async ({ dir, base }) => {
    const id = await fixture(dir);
    const home = await (await fetch(base)).text();
    assert.match(home, new RegExp(`/relatorios/${id}`));
    const summary = await (await fetch(`${base}/relatorios/${id}`)).text();
    assert.match(summary, /O que faltou para 100/);
    assert.match(summary, /Responsividade/);
    const seo = await (await fetch(`${base}/relatorios/${id}/seo`)).text();
    assert.match(seo, /Faltaram <strong>37 pontos<\/strong>/);
    assert.match(seo, /Para chegar a 100:<\/strong> Escreva títulos\./);
    const responsive = await (await fetch(`${base}/relatorios/${id}/responsive`)).text();
    assert.match(responsive, /Telas × verificações/);
    assert.match(responsive, /0 de 1 tela\(s\) sem problemas/);
    assert.match(responsive, /\/arquivos\/screens\/resp-a\.jpg/);
    const image = await fetch(`${base}/relatorios/${id}/arquivos/screens/resp-a.jpg`);
    assert.equal(image.headers.get('content-type'), 'image/jpeg');
    assert.equal((await fetch(`${base}/relatorios/${id}/arquivos/..%2F..%2Fetc%2Fpasswd`)).status, 404);
    assert.equal((await fetch(`${base}/relatorios/${id}/nada`)).status, 404);
    const blog = await (await fetch(`${base}/blog`)).text();
    const slugs = [...blog.matchAll(/href="\/blog\/([a-z0-9-]+)"/g)].map((match) => match[1]);
    assert.ok(slugs.length >= 3);
    assert.equal((await fetch(`${base}/blog/${slugs[0]}`)).status, 200);
    const about = await (await fetch(`${base}/sobre`)).text();
    assert.match(about, /prioridade = ganho na nota geral × impacto ÷ esforço/);
    assert.match(about, /Responsividade<\/td><td class="num">10/);
  });
});

test('only accepts local requests with the form token', async () => {
  await withServer(async ({ base, token, started }) => {
    const foreign = await new Promise((resolve, reject) => http.get(base, { headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject));
    assert.equal(foreign, 403);
    const home = await fetch(base);
    assert.equal(home.headers.get('referrer-policy'), 'same-origin');
    const post = (body, headers = {}) => fetch(`${base}/auditorias`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body) });
    assert.equal((await post({ url: 'http://localhost:3000' })).status, 403);
    assert.equal((await post({ token, url: 'http://localhost:3000' }, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await post({ token, url: 'http://localhost:3000' }, { origin: 'null' })).status, 403);
    const ok = await post({ token, url: 'http://localhost:3000' }, { origin: base });
    assert.equal(ok.status, 303);
    assert.equal(ok.headers.get('location'), '/auditorias/job-1');
    assert.equal(started.length, 1);
  });
});

test('maps the form to audit options', () => {
  const form = new URLSearchParams({ url: 'http://localhost:5173', start: 'npm run dev', cwd: '/tmp/site', maxPages: '5', responsive: 'quick', browser: 'on' });
  form.append('categories', 'seo');
  form.append('categories', 'responsive');
  const overrides = overridesFromForm(form, '/tmp/reports');
  assert.equal(overrides.url, 'http://localhost:5173/');
  assert.deepEqual(overrides.categories, ['seo', 'responsive']);
  assert.equal(overrides.responsive.preset, 'quick');
  assert.equal(overrides.crawl.maxPages, 5);
  assert.equal(overrides.browser, undefined);
  assert.deepEqual(overrides.lighthouse, { enabled: false });
  assert.throws(() => overridesFromForm(new URLSearchParams({ url: 'file:///etc/passwd' }), '/tmp'), /http/);
});

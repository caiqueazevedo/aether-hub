import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditOverview, AuditRun, AuditRunDetail, AuditSite } from '../../src/shared/types';
import { appendLog, normalizeUrl, summarizeReport } from '../../src/worker/audits';
import { sweep } from '../../src/worker/maintenance';
import { mintAccessJwt, mockAccessJwks } from './access';
import { call, seedAgent } from './helpers';

let auth: Record<string, string>;

beforeEach(async () => {
  await mockAccessJwks();
  auth = { 'Cf-Access-Jwt-Assertion': await mintAccessJwt(), 'Content-Type': 'application/json' };
  await env.DB.batch(['audit_reports', 'audit_runs', 'audit_runners', 'audit_sites'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
});
afterEach(() => {
  vi.restoreAllMocks();
});

const owner = (method: string, path: string, body?: unknown) =>
  call(path, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });
const runner = (token: string, path: string, body: unknown = {}) =>
  call(`/ingest/audits${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const report = (over: Record<string, unknown> = {}) => ({
  tool: { name: 'auditor', version: '0.2.0' },
  url: 'http://localhost:3000',
  startedAt: '2026-12-15T10:00:00.000Z',
  finishedAt: '2026-12-15T10:05:00.000Z',
  mode: 'browser',
  pagesAudited: [{ url: 'http://localhost:3000/', finalUrl: 'http://localhost:3000/', status: 200, title: 'Home' }],
  overall: { score: 72, grade: 'C' },
  weights: { seo: 12, security: 12 },
  categories: [
    { id: 'seo', name: 'SEO', score: 90, grade: 'A', checks: [{ id: 'seo-title', title: 'Título', weight: 5, score: 1 }] },
    { id: 'security', name: 'Segurança', score: 54.4, grade: 'D', weight: 12, checks: [{ id: 'sec-csp', title: 'CSP', weight: 3, score: 0 }] },
  ],
  improvements: [{ category: 'security', categoryName: 'Segurança', id: 'sec-csp', title: 'CSP', impact: 'high', effort: 'low', overallGain: 6 }],
  notes: [],
  outputDir: 'G:\\auditor\\reports\\2026-12-15',
  ...over,
});

async function createSite(body: Record<string, unknown> = {}) {
  const res = await owner('POST', '/api/audits/sites', { name: 'Tools Codes', url: 'http://localhost:3000', ...body });
  expect(res.status).toBe(201);
  return ((await res.json()) as { site: AuditSite }).site;
}

async function queue(slug: string, options?: unknown) {
  return owner('POST', `/api/audits/sites/${slug}/runs`, options === undefined ? {} : { options });
}

describe('audits', () => {
  it('needs Access on the owner side and an agent token on the runner side', async () => {
    expect((await call('/api/audits')).status).toBe(401);
    expect((await call('/ingest/audits/claim', { method: 'POST' })).status).toBe(401);
  });

  it('creates a site with a unique slug and rejects a non-http address', async () => {
    const a = await createSite({ startCommand: 'npm run dev', cwd: 'G:\\tools', options: { maxPages: 10, responsive: 'quick' } });
    const b = await createSite();
    expect(a.slug).toBe('tools-codes');
    expect(b.slug).toBe('tools-codes-2');
    expect(a).toMatchObject({ startCommand: 'npm run dev', cwd: 'G:\\tools', options: { maxPages: 10, responsive: 'quick' }, lastRun: null });
    expect((await owner('POST', '/api/audits/sites', { name: 'x', url: 'ftp://x' })).status).toBe(400);
    expect((await owner('POST', '/api/audits/sites', { name: 'x', url: 'http://x', options: { categories: ['nope'] } })).status).toBe(400);
  });

  it('keeps the AdSense options and hands them to the runner', async () => {
    const adsense = { phase: 2, publisherId: 'ca-pub-1234567890123456', searchConsole: 'G:\\dados\\sc', review: 'revisao.json' };
    const site = await createSite({ options: { maxPages: 5, adsense } });
    expect(site.options).toEqual({ maxPages: 5, adsense });
    const bad = (value: unknown) => owner('POST', '/api/audits/sites', { name: 'x', url: 'http://x', options: { adsense: value } });
    expect((await bad({ phase: 4 })).status).toBe(400);
    expect((await bad({ publisherId: '1234' })).status).toBe(400);
    expect((await bad({ extra: true })).status).toBe(400);

    const agent = await seedAgent({ slug: 'pc-ads' });
    const queued = await queue(site.slug);
    expect(queued.status).toBe(201);
    const claim = (await (await runner(agent.token, '/claim')).json()) as { run: { options: Record<string, unknown> } };
    expect(claim.run.options).toEqual({ maxPages: 5, adsense });

    const adsenseReport = { phase: 2, verdict: { score: 70, label: 'Corrigir primeiro' }, vetoes: [], criteria: [], review: { pending: [], confirmed: [], cleared: [] }, alerts: [] };
    const runId = ((await queued.json()) as { run: AuditRun }).run.id;
    expect((await runner(agent.token, `/${runId}/result`, { report: report({ adsense: adsenseReport }) })).status).toBe(200);
    const detail = (await (await owner('GET', `/api/audits/runs/${runId}`)).json()) as AuditRunDetail;
    expect(detail.report?.adsense).toEqual(adsenseReport);
  });

  it('runs the whole cycle: queue, claim, log, result, detail', async () => {
    const site = await createSite({ startCommand: 'npm run dev', cwd: 'G:\\site', options: { maxPages: 5 } });
    const agent = await seedAgent();

    const queued = await queue(site.slug, { responsive: 'off' });
    expect(queued.status).toBe(201);
    const { run } = (await queued.json()) as { run: AuditRun };
    expect(run).toMatchObject({ status: 'queued', origin: 'hub', requestedBy: 'caique@example.com', options: { maxPages: 5, responsive: 'off' } });
    expect((await queue(site.slug)).status).toBe(409);

    const claim = (await (await runner(agent.token, '/claim')).json()) as { run: Record<string, unknown> };
    expect(claim.run).toEqual({ id: run.id, site: site.slug, url: 'http://localhost:3000', startCommand: 'npm run dev', cwd: 'G:\\site', options: { maxPages: 5, responsive: 'off' } });
    expect(((await (await runner(agent.token, '/claim')).json()) as { run: unknown }).run).toBeNull();

    const log = await runner(agent.token, `/${run.id}/log`, { lines: ['\u001b[32mNavegando…\u001b[0m', '', 'Rodando Lighthouse…'] });
    expect(await log.json()).toEqual({ cancel: false });

    const overview = (await (await owner('GET', '/api/audits')).json()) as AuditOverview;
    expect(overview.runners.map((r) => r.slug)).toEqual([agent.slug]);
    expect(overview.runs[0]).toMatchObject({ id: run.id, status: 'running', runner: agent.slug, logTail: ['Navegando…', 'Rodando Lighthouse…'] });

    const done = await runner(agent.token, `/${run.id}/result`, { report: report() });
    expect(done.status).toBe(200);
    const finished = ((await done.json()) as { run: AuditRun }).run;
    expect(finished).toMatchObject({ status: 'done', score: 72, grade: 'C', mode: 'browser', pages: 1 });
    expect(finished.categories).toEqual([
      { id: 'seo', name: 'SEO', score: 90, grade: 'A', weight: 12 },
      { id: 'security', name: 'Segurança', score: 54, grade: 'D', weight: 12 },
    ]);

    const detail = (await (await owner('GET', `/api/audits/runs/${run.id}`)).json()) as AuditRunDetail;
    expect(detail.report?.overall.score).toBe(72);
    expect(detail.report).not.toHaveProperty('outputDir');
    expect(detail.site.lastScored?.id).toBe(run.id);
    expect(detail.previous).toBeNull();
    expect((await runner(agent.token, `/${run.id}/result`, { report: report() })).status).toBe(409);
  });

  it('only lets the runner that claimed a run report on it', async () => {
    const site = await createSite();
    const [a, b] = [await seedAgent(), await seedAgent()];
    await queue(site.slug);
    const { run } = (await (await runner(a.token, '/claim')).json()) as { run: { id: string } };
    expect((await runner(b.token, `/${run.id}/log`, { lines: ['x'] })).status).toBe(403);
    expect((await runner(b.token, `/${run.id}/result`, { error: 'x' })).status).toBe(403);
  });

  it('cancels a queued run at once and a running one through the runner', async () => {
    const site = await createSite();
    const agent = await seedAgent();
    const first = ((await (await queue(site.slug)).json()) as { run: AuditRun }).run;
    const cancelled = ((await (await owner('POST', `/api/audits/runs/${first.id}/cancel`)).json()) as { run: AuditRun }).run;
    expect(cancelled.status).toBe('cancelled');

    const second = ((await (await queue(site.slug)).json()) as { run: AuditRun }).run;
    await runner(agent.token, '/claim');
    const asked = ((await (await owner('POST', `/api/audits/runs/${second.id}/cancel`)).json()) as { run: AuditRun }).run;
    expect(asked).toMatchObject({ status: 'running', cancelRequested: true });
    expect((await (await runner(agent.token, `/${second.id}/log`, { lines: [] })).json())).toEqual({ cancel: true });
    const ended = ((await (await runner(agent.token, `/${second.id}/result`, { error: 'Interrompida pelo hub' })).json()) as { run: AuditRun }).run;
    expect(ended).toMatchObject({ status: 'cancelled', error: 'Interrompida pelo hub' });
    expect((await owner('POST', `/api/audits/runs/${second.id}/cancel`)).status).toBe(409);
  });

  it('records a failure the runner reports', async () => {
    const site = await createSite();
    const agent = await seedAgent();
    const { run } = (await (await queue(site.slug)).json()) as { run: AuditRun };
    await runner(agent.token, '/claim');
    const failed = ((await (await runner(agent.token, `/${run.id}/result`, { error: 'Nenhuma página HTML válida' })).json()) as { run: AuditRun }).run;
    expect(failed).toMatchObject({ status: 'failed', error: 'Nenhuma página HTML válida', score: null });
  });

  it('imports a report.json, matching the site by address, and links the previous run', async () => {
    const site = await createSite({ url: 'http://localhost:3000/' });
    const older = await owner('POST', '/api/audits/import', { report: report({ finishedAt: '2026-12-10T10:00:00.000Z', overall: { score: 60, grade: 'C' } }) });
    expect(older.status).toBe(201);
    const newer = ((await (await owner('POST', '/api/audits/import', { report: report() })).json()) as { run: AuditRun; site: AuditSite });
    expect(newer.site.slug).toBe(site.slug);
    expect(newer.run).toMatchObject({ origin: 'import', status: 'done', score: 72, finishedAt: Date.parse('2026-12-15T10:05:00.000Z') });

    const detail = (await (await owner('GET', `/api/audits/runs/${newer.run.id}`)).json()) as AuditRunDetail;
    expect(detail.previous?.score).toBe(60);

    const other = ((await (await owner('POST', '/api/audits/import', { report: report({ url: 'https://www.exemplo.com.br/' }) })).json()) as { site: AuditSite });
    expect(other.site).toMatchObject({ name: 'exemplo.com.br', url: 'https://www.exemplo.com.br/' });

    expect((await owner('POST', '/api/audits/import', { report: { hello: 'world' } })).status).toBe(400);
    expect((await owner('POST', '/api/audits/import', { site: 'nao-existe', report: report() })).status).toBe(404);
  });

  it('refuses a report bigger than a D1 row', async () => {
    await createSite();
    const huge = report({ notes: ['x'.repeat(2_000_000)] });
    expect((await owner('POST', '/api/audits/import', { report: huge })).status).toBe(413);
  });

  it('edits and deletes a site with its runs', async () => {
    const site = await createSite();
    const patched = ((await (await owner('PATCH', `/api/audits/sites/${site.slug}`, { name: 'Novo', startCommand: '', options: { lighthouse: false } })).json()) as { site: AuditSite }).site;
    expect(patched).toMatchObject({ slug: site.slug, name: 'Novo', startCommand: null, options: { lighthouse: false } });
    await owner('POST', '/api/audits/import', { site: site.slug, report: report() });
    expect((await owner('DELETE', `/api/audits/sites/${site.slug}`)).status).toBe(200);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM audit_runs WHERE site_id = (SELECT id FROM audit_sites WHERE slug = ?)').bind(site.slug).first()).toEqual({ n: 0 });
    expect((await owner('GET', `/api/audits/sites/${site.slug}/runs`)).status).toBe(404);
  });

  it('fails a running audit whose runner went silent', async () => {
    const site = await createSite();
    const agent = await seedAgent();
    const { run } = (await (await queue(site.slug)).json()) as { run: AuditRun };
    await runner(agent.token, '/claim');
    const result = await sweep(env.DB, Date.now() + 31 * 60_000);
    expect(result.staleAudits).toBeGreaterThanOrEqual(1);
    const detail = (await (await owner('GET', `/api/audits/runs/${run.id}`)).json()) as AuditRunDetail;
    expect(detail.run).toMatchObject({ status: 'failed', error: 'Sem sinal do executor por 30 min' });
  });
});

describe('audit helpers', () => {
  it('keeps the last 40 clean log lines', () => {
    const many = Array.from({ length: 50 }, (_, i) => `linha ${i}`);
    const tail = JSON.parse(appendLog('[]', many)) as string[];
    expect(tail).toHaveLength(40);
    expect(tail.at(-1)).toBe('linha 49');
    expect(JSON.parse(appendLog('["a"]', ['x'.repeat(400)]))[1]).toHaveLength(301);
  });

  it('treats the same address with www or a trailing slash as one site', () => {
    expect(normalizeUrl('https://www.Exemplo.com.br/')).toBe(normalizeUrl('https://exemplo.com.br'));
    expect(normalizeUrl('http://localhost:3000/a/')).toBe('http://localhost:3000/a');
  });

  it('summarizes old reports without category weights or grades', () => {
    const summary = summarizeReport({ url: 'x', overall: { score: 59.6, grade: 'D' }, categories: [{ id: 'seo', name: 'SEO', score: 81, checks: [] }] });
    expect(summary).toEqual({ score: 60, grade: 'D', mode: null, pages: null, categories: [{ id: 'seo', name: 'SEO', score: 81, grade: 'B', weight: null }] });
  });
});

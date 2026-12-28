import { Hono, type Context } from 'hono';
import { requireAccess } from '../auth';
import {
  appendLog,
  AuditOptionsSchema,
  ImportBody,
  insertSite,
  listRuns,
  LogLines,
  MAX_REPORT_BYTES,
  NewSite,
  overview,
  runById,
  runRowById,
  RunResult,
  siteBySlug,
  siteByUrl,
  siteNameFromUrl,
  siteRowById,
  siteRowBySlug,
  SitePatch,
  storableReport,
  summarizeReport,
  type AuditRunRow,
} from '../audits';
import type { HubEnv } from '../env';
import { pushToFleet } from '../fleet-room';
import type { AuditReport } from '../../shared/types';

function broadcastRun(c: Context<HubEnv>, id: string) {
  pushToFleet(c.executionCtx, c.env, async () => {
    const run = await runById(c.env.DB, id);
    return run ? [{ kind: 'audit' as const, run }] : [];
  });
}

async function body(c: Context<HubEnv>) {
  return c.req.json().catch(() => null);
}

/** Stores a finished report on a run: the summary columns for the lists, the whole JSON apart. */
async function storeReport(db: D1Database, run: AuditRunRow, report: AuditReport & Record<string, unknown>, now: number) {
  const { json } = storableReport(report);
  const summary = summarizeReport(report);
  await db.batch([
    db.prepare('INSERT OR REPLACE INTO audit_reports (run_id, report) VALUES (?, ?)').bind(run.id, json),
    db
      .prepare(
        `UPDATE audit_runs SET status = 'done', score = ?, grade = ?, mode = ?, pages = ?, categories = ?, error = NULL,
           finished_at = ?, started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ?`,
      )
      .bind(summary.score, summary.grade, summary.mode, summary.pages, JSON.stringify(summary.categories), now, now, now, run.id),
  ]);
}

function tooBig(report: Record<string, unknown>): string | null {
  const { bytes } = storableReport(report);
  return bytes > MAX_REPORT_BYTES ? `Relatório com ${Math.round(bytes / 1000)} KB passa do limite de ${MAX_REPORT_BYTES / 1000} KB` : null;
}

// --- The owner's side --------------------------------------------------------

export const auditRoutes = new Hono<HubEnv>();

auditRoutes.use('*', requireAccess);

auditRoutes.get('/', async (c) => c.json(await overview(c.env.DB, Date.now())));

auditRoutes.post('/sites', async (c) => {
  const parsed = NewSite.safeParse(await body(c));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const row = await insertSite(c.env.DB, parsed.data, Date.now());
  return c.json({ site: await siteBySlug(c.env.DB, row.slug) }, 201);
});

auditRoutes.patch('/sites/:slug', async (c) => {
  const site = await siteRowBySlug(c.env.DB, c.req.param('slug'));
  if (!site) return c.json({ error: 'Site nao encontrado' }, 404);
  const parsed = SitePatch.safeParse(await body(c));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const p = parsed.data;
  await c.env.DB.prepare(
    `UPDATE audit_sites SET name = ?, url = ?, start_command = ?, cwd = ?, options = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(
      p.name ?? site.name,
      p.url ?? site.url,
      p.startCommand !== undefined ? p.startCommand : site.start_command,
      p.cwd !== undefined ? p.cwd : site.cwd,
      p.options ? JSON.stringify(p.options) : site.options,
      Date.now(),
      site.id,
    )
    .run();
  return c.json({ site: await siteBySlug(c.env.DB, site.slug) });
});

auditRoutes.delete('/sites/:slug', async (c) => {
  const site = await siteRowBySlug(c.env.DB, c.req.param('slug'));
  if (!site) return c.json({ error: 'Site nao encontrado' }, 404);
  const running = await c.env.DB.prepare(`SELECT 1 FROM audit_runs WHERE site_id = ? AND status = 'running'`).bind(site.id).first();
  if (running) return c.json({ error: 'Ha uma auditoria rodando neste site; cancele antes de apagar' }, 409);
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM audit_reports WHERE run_id IN (SELECT id FROM audit_runs WHERE site_id = ?)').bind(site.id),
    c.env.DB.prepare('DELETE FROM audit_runs WHERE site_id = ?').bind(site.id),
    c.env.DB.prepare('DELETE FROM audit_sites WHERE id = ?').bind(site.id),
  ]);
  return c.json({ deleted: site.slug });
});

auditRoutes.get('/sites/:slug/runs', async (c) => {
  const site = await siteRowBySlug(c.env.DB, c.req.param('slug'));
  if (!site) return c.json({ error: 'Site nao encontrado' }, 404);
  return c.json({ runs: await listRuns(c.env.DB, { siteId: site.id, limit: Number(c.req.query('limit') ?? 50) }) });
});

/** Queues a run for the PC runner. One open run per site at a time. */
auditRoutes.post('/sites/:slug/runs', async (c) => {
  const site = await siteRowBySlug(c.env.DB, c.req.param('slug'));
  if (!site) return c.json({ error: 'Site nao encontrado' }, 404);
  const raw = ((await body(c)) ?? {}) as { options?: unknown };
  const parsed = AuditOptionsSchema.optional().safeParse(raw.options);
  if (!parsed.success) return c.json({ error: 'Opcoes invalidas', issues: parsed.error.issues }, 400);
  const open = await c.env.DB.prepare(`SELECT id FROM audit_runs WHERE site_id = ? AND status IN ('queued', 'running')`).bind(site.id).first<{ id: string }>();
  if (open) return c.json({ error: 'Este site ja tem uma auditoria na fila ou rodando', run: await runById(c.env.DB, open.id) }, 409);

  const options = { ...JSON.parse(site.options || '{}'), ...(parsed.data ?? {}) };
  const id = crypto.randomUUID();
  const now = Date.now();
  await c.env.DB.prepare(
    `INSERT INTO audit_runs (id, site_id, status, origin, requested_by, options, created_at, updated_at)
     VALUES (?, ?, 'queued', 'hub', ?, ?, ?, ?)`,
  )
    .bind(id, site.id, c.get('userEmail'), JSON.stringify(options), now, now)
    .run();
  broadcastRun(c, id);
  return c.json({ run: await runById(c.env.DB, id) }, 201);
});

auditRoutes.get('/runs/:id', async (c) => {
  const run = await runById(c.env.DB, c.req.param('id'));
  if (!run) return c.json({ error: 'Auditoria nao encontrada' }, 404);
  const row = (await runRowById(c.env.DB, run.id))!;
  const [site, stored, previous] = await Promise.all([
    siteBySlug(c.env.DB, run.siteSlug),
    c.env.DB.prepare('SELECT report FROM audit_reports WHERE run_id = ?').bind(run.id).first<{ report: string }>(),
    c.env.DB.prepare(
      `SELECT id FROM audit_runs WHERE site_id = ? AND status = 'done' AND id <> ? AND COALESCE(finished_at, created_at) < ?
       ORDER BY COALESCE(finished_at, created_at) DESC LIMIT 1`,
    )
      .bind(row.site_id, run.id, run.finishedAt ?? run.createdAt)
      .first<{ id: string }>(),
  ]);
  let report: AuditReport | null = null;
  if (stored) {
    try {
      report = JSON.parse(stored.report) as AuditReport;
    } catch {
      report = null;
    }
  }
  return c.json({ run, site, report, previous: previous ? await runById(c.env.DB, previous.id) : null });
});

auditRoutes.post('/runs/:id/cancel', async (c) => {
  const row = await runRowById(c.env.DB, c.req.param('id'));
  if (!row) return c.json({ error: 'Auditoria nao encontrada' }, 404);
  const now = Date.now();
  if (row.status === 'queued') {
    await c.env.DB.prepare(`UPDATE audit_runs SET status = 'cancelled', finished_at = ?, updated_at = ? WHERE id = ? AND status = 'queued'`)
      .bind(now, now, row.id)
      .run();
  } else if (row.status === 'running') {
    // The runner reads this in the answer to its next log batch and stops the CLI.
    await c.env.DB.prepare('UPDATE audit_runs SET cancel_requested = 1, updated_at = ? WHERE id = ?').bind(now, row.id).run();
  } else {
    return c.json({ error: 'Esta auditoria ja terminou' }, 409);
  }
  broadcastRun(c, row.id);
  return c.json({ run: await runById(c.env.DB, row.id) });
});

auditRoutes.delete('/runs/:id', async (c) => {
  const row = await runRowById(c.env.DB, c.req.param('id'));
  if (!row) return c.json({ error: 'Auditoria nao encontrada' }, 404);
  if (row.status === 'running') return c.json({ error: 'Cancele a auditoria antes de apagar' }, 409);
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM audit_reports WHERE run_id = ?').bind(row.id),
    c.env.DB.prepare('DELETE FROM audit_runs WHERE id = ?').bind(row.id),
  ]);
  return c.json({ deleted: row.id });
});

/** A report.json produced elsewhere (the auditor's own UI, a CI run): stored as a finished run. */
auditRoutes.post('/import', async (c) => {
  const parsed = ImportBody.safeParse(await body(c));
  if (!parsed.success) return c.json({ error: 'Nao parece um report.json do auditor', issues: parsed.error.issues }, 400);
  const report = parsed.data.report as AuditReport & Record<string, unknown>;
  const big = tooBig(report);
  if (big) return c.json({ error: big }, 413);

  const now = Date.now();
  let site = parsed.data.site ? await siteRowBySlug(c.env.DB, parsed.data.site) : await siteByUrl(c.env.DB, report.url);
  if (parsed.data.site && !site) return c.json({ error: 'Site nao encontrado' }, 404);
  site ??= await insertSite(c.env.DB, { name: siteNameFromUrl(report.url), url: report.url, startCommand: null, cwd: null, options: {} }, now);

  const finished = Date.parse(String(report.finishedAt ?? ''));
  const started = Date.parse(String(report.startedAt ?? ''));
  const at = Number.isFinite(finished) ? finished : now;
  const id = crypto.randomUUID();
  await c.env.DB.prepare(
    `INSERT INTO audit_runs (id, site_id, status, origin, requested_by, created_at, started_at, finished_at, updated_at)
     VALUES (?, ?, 'running', 'import', ?, ?, ?, ?, ?)`,
  )
    .bind(id, site.id, c.get('userEmail'), at, Number.isFinite(started) ? started : at, at, now)
    .run();
  const row = (await runRowById(c.env.DB, id))!;
  await storeReport(c.env.DB, row, report, at);
  await c.env.DB.prepare('UPDATE audit_runs SET updated_at = ? WHERE id = ?').bind(now, id).run();
  broadcastRun(c, id);
  return c.json({ run: await runById(c.env.DB, id), site: await siteBySlug(c.env.DB, site.slug) }, 201);
});

// --- The PC runner's side, under /ingest (agent token already checked) --------

export const auditIngestRoutes = new Hono<HubEnv>();

/** Hands the oldest queued run to this runner; the claim also counts as its heartbeat. */
auditIngestRoutes.post('/claim', async (c) => {
  const agent = c.get('agent');
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO audit_runners (agent_id, seen_at) VALUES (?, ?) ON CONFLICT (agent_id) DO UPDATE SET seen_at = excluded.seen_at').bind(agent.id, now),
    c.env.DB.prepare('UPDATE agents SET last_seen_at = ? WHERE id = ?').bind(now, agent.id),
  ]);
  const next = await c.env.DB.prepare(`SELECT id FROM audit_runs WHERE status = 'queued' ORDER BY created_at LIMIT 1`).first<{ id: string }>();
  if (!next) return c.json({ run: null });
  const claimed = await c.env.DB.prepare(
    `UPDATE audit_runs SET status = 'running', runner_id = ?, started_at = ?, updated_at = ? WHERE id = ? AND status = 'queued' RETURNING *`,
  )
    .bind(agent.id, now, now, next.id)
    .first<AuditRunRow>();
  if (!claimed) return c.json({ run: null });
  const site = (await siteRowById(c.env.DB, claimed.site_id))!;
  broadcastRun(c, claimed.id);
  return c.json({
    run: {
      id: claimed.id,
      site: site.slug,
      url: site.url,
      startCommand: site.start_command,
      cwd: site.cwd,
      options: JSON.parse(claimed.options || '{}'),
    },
  });
});

async function ownRun(c: Context<HubEnv>): Promise<AuditRunRow | Response> {
  const row = await runRowById(c.env.DB, c.req.param('id') ?? '');
  if (!row) return c.json({ error: 'Auditoria nao encontrada' }, 404);
  if (row.runner_id !== c.get('agent').id) return c.json({ error: 'Esta auditoria e de outro executor' }, 403);
  return row;
}

auditIngestRoutes.post('/:id/log', async (c) => {
  const row = await ownRun(c);
  if (row instanceof Response) return row;
  const parsed = LogLines.safeParse(await body(c));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  if (row.status !== 'running') return c.json({ cancel: true });
  // An empty batch is the runner's heartbeat while the CLI is quiet.
  await c.env.DB.prepare('UPDATE audit_runs SET log_tail = ?, updated_at = ? WHERE id = ?')
    .bind(appendLog(row.log_tail, parsed.data.lines), Date.now(), row.id)
    .run();
  if (parsed.data.lines.length) broadcastRun(c, row.id);
  return c.json({ cancel: row.cancel_requested === 1 });
});

auditIngestRoutes.post('/:id/result', async (c) => {
  const row = await ownRun(c);
  if (row instanceof Response) return row;
  if (row.status !== 'running') return c.json({ error: 'Esta auditoria nao esta rodando' }, 409);
  const raw = await body(c);
  const parsed = RunResult.safeParse(raw);
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const now = Date.now();
  if ('report' in parsed.data) {
    const report = parsed.data.report as AuditReport & Record<string, unknown>;
    const big = tooBig(report);
    if (big) return c.json({ error: big }, 413);
    await storeReport(c.env.DB, row, report, now);
  } else {
    const status = parsed.data.cancelled || row.cancel_requested === 1 ? 'cancelled' : 'failed';
    await c.env.DB.prepare('UPDATE audit_runs SET status = ?, error = ?, finished_at = ?, updated_at = ? WHERE id = ?')
      .bind(status, parsed.data.error, now, now, row.id)
      .run();
  }
  broadcastRun(c, row.id);
  return c.json({ run: await runById(c.env.DB, row.id) });
});


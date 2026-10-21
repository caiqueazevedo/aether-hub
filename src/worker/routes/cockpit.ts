import { Hono } from 'hono';
import { requireAccess } from '../auth';
import { MAX_SNAPSHOT_BYTES, nightSummary, OpsReport, PortfolioReport, readOps, readPortfolio, replacePortfolio, storeSnapshot } from '../cockpit';
import type { HubEnv } from '../env';
import { pushToFleet } from '../fleet-room';

const SOURCE = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** The PC's side, under /ingest (the agent token already checked). */
export const cockpitIngestRoutes = new Hono<HubEnv>();

cockpitIngestRoutes.put('/portfolio', async (c) => {
  const parsed = PortfolioReport.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const agent = c.get('agent');
  const now = Date.now();
  await replacePortfolio(c.env.DB, parsed.data, now);
  await c.env.DB.prepare('UPDATE agents SET last_seen_at = ? WHERE id = ?').bind(now, agent.id).run();
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'portfolio', portfolio: await readPortfolio(c.env.DB) }]);
  return c.json({ apps: parsed.data.apps.length });
});

cockpitIngestRoutes.put('/ops/:source', async (c) => {
  const source = c.req.param('source');
  if (!SOURCE.test(source)) return c.json({ error: 'Fonte invalida' }, 400);
  const raw = await c.req.text();
  if (raw.length > MAX_SNAPSHOT_BYTES) return c.json({ error: 'Snapshot grande demais' }, 413);
  let body: unknown = null;
  try {
    body = JSON.parse(raw);
  } catch {
    // Falls through to the schema error below.
  }
  const parsed = OpsReport.safeParse(body);
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const agent = c.get('agent');
  const now = Date.now();
  await storeSnapshot(c.env.DB, source, parsed.data, now);
  await c.env.DB.prepare('UPDATE agents SET last_seen_at = ? WHERE id = ?').bind(now, agent.id).run();
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'ops', ops: await readOps(c.env.DB, source, Date.now()) }]);
  return c.json({ ok: true });
});

/** The owner's side. */
export const cockpitRoutes = new Hono<HubEnv>();

cockpitRoutes.use('*', requireAccess);

cockpitRoutes.get('/portfolio', async (c) => c.json({ portfolio: await readPortfolio(c.env.DB) }));

cockpitRoutes.get('/ops/:source', async (c) => {
  const source = c.req.param('source');
  if (!SOURCE.test(source)) return c.json({ error: 'Fonte invalida' }, 400);
  return c.json({ ops: await readOps(c.env.DB, source, Date.now()) });
});

/** Defaults to the last 12 hours: run in the morning, it covers the night. */
cockpitRoutes.get('/ops/:source/resumo', async (c) => {
  const source = c.req.param('source');
  if (!SOURCE.test(source)) return c.json({ error: 'Fonte invalida' }, 400);
  const now = Date.now();
  const since = Number(c.req.query('since') ?? now - 12 * 3_600_000);
  if (!Number.isFinite(since)) return c.json({ error: 'since invalido' }, 400);
  return c.json({ summary: await nightSummary(c.env.DB, source, since, now) });
});

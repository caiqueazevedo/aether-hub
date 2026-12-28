import { Hono } from 'hono';
import { requireAccess } from '../auth';
import { agentBySlug, summarize } from '../db';
import type { HubEnv } from '../env';
import { pushToFleet } from '../fleet-room';
import { actionPatch, listServices, ServiceReport, storeReport, type ServiceAction, type ServiceRow } from '../services';

/** The supervisor's side, under /ingest (the agent token already checked): report, and read back the control. */
export const serviceIngestRoutes = new Hono<HubEnv>();

serviceIngestRoutes.put('/', async (c) => {
  const parsed = ServiceReport.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const agent = c.get('agent');
  const now = Date.now();
  await storeReport(c.env.DB, agent.id, parsed.data, now);
  const services = await listServices(c.env.DB, agent.id);

  // The report doubles as the heartbeat, so the agent's card is refreshed too.
  pushToFleet(c.executionCtx, c.env, async () => [
    { kind: 'services', agentId: agent.id, services },
    { kind: 'agent', agent: await summarize(c.env.DB, { ...agent, last_seen_at: now }) },
  ]);
  return c.json({
    services: services.map((s) => ({ name: s.name, desired: s.desired, desiredAt: s.desiredAt, restartRequestedAt: s.restartRequestedAt })),
  });
});

/** The owner's side: see every service, and switch or restart one. */
export const serviceRoutes = new Hono<HubEnv>();

serviceRoutes.use('*', requireAccess);

serviceRoutes.get('/', async (c) => c.json({ services: await listServices(c.env.DB) }));

serviceRoutes.post('/:agent/:name/:action{start|stop|restart}', async (c) => {
  const agent = await agentBySlug(c.env.DB, c.req.param('agent'));
  if (!agent) return c.json({ error: 'Agente nao encontrado' }, 404);
  const name = c.req.param('name');
  const row = await c.env.DB.prepare('SELECT stoppable FROM services WHERE agent_id = ? AND name = ?').bind(agent.id, name).first<Pick<ServiceRow, 'stoppable'>>();
  if (!row) return c.json({ error: 'Servico nao encontrado' }, 404);

  const patch = actionPatch(row, c.req.param('action') as ServiceAction, Date.now());
  if (!patch) return c.json({ error: 'Este servico so pode ser reiniciado pelo hub; desligar e pelo PC (plantao stop)' }, 409);
  await c.env.DB.prepare(`UPDATE services SET ${patch.sql} WHERE agent_id = ? AND name = ?`)
    .bind(...patch.binds, agent.id, name)
    .run();

  const services = await listServices(c.env.DB, agent.id);
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'services', agentId: agent.id, services }]);
  return c.json({ service: services.find((s) => s.name === name) });
});

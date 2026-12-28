import { Activity, reportActivity } from '../agent-activity';
import { Hono } from 'hono';
import { requireAgent } from '../auth';
import { auditIngestRoutes } from './audits';
import { summarize } from '../db';
import type { HubEnv } from '../env';
import { pushToFleet } from '../fleet-room';
import { IngestBody, ingest } from '../ingest';
import { boardIngestRoutes, chatIngestRoutes, mcpIngestRoutes } from './chat';
import { cockpitIngestRoutes } from './cockpit';
import { serviceIngestRoutes } from './services';
import { teamRoutes } from './team';

export const ingestRoutes = new Hono<HubEnv>();

ingestRoutes.use('*', requireAgent);

ingestRoutes.route('/team', teamRoutes);
ingestRoutes.route('/services', serviceIngestRoutes);
ingestRoutes.route('/chat', chatIngestRoutes);
ingestRoutes.route('/board', boardIngestRoutes);
ingestRoutes.route('/mcp', mcpIngestRoutes);
ingestRoutes.route('/cockpit', cockpitIngestRoutes);
ingestRoutes.route('/audits', auditIngestRoutes);

/**
 * The control answer rides on every ingest response, so an agent that reports
 * learns about a pause or cancel without a second round trip.
 */
function controlFor(desiredState: string, cancelRequested: boolean) {
  return { desiredState, cancel: cancelRequested };
}

ingestRoutes.post('/events', async (c) => {
  const parsed = IngestBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);

  const agent = c.get('agent');
  const now = Date.now();
  const result = await ingest(c.env.DB, agent, parsed.data, now);

  // ingest() just set last_seen_at to `now`; no need to read the row back.
  const seen = { ...agent, last_seen_at: now };
  pushToFleet(c.executionCtx, c.env, async () => [
    { kind: 'events', agentSlug: agent.slug, run: result.run, events: result.events },
    { kind: 'agent', agent: await summarize(c.env.DB, seen) },
    ...(result.talk.length ? [{ kind: 'talk' as const, talk: result.talk }] : []),
  ]);

  return c.json({ runId: result.run.id, control: controlFor(agent.desired_state, result.run.cancelRequested) }, 202);
});

ingestRoutes.post('/heartbeat', async (c) => {
  const agent = c.get('agent');
  const now = Date.now();
  await c.env.DB.prepare('UPDATE agents SET last_seen_at = ? WHERE id = ?').bind(now, agent.id).run();
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'agent', agent: await summarize(c.env.DB, { ...agent, last_seen_at: now }) }]);
  return c.json({ control: controlFor(agent.desired_state, false) });
});

/** What the agent should be doing: its desired state and which of its runs to abort. */
ingestRoutes.get('/control', async (c) => {
  const agent = c.get('agent');
  const { results } = await c.env.DB.prepare(
    `SELECT external_id FROM runs WHERE agent_id = ? AND status = 'running' AND cancel_requested = 1`,
  )
    .bind(agent.id)
    .all<{ external_id: string }>();
  return c.json({ desiredState: agent.desired_state, cancelExternalIds: results.map((r) => r.external_id) });
});

ingestRoutes.post('/agent/activity', async (c) => {
  const parsed = Activity.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Atividade inválida' }, 400);
  return c.json(await reportActivity(c.executionCtx, c.env, c.get('agent'), parsed.data));
});

import { profileRoutes } from './agent-profile';
import { Hono } from 'hono';
import { z } from 'zod';
import { AGENT_ICONS } from '../../shared/types';
import { listTalk } from '../ingest';
import { generateAgentToken, requireAccess, sha256Hex } from '../auth';
import { agentBySlug, summarize, summarizeAll, toEvent, toRun } from '../db';
import type { AgentRow, EventRow, HubEnv, RunRow } from '../env';
import { parentError, ParentRef } from '../hierarchy';
import { resolveSegment, SegmentRef } from '../segments';
import { DASH_MULTICHAT_TAG, fleetRoom, joinRoom, pushToFleet } from '../fleet-room';
import { touchMember } from '../presence';
import { dayRange, localDate, monthRange } from '../time';

export const apiRoutes = new Hono<HubEnv>();

apiRoutes.use('*', requireAccess);
apiRoutes.route('/agents/:slug/profile', profileRoutes);

apiRoutes.get('/ws', async (c) => {
  if (c.req.header('Upgrade') !== 'websocket') return c.json({ error: 'Esperado WebSocket' }, 426);
  // A client cannot pick its own room tag: the dashboard's socket is always untagged.
  const email = c.get('userEmail');
  await touchMember(c.env.DB, email, Date.now());
  return joinRoom(c.env, c.req.raw, { kind: 'human', id: email, name: email }, c.req.query('scope') === 'all' ? DASH_MULTICHAT_TAG : undefined);
});

apiRoutes.get('/agents', async (c) => {
  return c.json({ agents: await summarizeAll(c.env.DB) });
});

/** Who has talked to whom, ever; the graph decides what is recent from `lastAt`. */
apiRoutes.get('/links', async (c) => {
  return c.json({ talk: await listTalk(c.env.DB) });
});

const NewAgent = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,48}$/),
  name: z.string().min(1).max(80),
  kind: z.enum(['runtime', 'claude-code']),
  project: z.string().max(80).default(''),
  description: z.string().max(500).default(''),
  heartbeatTtlS: z.number().int().positive().nullable().default(null),
  segment: SegmentRef,
  /** Slug of the agent this one answers to (an orchestrator over its subagents). */
  parent: ParentRef,
  icon: z.enum(AGENT_ICONS).nullable().optional(),
  /**
   * Whether start/pause/off apply. Defaults to runtime-only; a runtime agent
   * that is driven by another (a team's subagent) registers with `false`.
   */
  controllable: z.boolean().optional(),
});

/** Registers an agent. The token is returned once and only its hash is kept. */
apiRoutes.post('/agents', async (c) => {
  const parsed = NewAgent.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const a = parsed.data;
  const segment = await resolveSegment(c.env.DB, a.segment);
  if (!segment.ok) return c.json({ error: segment.error }, 400);
  const parent = await parentError(c.env.DB, a.slug, a.parent);
  if (parent) return c.json({ error: parent }, 400);

  const token = generateAgentToken();
  const now = Date.now();
  const row = await c.env.DB.prepare(
    `INSERT INTO agents (id, slug, name, kind, project, description, controllable, heartbeat_ttl_s, token_hash, segment_id, parent_slug, icon, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (slug) DO NOTHING
     RETURNING *`,
  )
    .bind(
      crypto.randomUUID(),
      a.slug,
      a.name,
      a.kind,
      a.project,
      a.description,
      // Claude Code subagents run on the developer's machine; the hub can only watch them.
      a.kind === 'runtime' && a.controllable !== false ? 1 : 0,
      a.heartbeatTtlS,
      await sha256Hex(token),
      segment.id ?? null,
      a.parent ?? null,
      a.icon ?? null,
      now,
      now,
    )
    .first<AgentRow>();
  // Checked by the insert itself: a separate SELECT first let two concurrent
  // registrations both pass, and the loser hit UNIQUE as a 500.
  if (!row) return c.json({ error: 'Slug ja existe' }, 409);

  return c.json({ agent: await summarize(c.env.DB, row), token }, 201);
});

const NewCollector = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,48}$/),
  project: z.string().min(1).max(80),
  /** Subagents this collector creates are born in this segment. */
  segment: SegmentRef,
});

/** Registers a project's Claude Code hooks. Like agents, the token is shown once. */
apiRoutes.post('/collectors', async (c) => {
  const parsed = NewCollector.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const segment = await resolveSegment(c.env.DB, parsed.data.segment);
  if (!segment.ok) return c.json({ error: segment.error }, 400);
  const token = generateAgentToken();
  const row = await c.env.DB.prepare(
    `INSERT INTO collectors (id, slug, project, token_hash, segment_id, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (slug) DO NOTHING RETURNING slug, project`,
  )
    .bind(crypto.randomUUID(), parsed.data.slug, parsed.data.project, await sha256Hex(token), segment.id ?? null, Date.now())
    .first<{ slug: string; project: string }>();
  if (!row) return c.json({ error: 'Slug ja existe' }, 409);
  return c.json({ collector: row, token }, 201);
});

const MoveBody = z.object({ segment: z.string().min(1).nullable() });

/** Points an existing collector at a segment; only subagents created from now on inherit it. */
apiRoutes.patch('/collectors/:slug', async (c) => {
  const parsed = MoveBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido' }, 400);
  const segment = await resolveSegment(c.env.DB, parsed.data.segment);
  if (!segment.ok) return c.json({ error: segment.error }, 400);
  const row = await c.env.DB.prepare('UPDATE collectors SET segment_id = ? WHERE slug = ? RETURNING slug, project')
    .bind(segment.id ?? null, c.req.param('slug'))
    .first<{ slug: string; project: string }>();
  if (!row) return c.json({ error: 'Coletor nao encontrado' }, 404);
  return c.json({ collector: { ...row, segment: parsed.data.segment } });
});

const AgentPatch = z
  .object({
    /** A slug moves the agent; `null` releases it to "Sem segmento"; absent leaves it where it is. */
    segment: z.string().min(1).nullable().optional(),
    /** A slug hangs the agent below that one; `null` makes it a top of its segment. */
    parent: ParentRef,
    /** null goes back to the kind's icon. */
    icon: z.enum(AGENT_ICONS).nullable().optional(),
    name: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().max(500).optional(),
  })
  .refine((p) => Object.keys(p).length > 0, { message: 'nada para alterar' });

/**
 * Moves, re-parents or renames an agent. Renaming keeps the slug, token and history — how
 * the team's orchestrator became "Tech-lead" without losing its runs.
 */
apiRoutes.patch('/agents/:slug', async (c) => {
  const agent = await agentBySlug(c.env.DB, c.req.param('slug'));
  if (!agent) return c.json({ error: 'Agente nao encontrado' }, 404);
  const parsed = AgentPatch.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido' }, 400);
  const p = parsed.data;
  const segment = await resolveSegment(c.env.DB, p.segment);
  if (!segment.ok) return c.json({ error: segment.error }, 400);
  const parent = await parentError(c.env.DB, agent.slug, p.parent);
  if (parent) return c.json({ error: parent }, 400);

  const now = Date.now();
  const row = await c.env.DB.prepare(
    `UPDATE agents SET
       segment_id = CASE WHEN ? THEN ? ELSE segment_id END,
       parent_slug = CASE WHEN ? THEN ? ELSE parent_slug END,
       icon = CASE WHEN ? THEN ? ELSE icon END,
       name = COALESCE(?, name),
       description = COALESCE(?, description),
       updated_at = ?
     WHERE id = ? RETURNING *`,
  )
    .bind(segment.id !== undefined ? 1 : 0, segment.id ?? null, p.parent !== undefined ? 1 : 0, p.parent ?? null, p.icon !== undefined ? 1 : 0, p.icon ?? null, p.name ?? null, p.description ?? null, now, agent.id)
    .first<AgentRow>();
  const summary = await summarize(c.env.DB, row!);
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'agent', agent: summary }]);
  return c.json({ agent: summary });
});

apiRoutes.get('/agents/:slug', async (c) => {
  const agent = await agentBySlug(c.env.DB, c.req.param('slug'));
  if (!agent) return c.json({ error: 'Agente nao encontrado' }, 404);
  return c.json({ agent: await summarize(c.env.DB, agent) });
});

/**
 * Issues a fresh token for an existing agent; the old one stops working at
 * once. How a team whose saved tokens fell out of step with this database
 * (another hub instance issued them) gets back in without losing the
 * agent's history. Shown once, like at registration.
 */
apiRoutes.post('/agents/:slug/token', async (c) => {
  const agent = await agentBySlug(c.env.DB, c.req.param('slug'));
  if (!agent) return c.json({ error: 'Agente nao encontrado' }, 404);
  const token = generateAgentToken();
  await c.env.DB.prepare('UPDATE agents SET token_hash = ?, updated_at = ? WHERE id = ?').bind(await sha256Hex(token), Date.now(), agent.id).run();
  return c.json({ token });
});

/**
 * Removes an agent. It is archived, not erased: runs, events, chat messages,
 * issues and decisions keep pointing at it, so the history still reads who
 * did what. From now on its token stops working, it leaves every list, room
 * and the graph, its running runs are cancelled and its subordinates become
 * tops of their segment. The slug stays taken.
 */
apiRoutes.delete('/agents/:slug', async (c) => {
  const agent = await agentBySlug(c.env.DB, c.req.param('slug'));
  if (!agent) return c.json({ error: 'Agente nao encontrado' }, 404);
  const now = Date.now();
  await c.env.DB.batch([
    // Never a SHA-256 hex, so no bearer token can match it again.
    c.env.DB.prepare(
      `UPDATE agents SET archived_at = ?, token_hash = ?, desired_state = 'off', parent_slug = NULL,
         activity_state = NULL, activity_expires_at = NULL, updated_at = ?
       WHERE id = ?`,
    ).bind(now, `revoked:${crypto.randomUUID()}`, now, agent.id),
    c.env.DB.prepare(`UPDATE runs SET status = 'cancelled', cancel_requested = 1, ended_at = ? WHERE agent_id = ? AND status = 'running'`).bind(now, agent.id),
    c.env.DB.prepare('UPDATE agents SET parent_slug = NULL, updated_at = ? WHERE parent_slug = ?').bind(now, agent.slug),
    c.env.DB.prepare('DELETE FROM chat_room_agents WHERE agent_id = ?').bind(agent.id),
    c.env.DB.prepare('DELETE FROM audit_runners WHERE agent_id = ?').bind(agent.id),
  ]);
  c.executionCtx.waitUntil(fleetRoom(c.env).disconnect('agent', agent.slug).catch(() => 0));
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'agent-removed', id: agent.id, slug: agent.slug }]);
  return c.json({ removed: { slug: agent.slug, archivedAt: now } });
});

const StateBody = z.object({ state: z.enum(['online', 'paused', 'off']) });

/**
 * Start / pause / shut down. `off` also flags the running run for cancellation;
 * the agent sees it on its next control read or ingest response.
 */
apiRoutes.post('/agents/:slug/state', async (c) => {
  const agent = await agentBySlug(c.env.DB, c.req.param('slug'));
  if (!agent) return c.json({ error: 'Agente nao encontrado' }, 404);
  if (agent.controllable !== 1) return c.json({ error: 'Este agente so pode ser observado' }, 409);
  const parsed = StateBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Estado invalido' }, 400);
  const { state } = parsed.data;

  const now = Date.now();
  const stmts = [c.env.DB.prepare('UPDATE agents SET desired_state = ?, updated_at = ? WHERE id = ?').bind(state, now, agent.id)];
  if (state === 'off') {
    stmts.push(c.env.DB.prepare(`UPDATE runs SET cancel_requested = 1 WHERE agent_id = ? AND status = 'running'`).bind(agent.id));
  } else {
    // Turning back on withdraws a cancel the agent has not acted on yet.
    stmts.push(c.env.DB.prepare(`UPDATE runs SET cancel_requested = 0 WHERE agent_id = ? AND status = 'running'`).bind(agent.id));
  }
  await c.env.DB.batch(stmts);

  const summary = await summarize(c.env.DB, { ...agent, desired_state: state, updated_at: now });
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'agent', agent: summary }]);
  return c.json({ agent: summary });
});

apiRoutes.get('/agents/:slug/runs', async (c) => {
  const agent = await agentBySlug(c.env.DB, c.req.param('slug'));
  if (!agent) return c.json({ error: 'Agente nao encontrado' }, 404);
  const date = c.req.query('date') ?? localDate(Date.now());
  let range: [number, number];
  try {
    range = dayRange(date);
  } catch {
    return c.json({ error: 'Data invalida' }, 400);
  }
  const { results } = await c.env.DB.prepare(
    `SELECT * FROM runs WHERE agent_id = ? AND started_at >= ? AND started_at < ? ORDER BY started_at DESC`,
  )
    .bind(agent.id, range[0], range[1])
    .all<RunRow>();
  return c.json({ date, runs: results.map(toRun) });
});

apiRoutes.get('/agents/:slug/days', async (c) => {
  const agent = await agentBySlug(c.env.DB, c.req.param('slug'));
  if (!agent) return c.json({ error: 'Agente nao encontrado' }, 404);
  const month = c.req.query('month') ?? localDate(Date.now()).slice(0, 7);
  let range: [number, number];
  try {
    range = monthRange(month);
  } catch {
    return c.json({ error: 'Mes invalido' }, 400);
  }
  const { results } = await c.env.DB.prepare(
    `SELECT started_at, status FROM runs WHERE agent_id = ? AND started_at >= ? AND started_at < ?`,
  )
    .bind(agent.id, range[0], range[1])
    .all<{ started_at: number; status: string }>();

  const days: Record<string, { runs: number; failures: number }> = {};
  for (const r of results) {
    const d = localDate(r.started_at);
    days[d] ??= { runs: 0, failures: 0 };
    days[d].runs++;
    if (r.status === 'failed') days[d].failures++;
  }
  return c.json({ month, days });
});

apiRoutes.get('/agents/:slug/search', async (c) => {
  const agent = await agentBySlug(c.env.DB, c.req.param('slug'));
  if (!agent) return c.json({ error: 'Agente nao encontrado' }, 404);
  const q = (c.req.query('q') ?? '').trim();
  const date = c.req.query('date') ?? localDate(Date.now());
  if (q.length < 2) return c.json({ events: [] });
  let range: [number, number];
  try {
    range = dayRange(date);
  } catch {
    return c.json({ error: 'Data invalida' }, 400);
  }
  const escaped = q.replace(/[\\%_]/g, (ch) => `\\${ch}`);
  const { results } = await c.env.DB.prepare(
    `SELECT * FROM events WHERE agent_id = ? AND ts >= ? AND ts < ? AND message LIKE ? ESCAPE '\\'
     ORDER BY ts DESC LIMIT 200`,
  )
    .bind(agent.id, range[0], range[1], `%${escaped}%`)
    .all<EventRow>();
  return c.json({ events: results.map(toEvent) });
});

apiRoutes.get('/runs/:id/events', async (c) => {
  const after = Number(c.req.query('after') ?? 0) || 0;
  const limit = Math.min(Number(c.req.query('limit') ?? 500) || 500, 1000);
  const { results } = await c.env.DB.prepare(`SELECT * FROM events WHERE run_id = ? AND id > ? ORDER BY id LIMIT ?`)
    .bind(c.req.param('id'), after, limit)
    .all<EventRow>();
  return c.json({ events: results.map(toEvent), hasMore: results.length === limit });
});

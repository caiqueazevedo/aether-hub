import { AGENT_ICONS, type AgentEvent, type AgentIcon, type AgentSummary, type EventLevel, type EventType, type Run } from '../shared/types';
import type { AgentRow, EventRow, RunRow } from './env';
import { deriveStatus } from './status';
import { dayRange, localDate } from './time';

export function toRun(row: RunRow): Run {
  return {
    id: row.id,
    agentId: row.agent_id,
    externalId: row.external_id,
    title: row.title,
    status: row.status,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    lastEventAt: row.last_event_at,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    costUsd: row.cost_usd,
    summary: row.summary,
    cancelRequested: row.cancel_requested === 1,
  };
}

export function toEvent(row: EventRow): AgentEvent {
  let payload: unknown = null;
  if (row.payload !== null) {
    try {
      payload = JSON.parse(row.payload);
    } catch {
      payload = row.payload;
    }
  }
  return {
    id: row.id,
    runId: row.run_id,
    agentId: row.agent_id,
    ts: row.ts,
    type: row.type as EventType,
    level: row.level as EventLevel,
    message: row.message,
    payload,
  };
}

interface DayStats {
  runs: number;
  failures: number;
  cost: number;
}

const NO_STATS: DayStats = { runs: 0, failures: 0, cost: 0 };

/** One agent's card: three indexed reads in one round trip. */
export async function summarize(db: D1Database, agent: AgentRow, now = Date.now()): Promise<AgentSummary> {
  const [start, end] = dayRange(localDate(now));
  const [active, last, today] = await db.batch([
    db.prepare(`SELECT * FROM runs WHERE agent_id = ? AND status = 'running' ORDER BY started_at DESC LIMIT 1`).bind(agent.id),
    db.prepare(`SELECT * FROM events WHERE agent_id = ? ORDER BY id DESC LIMIT 1`).bind(agent.id),
    db
      .prepare(
        `SELECT COUNT(*) AS runs,
                COALESCE(SUM(status = 'failed'), 0) AS failures,
                COALESCE(SUM(cost_usd), 0) AS cost
           FROM runs WHERE agent_id = ? AND started_at >= ? AND started_at < ?`,
      )
      .bind(agent.id, start, end),
  ]);

  return buildSummary(
    agent,
    (active.results[0] as RunRow | undefined) ?? null,
    (last.results[0] as EventRow | undefined) ?? null,
    (today.results[0] as DayStats | undefined) ?? NO_STATS,
    now,
  );
}

/**
 * Every agent's card in four queries total, whatever the fleet size. Calling
 * summarize() per agent cost 3 queries each — past ~16 agents that alone hits
 * the Free plan's 50-queries-per-invocation cap.
 */
export async function summarizeAll(db: D1Database, now = Date.now()): Promise<AgentSummary[]> {
  const [start, end] = dayRange(localDate(now));
  const [agents, active, last, today] = await db.batch([
    db.prepare('SELECT * FROM agents WHERE archived_at IS NULL ORDER BY name'),
    db.prepare(`SELECT * FROM runs WHERE status = 'running' ORDER BY started_at DESC`),
    db.prepare(
      `SELECT e.* FROM events e
         JOIN (SELECT agent_id, MAX(id) AS id FROM events GROUP BY agent_id) latest ON latest.id = e.id`,
    ),
    db
      .prepare(
        `SELECT agent_id, COUNT(*) AS runs,
                COALESCE(SUM(status = 'failed'), 0) AS failures,
                COALESCE(SUM(cost_usd), 0) AS cost
           FROM runs WHERE started_at >= ? AND started_at < ?
          GROUP BY agent_id`,
      )
      .bind(start, end),
  ]);

  const activeBy = new Map<string, RunRow>();
  // Newest first, so the first one seen per agent wins — same pick as summarize().
  for (const r of active.results as RunRow[]) if (!activeBy.has(r.agent_id)) activeBy.set(r.agent_id, r);
  const lastBy = new Map((last.results as EventRow[]).map((e) => [e.agent_id, e]));
  const statsBy = new Map((today.results as (DayStats & { agent_id: string })[]).map((s) => [s.agent_id, s]));

  return (agents.results as AgentRow[]).map((a) =>
    buildSummary(a, activeBy.get(a.id) ?? null, lastBy.get(a.id) ?? null, statsBy.get(a.id) ?? NO_STATS, now),
  );
}

function buildSummary(agent: AgentRow, activeRow: RunRow | null, lastRow: EventRow | null, stats: DayStats, now: number): AgentSummary {
  return {
    id: agent.id,
    slug: agent.slug,
    name: agent.name,
    kind: agent.kind,
    project: agent.project,
    segmentId: agent.segment_id ?? null,
    parentSlug: agent.parent_slug ?? null,
    icon: (AGENT_ICONS as readonly string[]).includes(agent.icon ?? '') ? (agent.icon as AgentIcon) : null,
    description: agent.description,
    controllable: agent.controllable === 1,
    desiredState: agent.desired_state,
    status: deriveStatus(
      {
        kind: agent.kind,
        desiredState: agent.desired_state,
        hasRunningRun: activeRow !== null,
        heartbeatTtlS: agent.heartbeat_ttl_s,
        lastSeenAt: agent.last_seen_at,
      },
      now,
    ),
    paused: agent.desired_state === 'paused',
    lastSeenAt: agent.last_seen_at,
    activeRun: activeRow ? toRun(activeRow) : null,
    lastEvent: lastRow ? toEvent(lastRow) : null,
    today: { runs: stats.runs, failures: stats.failures, costUsd: stats.cost },
    asOf: now,
  };
}

/** A removed (archived) agent reads as not found. */
export function agentBySlug(db: D1Database, slug: string): Promise<AgentRow | null> {
  return db.prepare('SELECT * FROM agents WHERE slug = ? AND archived_at IS NULL').bind(slug).first<AgentRow>();
}


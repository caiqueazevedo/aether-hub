import { z } from 'zod';
import { SERVICE_STATUSES, type FleetService } from '../shared/types';

// Services a supervisor agent (the Plantão) runs on the owner's PC. The
// supervisor reports; the owner's clicks become `desired` and restart
// requests, which the supervisor reads in the answer to its next report.

export interface ServiceRow {
  agent_id: string;
  name: string;
  label: string;
  status: FleetService['status'];
  pid: number | null;
  started_at: number | null;
  restarts: number;
  last_error: string | null;
  stoppable: number;
  log_tail: string;
  desired: 'on' | 'off';
  desired_at: number;
  restart_requested_at: number | null;
  reported_at: number;
}

export function toService(row: ServiceRow & { agent_slug: string }): FleetService {
  let logTail: string[] = [];
  try {
    const parsed = JSON.parse(row.log_tail);
    if (Array.isArray(parsed)) logTail = parsed.map(String);
  } catch {
    // A bad tail is only lost context, not a reason to hide the service.
  }
  return {
    agentId: row.agent_id,
    agentSlug: row.agent_slug,
    name: row.name,
    label: row.label,
    status: row.status,
    pid: row.pid,
    startedAt: row.started_at,
    restarts: row.restarts,
    lastError: row.last_error,
    stoppable: row.stoppable === 1,
    logTail,
    desired: row.desired,
    desiredAt: row.desired_at,
    restartRequestedAt: row.restart_requested_at,
    reportedAt: row.reported_at,
  };
}

export const ServiceReport = z.object({
  services: z
    .array(
      z.object({
        name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
        label: z.string().trim().min(1).max(80),
        status: z.enum(SERVICE_STATUSES),
        pid: z.number().int().nullable(),
        startedAt: z.number().nullable(),
        restarts: z.number().int().min(0),
        lastError: z.string().max(2000).nullable(),
        stoppable: z.boolean(),
        desired: z.enum(['on', 'off']),
        desiredAt: z.number().min(0),
        logTail: z.array(z.string().max(2000)).max(200).default([]),
      }),
    )
    .max(20),
});

export type ServiceReport = z.infer<typeof ServiceReport>;

const SELECT = `SELECT s.*, a.slug AS agent_slug FROM services s JOIN agents a ON a.id = s.agent_id`;

export async function listServices(db: D1Database, agentId?: string): Promise<FleetService[]> {
  const stmt = agentId
    ? db.prepare(`${SELECT} WHERE s.agent_id = ? ORDER BY s.rowid`).bind(agentId)
    : db.prepare(`${SELECT} ORDER BY a.slug, s.rowid`);
  const { results } = await stmt.all<ServiceRow & { agent_slug: string }>();
  return results.map(toService);
}

/**
 * Stores a report. The newer wish wins on `desired`: a click in the hub after
 * the owner's last command on the PC holds, and the other way round. Services
 * the supervisor no longer runs (removed from its config) are dropped.
 */
export async function storeReport(db: D1Database, agentId: string, report: ServiceReport, now: number): Promise<void> {
  const names = report.services.map((s) => s.name);
  await db.batch([
    ...report.services.map((s) =>
      db
        .prepare(
          `INSERT INTO services (agent_id, name, label, status, pid, started_at, restarts, last_error, stoppable, log_tail, desired, desired_at, reported_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (agent_id, name) DO UPDATE SET
             label = excluded.label, status = excluded.status, pid = excluded.pid, started_at = excluded.started_at,
             restarts = excluded.restarts, last_error = excluded.last_error, stoppable = excluded.stoppable,
             log_tail = excluded.log_tail, reported_at = excluded.reported_at,
             desired = CASE WHEN excluded.desired_at > services.desired_at THEN excluded.desired ELSE services.desired END,
             desired_at = MAX(excluded.desired_at, services.desired_at)`,
        )
        .bind(
          agentId,
          s.name,
          s.label,
          s.status,
          s.pid,
          s.startedAt,
          s.restarts,
          s.lastError,
          s.stoppable ? 1 : 0,
          JSON.stringify(s.logTail),
          s.desired,
          s.desiredAt,
          now,
        ),
    ),
    db
      .prepare(`DELETE FROM services WHERE agent_id = ? AND name NOT IN (SELECT value FROM json_each(?))`)
      .bind(agentId, JSON.stringify(names)),
    db.prepare('UPDATE agents SET last_seen_at = ? WHERE id = ?').bind(now, agentId),
  ]);
}

export type ServiceAction = 'start' | 'stop' | 'restart';

/** What a click changes; `null` when the action is not allowed on this service. */
export function actionPatch(row: Pick<ServiceRow, 'stoppable'>, action: ServiceAction, now: number): { sql: string; binds: unknown[] } | null {
  if (action === 'stop' && row.stoppable !== 1) return null;
  if (action === 'restart') return { sql: `desired = 'on', desired_at = ?, restart_requested_at = ?`, binds: [now, now] };
  return { sql: `desired = ?, desired_at = ?`, binds: [action === 'start' ? 'on' : 'off', now] };
}

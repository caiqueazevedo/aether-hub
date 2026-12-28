import { OPS_EVENT_RETENTION_MS } from './cockpit';

/** A run with no event for this long is treated as dead (crashed agent, lost Stop hook). */
export const STALE_RUN_MS = 30 * 60_000;
/** Payloads older than this are dropped; the event line itself stays readable. */
export const PAYLOAD_RETENTION_MS = 90 * 86_400_000;

/** A subagent task nobody claimed within this window never will (the launch failed or was denied). */
export const PENDING_TASK_TTL_MS = 3_600_000;

export async function sweep(
  db: D1Database,
  now = Date.now(),
): Promise<{ staleRuns: number; prunedPayloads: number; prunedTasks: number; prunedOpsEvents: number; staleAudits: number }> {
  const [stale, pruned, tasks, opsEvents, audits] = await db.batch([
    db
      .prepare(
        `UPDATE runs SET status = 'failed', ended_at = last_event_at,
                summary = CASE WHEN summary = '' THEN 'Sem sinal do agente por 30 min' ELSE summary END
          WHERE status = 'running' AND last_event_at < ?`,
      )
      .bind(now - STALE_RUN_MS),
    db.prepare('UPDATE events SET payload = NULL WHERE ts < ? AND payload IS NOT NULL').bind(now - PAYLOAD_RETENTION_MS),
    db.prepare('DELETE FROM cc_pending_tasks WHERE created_at < ?').bind(now - PENDING_TASK_TTL_MS),
    db.prepare('DELETE FROM ops_events WHERE at < ?').bind(now - OPS_EVENT_RETENTION_MS),
    // The PC runner reports at least every few seconds while an audit runs; silence means it died.
    db
      .prepare(
        `UPDATE audit_runs SET status = 'failed', finished_at = ?, updated_at = ?,
                error = COALESCE(error, 'Sem sinal do executor por 30 min')
          WHERE status = 'running' AND updated_at < ?`,
      )
      .bind(now, now, now - STALE_RUN_MS),
  ]);
  return {
    staleRuns: stale.meta.changes,
    prunedPayloads: pruned.meta.changes,
    prunedTasks: tasks.meta.changes,
    prunedOpsEvents: opsEvents.meta.changes,
    staleAudits: audits.meta.changes,
  };
}

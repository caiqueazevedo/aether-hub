/** A run with no event for this long is treated as dead (crashed agent, lost Stop hook). */
export const STALE_RUN_MS = 30 * 60_000;
/** Payloads older than this are dropped; the event line itself stays readable. */
export const PAYLOAD_RETENTION_MS = 90 * 86_400_000;

export async function sweep(db: D1Database, now = Date.now()): Promise<{ staleRuns: number; prunedPayloads: number }> {
  const [stale, pruned] = await db.batch([
    db
      .prepare(
        `UPDATE runs SET status = 'failed', ended_at = last_event_at,
                summary = CASE WHEN summary = '' THEN 'Sem sinal do agente por 30 min' ELSE summary END
          WHERE status = 'running' AND last_event_at < ?`,
      )
      .bind(now - STALE_RUN_MS),
    db.prepare('UPDATE events SET payload = NULL WHERE ts < ? AND payload IS NOT NULL').bind(now - PAYLOAD_RETENTION_MS),
  ]);
  return { staleRuns: stale.meta.changes, prunedPayloads: pruned.meta.changes };
}

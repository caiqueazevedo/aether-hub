import { z } from 'zod';
import type { AgentEvent, AgentTalk, Run } from '../shared/types';
import { toEvent, toRun } from './db';
import type { AgentRow, EventRow, RunRow } from './env';

export const MAX_PAYLOAD_CHARS = 16_000;
export const MAX_EVENTS_PER_BATCH = 100;

const RunStatus = z.enum(['running', 'done', 'failed', 'cancelled']);

export const IngestBody = z.object({
  run: z.object({
    externalId: z.string().min(1).max(200),
    title: z.string().max(300).optional(),
    status: RunStatus.optional(),
    summary: z.string().max(2000).optional(),
    /** Explicitly reopen a finished run (e.g. retrying a failed job). Without it, terminal is final. */
    reopen: z.boolean().optional(),
    addUsage: z
      .object({
        inputTokens: z.number().int().nonnegative().optional(),
        outputTokens: z.number().int().nonnegative().optional(),
        costUsd: z.number().nonnegative().optional(),
      })
      .optional(),
  }),
  events: z
    .array(
      z.object({
        type: z.enum(['stage', 'tool_call', 'tool_result', 'model_call', 'message', 'log', 'error', 'state']),
        level: z.enum(['debug', 'info', 'warn', 'error']).optional(),
        message: z.string().min(1).max(2000),
        payload: z.unknown().optional(),
        ts: z.number().int().positive().optional(),
        /** Slug of the agent this event is addressed to: a hand-off, a question, a report back. */
        to: z
          .string()
          .regex(/^[a-z0-9][a-z0-9-]{1,48}$/)
          .optional(),
      }),
    )
    .max(MAX_EVENTS_PER_BATCH)
    .default([]),
});

export type IngestInput = z.infer<typeof IngestBody>;

export interface IngestResult {
  run: Run;
  events: AgentEvent[];
  /** The talk rows this batch bumped, as they are now. */
  talk: AgentTalk[];
}

/** More recipients than this in one batch is not a conversation; the rest are ignored. */
export const MAX_TALK_PER_BATCH = 10;

/** Serializes a payload, keeping a readable head when it is too big for a row. */
export function encodePayload(payload: unknown): string | null {
  if (payload === undefined || payload === null) return null;
  const json = JSON.stringify(payload);
  if (json.length <= MAX_PAYLOAD_CHARS) return json;
  return JSON.stringify({ _truncated: true, size: json.length, preview: json.slice(0, MAX_PAYLOAD_CHARS) });
}

/**
 * Writes one batch for one run: creates the run on first sight, applies status
 * and usage, appends the events. D1 first, broadcast after — so a dashboard that
 * reconnects and re-reads never misses what it was pushed.
 */
export async function ingest(db: D1Database, agent: AgentRow, input: IngestInput, now = Date.now()): Promise<IngestResult> {
  const { run: r, events } = input;
  // An agent's clock is not trusted into the future.
  const stamps = events.map((e) => Math.min(e.ts ?? now, now));
  const firstTs = stamps.length ? Math.min(...stamps) : now;
  const lastTs = stamps.length ? Math.max(...stamps) : now;

  // The whole batch is one D1 transaction, and the run's status is decided by
  // the UPSERT against the row as it is at write time — never from a value read
  // earlier. That is what keeps a late or retried batch saying "running" from
  // reopening a run that already finished: terminal stays terminal unless the
  // agent says `reopen` (Willow's "Retomar" on a failed job).
  const statements: D1PreparedStatement[] = [
    db.prepare(UPSERT_RUN).bind(
      crypto.randomUUID(),
      agent.id,
      r.externalId,
      r.title ?? null,
      r.summary ?? null,
      r.status ?? null,
      firstTs,
      lastTs,
      r.addUsage?.inputTokens ?? 0,
      r.addUsage?.outputTokens ?? 0,
      r.addUsage?.costUsd ?? 0,
      r.reopen ? 1 : 0,
    ),
    ...insertEvents(db, agent.id, r.externalId, events, stamps),
  ];
  const eventStatements = statements.length - 1;
  const talk = talkOf(agent.slug, events, stamps);
  statements.push(...talk.map((t) => db.prepare(UPSERT_TALK).bind(t.from, t.to, t.at, t.count)));
  statements.push(db.prepare('UPDATE agents SET last_seen_at = ? WHERE id = ?').bind(now, agent.id));

  const results = await db.batch(statements);
  const runRow = results[0].results[0] as RunRow;
  const eventRows = results
    .slice(1, 1 + eventStatements)
    .flatMap((res) => res.results as EventRow[])
    // RETURNING does not promise row order.
    .sort((a, b) => a.id - b.id);
  const talkRows = results.slice(1 + eventStatements, -1).flatMap((res) => res.results as TalkRow[]);
  return { run: toRun(runRow), events: eventRows.map(toEvent), talk: talkRows.map(toTalk) };
}

interface TalkRow {
  from_slug: string;
  to_slug: string;
  last_at: number;
  count: number;
}

export const toTalk = (row: TalkRow): AgentTalk => ({ from: row.from_slug, to: row.to_slug, lastAt: row.last_at, count: row.count });

/** Per recipient: how many events of the batch went to it, and the latest. Talking to oneself is not talk. */
function talkOf(from: string, events: IngestInput['events'], stamps: number[]) {
  const by = new Map<string, { from: string; to: string; at: number; count: number }>();
  events.forEach((e, i) => {
    if (!e.to || e.to === from) return;
    const t = by.get(e.to);
    if (t) {
      t.at = Math.max(t.at, stamps[i]);
      t.count++;
    } else by.set(e.to, { from, to: e.to, at: stamps[i], count: 1 });
  });
  return [...by.values()].slice(0, MAX_TALK_PER_BATCH);
}

/** Params: ?1 from, ?2 to, ?3 at, ?4 count. Only toward agents that exist and were not removed. */
const UPSERT_TALK = `
  INSERT INTO agent_talk (from_slug, to_slug, last_at, count)
  SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM agents WHERE slug = ?2 AND archived_at IS NULL)
  ON CONFLICT (from_slug, to_slug) DO UPDATE SET
    last_at = MAX(last_at, excluded.last_at),
    count = count + excluded.count
  RETURNING *`;

/** One message `from` → `to` outside an ingest batch (the main Claude Code session handing work to a subagent). */
export async function bumpTalk(db: D1Database, from: string, to: string, at: number): Promise<AgentTalk[]> {
  const row = await db.prepare(UPSERT_TALK).bind(from, to, at, 1).first<TalkRow>();
  return row ? [toTalk(row)] : [];
}

export async function listTalk(db: D1Database): Promise<AgentTalk[]> {
  // Links to or from a removed agent stay stored but leave the graph with it.
  const { results } = await db
    .prepare(
      `SELECT t.* FROM agent_talk t
        WHERE NOT EXISTS (SELECT 1 FROM agents a WHERE a.archived_at IS NOT NULL AND a.slug IN (t.from_slug, t.to_slug))`,
    )
    .all<TalkRow>();
  return results.map(toTalk);
}

/**
 * Params: ?1 id, ?2 agent_id, ?3 external_id, ?4 title, ?5 summary, ?6 status,
 * ?7 first ts, ?8 last ts, ?9-?11 usage deltas, ?12 reopen.
 * In DO UPDATE, bare column names are the row as it was before this write.
 */
const UPSERT_RUN = `
  INSERT INTO runs (id, agent_id, external_id, title, summary, status, started_at, ended_at, last_event_at,
                    input_tokens, output_tokens, cost_usd)
  VALUES (?1, ?2, ?3, COALESCE(?4, ''), COALESCE(?5, ''), COALESCE(?6, 'running'), ?7,
          CASE WHEN COALESCE(?6, 'running') <> 'running' THEN ?8 END, ?8, ?9, ?10, ?11)
  ON CONFLICT (agent_id, external_id) DO UPDATE SET
    title = COALESCE(?4, title),
    summary = COALESCE(?5, summary),
    status = CASE
      WHEN ?12 = 1 THEN COALESCE(?6, 'running')
      WHEN status <> 'running' THEN status
      ELSE COALESCE(?6, status)
    END,
    ended_at = CASE
      WHEN ?12 = 1 THEN CASE WHEN COALESCE(?6, 'running') <> 'running' THEN ?8 END
      WHEN status <> 'running' THEN ended_at
      WHEN COALESCE(?6, 'running') <> 'running' THEN ?8
    END,
    started_at = MIN(started_at, ?7),
    last_event_at = MAX(last_event_at, ?8),
    input_tokens = input_tokens + ?9,
    output_tokens = output_tokens + ?10,
    cost_usd = cost_usd + ?11,
    cancel_requested = CASE
      WHEN ?12 = 1 OR status <> 'running' OR COALESCE(?6, 'running') <> 'running' THEN 0
      ELSE cancel_requested
    END
  RETURNING *`;

/**
 * D1 caps a query at 100 bound parameters and a Free-plan invocation at 50
 * queries, so events go in multi-row INSERTs instead of one statement each:
 * 5 params per row + 2 for the run lookup → 19 rows per statement.
 */
export const EVENTS_PER_INSERT = 19;

function insertEvents(
  db: D1Database,
  agentId: string,
  externalId: string,
  events: IngestInput['events'],
  stamps: number[],
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  for (let start = 0; start < events.length; start += EVENTS_PER_INSERT) {
    const chunk = events.slice(start, start + EVENTS_PER_INSERT);
    const rows = chunk.map(() => '(?, ?, ?, ?, ?)').join(', ');
    const params = chunk.flatMap((e, i) => [
      stamps[start + i],
      e.type,
      e.level ?? (e.type === 'error' ? 'error' : 'info'),
      e.message,
      encodePayload(e.payload),
    ]);
    // The run id comes from the row the UPSERT above just wrote, in the same transaction.
    statements.push(
      db
        .prepare(
          `INSERT INTO events (run_id, agent_id, ts, type, level, message, payload)
           SELECT r.id, r.agent_id, v.column1, v.column2, v.column3, v.column4, v.column5
             FROM (VALUES ${rows}) AS v
             JOIN runs r ON r.agent_id = ? AND r.external_id = ?
           RETURNING *`,
        )
        .bind(...params, agentId, externalId),
    );
  }
  return statements;
}

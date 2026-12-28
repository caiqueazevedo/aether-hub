import { z } from 'zod';
import { TASK_STATUSES, type BacklogRequest, type BoardTask, type RequestDetail, type RequestMessage, type TaskChange, type TaskStatus } from '../shared/types';
import type { RequestMessageRow, RequestRow, TaskRow } from './env';

// The backlog lives here, in D1: the dashboard registers requests and answers
// questions; the team claims requests, talks, and turns them into board tasks.

export function toRequest(row: RequestRow): BacklogRequest {
  return {
    id: row.id,
    project: row.project,
    title: row.title,
    brief: row.brief,
    priority: row.priority,
    status: row.status,
    question: row.question,
    failure: row.failure,
    design: jsonList(row.design),
    designViewports: jsonList(row.design_viewports),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toMessage(row: RequestMessageRow): RequestMessage {
  return { id: row.id, requestId: row.request_id, author: row.author, kind: row.kind, text: row.text, at: row.at };
}

const jsonList = (text: string): string[] => {
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
};

export function toTask(row: TaskRow): BoardTask {
  return {
    id: row.id,
    requestId: row.request_id,
    project: row.project,
    title: row.title,
    brief: row.brief,
    complexity: row.complexity,
    areas: jsonList(row.areas),
    criteria: jsonList(row.criteria),
    parent: row.parent,
    source: row.source,
    priority: row.priority,
    status: row.status,
    branch: row.branch,
    pr: row.pr,
    costUsd: row.cost_usd,
    blockedReason: row.blocked_reason,
    design: jsonList(row.design),
    designViewports: jsonList(row.design_viewports),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// --- Validation -------------------------------------------------------------

const Project = z.string().trim().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/, 'projeto: letras minúsculas, números, ".", "_" ou "-"');
const Priority = z.number().int().min(1).max(5);
const Text = z.string().trim().min(1).max(20_000);

/** An uploaded design: one file, or a folder when it ends in `/`. */
export const UPLOAD_REF = /^hub:uploads\/[a-f0-9-]{36}\/(?:[^\\:*?"<>|]+)?$/;

/**
 * A design reference: a link (Figma), a file the owner uploaded here, or a
 * path on the team's PC (the orchestrator runs there). Anything else is a
 * typo the team could only guess at.
 */
export const DesignRef = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .refine((ref) => /^https?:\/\/\S+$/i.test(ref) || UPLOAD_REF.test(ref) || /^([A-Za-z]:[\\/]|\\\\|\/)/.test(ref), {
    message: 'design: use um link (https://…), um arquivo enviado ou um caminho do PC (G:\\…)',
  });

export const Viewport = z.string().trim().regex(/^\d{2,5}x\d{2,5}$/, 'largura: use LARGURAxALTURA, como 1440x900');

const DesignFields = {
  design: z.array(DesignRef).max(20).default([]),
  designViewports: z.array(Viewport).max(6).default([]),
};

export const NewRequest = z.object({
  project: Project,
  title: z.string().trim().min(3).max(120),
  brief: z.string().trim().max(20_000).default(''),
  priority: Priority.default(3),
  ...DesignFields,
});

/** Uploads a request points at that are not in the bucket: a stale form, or a made-up reference. */
export async function missingUploads(bucket: R2Bucket, refs: string[]): Promise<string[]> {
  const missing: string[] = [];
  for (const ref of refs.filter((r) => r.startsWith('hub:'))) {
    const key = ref.slice('hub:'.length);
    const found = key.endsWith('/') ? (await bucket.list({ prefix: key, limit: 1 })).objects.length > 0 : Boolean(await bucket.head(key));
    if (!found) missing.push(ref);
  }
  return missing;
}

export const Answer = z.object({ text: Text });

export const NewMessage = z.object({
  author: z.enum(['tasks', 'tech-lead', 'system']),
  kind: z.enum(['question', 'answer', 'note']),
  text: Text,
});

export const Question = z.object({ text: Text });

export const Failure = z.object({ reason: Text });

const TaskFields = {
  title: z.string().trim().min(3).max(120),
  brief: z.string().trim().max(20_000).default(''),
  complexity: z.number().int().min(1).max(5).nullable().default(null),
  areas: z.array(z.string().min(1).max(40)).max(10).default([]),
  criteria: z.array(z.string().trim().min(1).max(1000)).max(30).default([]),
  priority: Priority.default(3),
  ...DesignFields,
};

export const RefinedTasks = z.object({ tasks: z.array(z.object(TaskFields)).min(1).max(20) });

/** A task the team writes directly: `task add`, `intake`, a split, or the import of the old files (which keeps ids). */
export const NewTask = z.object({
  ...TaskFields,
  id: z.string().regex(/^T-\d{3,}$/).optional(),
  project: Project,
  parent: z.string().regex(/^T-\d{3,}$/).nullable().default(null),
  source: z.string().max(200).nullable().default(null),
  status: z.enum(TASK_STATUSES).default('backlog'),
  branch: z.string().max(200).nullable().default(null),
  pr: z.string().max(500).nullable().default(null),
  costUsd: z.number().min(0).default(0),
  blockedReason: z.string().max(2000).nullable().default(null),
});

export const TaskPatch = z
  .object({
    complexity: z.number().int().min(1).max(5).nullable(),
    areas: z.array(z.string().min(1).max(40)).max(10),
    criteria: z.array(z.string().trim().min(1).max(1000)).max(30),
    priority: Priority,
    status: z.enum(TASK_STATUSES),
    branch: z.string().max(200).nullable(),
    pr: z.string().max(500).nullable(),
    costUsd: z.number().min(0),
    blockedReason: z.string().max(2000).nullable(),
    design: z.array(DesignRef).max(20),
    designViewports: z.array(Viewport).max(6),
  })
  .partial()
  .refine((p) => Object.keys(p).length > 0, { message: 'nada para alterar' });

/** What the owner may change from the board: the order, and unblocking. */
export const OwnerTaskPatch = z
  .object({ priority: Priority, status: z.literal('backlog') })
  .partial()
  .refine((p) => Object.keys(p).length > 0, { message: 'nada para alterar' });

// --- Queries ----------------------------------------------------------------

/**
 * Next id in a series (P-001, T-001) computed inside the INSERT, so two
 * writers can never pick the same one: D1 runs each statement alone.
 */
const nextId = (table: 'requests' | 'tasks', prefix: string) =>
  `'${prefix}-' || printf('%03d', COALESCE((SELECT MAX(CAST(substr(id, 3) AS INTEGER)) FROM ${table}), 0) + 1)`;

export function insertRequest(db: D1Database, input: z.infer<typeof NewRequest>, now: number) {
  return db
    .prepare(
      `INSERT INTO requests (id, project, title, brief, priority, status, design, design_viewports, created_at, updated_at)
       VALUES (${nextId('requests', 'P')}, ?, ?, ?, ?, 'new', ?, ?, ?, ?) RETURNING *`,
    )
    .bind(input.project, input.title, input.brief, input.priority, JSON.stringify(input.design), JSON.stringify(input.designViewports), now, now)
    .first<RequestRow>();
}

export function requestById(db: D1Database, id: string) {
  return db.prepare('SELECT * FROM requests WHERE id = ?').bind(id).first<RequestRow>();
}

export async function requestDetail(db: D1Database, id: string): Promise<RequestDetail | null> {
  const [req, messages, tasks] = await db.batch([
    db.prepare('SELECT * FROM requests WHERE id = ?').bind(id),
    db.prepare('SELECT * FROM request_messages WHERE request_id = ? ORDER BY id').bind(id),
    db.prepare('SELECT * FROM tasks WHERE request_id = ? ORDER BY id').bind(id),
  ]);
  const row = (req.results as RequestRow[])[0];
  if (!row) return null;
  return {
    request: toRequest(row),
    messages: (messages.results as RequestMessageRow[]).map(toMessage),
    tasks: (tasks.results as TaskRow[]).map(toTask),
  };
}

export async function listRequests(db: D1Database, statuses: string[]): Promise<BacklogRequest[]> {
  const where = statuses.length ? `WHERE status IN (${statuses.map(() => '?').join(', ')})` : '';
  const { results } = await db
    .prepare(`SELECT * FROM requests ${where} ORDER BY created_at DESC LIMIT 200`)
    .bind(...statuses)
    .all<RequestRow>();
  return results.map(toRequest);
}

export function insertMessage(db: D1Database, requestId: string, m: z.infer<typeof NewMessage> | { author: 'owner'; kind: 'answer'; text: string }, now: number) {
  return db
    .prepare('INSERT INTO request_messages (request_id, author, kind, text, at) VALUES (?, ?, ?, ?, ?) RETURNING *')
    .bind(requestId, m.author, m.kind, m.text, now);
}

/**
 * A refining request whose team went silent this long is claimable again:
 * the orchestrator died mid-conversation and a new one picks it up.
 */
export const STALE_REFINING_MS = 30 * 60_000;

/** Atomic hand-over to the team; null when someone else holds it or it is not waiting. */
export function claimRequest(db: D1Database, id: string, now: number) {
  return db
    .prepare(
      `UPDATE requests SET status = 'refining', updated_at = ?
       WHERE id = ? AND (status = 'new' OR (status = 'refining' AND updated_at < ?)) RETURNING *`,
    )
    .bind(now, id, now - STALE_REFINING_MS)
    .first<RequestRow>();
}

export function listTasks(db: D1Database, statuses: string[]) {
  const where = statuses.length ? `WHERE status IN (${statuses.map(() => '?').join(', ')})` : '';
  return db
    .prepare(`SELECT * FROM tasks ${where} ORDER BY id`)
    .bind(...statuses)
    .all<TaskRow>()
    .then((r) => r.results.map(toTask));
}

export function taskById(db: D1Database, id: string) {
  return db.prepare('SELECT * FROM tasks WHERE id = ?').bind(id).first<TaskRow>();
}

export function insertTask(
  db: D1Database,
  t: z.infer<typeof NewTask> & { requestId?: string | null },
  now: number,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO tasks (id, request_id, project, title, brief, complexity, areas, criteria, parent, source, priority, status, branch, pr, cost_usd, blocked_reason, design, design_viewports, created_at, updated_at)
       VALUES (COALESCE(?, ${nextId('tasks', 'T')}), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    )
    .bind(
      t.id ?? null,
      t.requestId ?? null,
      t.project,
      t.title,
      t.brief,
      t.complexity,
      JSON.stringify(t.areas),
      JSON.stringify(t.criteria),
      t.parent,
      t.source,
      t.priority,
      t.status,
      t.branch,
      t.pr,
      t.costUsd,
      t.blockedReason,
      JSON.stringify(t.design),
      JSON.stringify(t.designViewports),
      now,
      now,
    );
}

const PATCH_COLUMNS: Record<string, string> = {
  complexity: 'complexity',
  areas: 'areas',
  criteria: 'criteria',
  priority: 'priority',
  status: 'status',
  branch: 'branch',
  pr: 'pr',
  costUsd: 'cost_usd',
  blockedReason: 'blocked_reason',
  design: 'design',
  designViewports: 'design_viewports',
};

/** Columns stored as JSON arrays. */
const JSON_COLUMNS = new Set(['areas', 'criteria', 'design', 'designViewports']);

export function taskSignal(task: BoardTask, actor: TaskChange['actor'], from: TaskStatus | null) {
  const snapshot = { kind: 'task' as const, task };
  if (task.status === from) return snapshot;
  const change: TaskChange = { id: crypto.randomUUID(), actor, action: from === null ? 'created' : 'moved', from };
  return { ...snapshot, change };
}

export async function updateTask(db: D1Database, id: string, patch: Record<string, unknown>, now: number, onlyBlocked = false) {
  const entries = Object.entries(patch).filter(([k]) => k in PATCH_COLUMNS);
  const sets = entries.map(([k]) => `${PATCH_COLUMNS[k]} = ?`);
  const values = entries.map(([k, v]) => (JSON_COLUMNS.has(k) ? JSON.stringify(v) : v));
  const update = db
    .prepare(`UPDATE tasks SET ${[...sets, 'updated_at = ?'].join(', ')} WHERE id = ?${onlyBlocked ? " AND status = 'blocked'" : ''} RETURNING *`)
    .bind(...values, now, id);
  // Capture the real previous column in the same transaction, even with concurrent writers.
  const [before, result] = await db.batch<TaskRow>([
    db.prepare('SELECT status FROM tasks WHERE id = ?').bind(id),
    update,
  ]);
  return { row: result.results[0], from: before.results[0]?.status };
}

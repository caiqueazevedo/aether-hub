import { Hono, type MiddlewareHandler } from 'hono';
import { REQUEST_STATUSES, TASK_STATUSES, type BoardTask } from '../../shared/types';
import {
  claimRequest,
  Failure,
  insertMessage,
  insertTask,
  listRequests,
  listTasks,
  NewMessage,
  NewTask,
  Question,
  RefinedTasks,
  requestById,
  requestDetail,
  taskById,
  TaskPatch,
  toMessage,
  toRequest,
  toTask,
  updateTask,
} from '../backlog';
import type { HubEnv, RequestMessageRow, RequestRow, TaskRow } from '../env';
import { fleetRoom, pushToFleet, ROOM_TAG_HEADER, TEAM_TAG } from '../fleet-room';

/**
 * The team's side of the backlog, under /ingest/team: the agent token already
 * passed `requireAgent`; here it must also belong to the team's segment, so no
 * other agent (Willow…) can read requests or write the board.
 */
export const teamRoutes = new Hono<HubEnv>();

const requireTeam: MiddlewareHandler<HubEnv> = async (c, next) => {
  const agent = c.get('agent');
  const segment = agent.segment_id
    ? await c.env.DB.prepare('SELECT slug FROM segments WHERE id = ?').bind(agent.segment_id).first<{ slug: string }>()
    : null;
  if (!c.env.TEAM_SEGMENT || segment?.slug !== c.env.TEAM_SEGMENT) {
    return c.json({ error: 'Este agente nao faz parte da equipe' }, 403);
  }
  return next();
};

teamRoutes.use('*', requireTeam);

/** The team's notification channel: new requests, answers and unblocked tasks arrive here. */
teamRoutes.get('/ws', async (c) => {
  if (c.req.header('Upgrade') !== 'websocket') return c.json({ error: 'Esperado WebSocket' }, 426);
  const upgrade = new Request(c.req.raw);
  upgrade.headers.set(ROOM_TAG_HEADER, TEAM_TAG);
  return fleetRoom(c.env).fetch(upgrade);
});

const statusFilter = (raw: string | undefined, allowed: readonly string[]) =>
  (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => allowed.includes(s));

teamRoutes.get('/requests', async (c) => {
  const requests = await listRequests(c.env.DB, statusFilter(c.req.query('status'), REQUEST_STATUSES));
  // Oldest first: the team works them in arrival order.
  return c.json({ requests: requests.reverse() });
});

teamRoutes.get('/requests/:id', async (c) => {
  const detail = await requestDetail(c.env.DB, c.req.param('id'));
  return detail ? c.json(detail) : c.json({ error: 'Pedido nao encontrado' }, 404);
});

teamRoutes.post('/requests/:id/claim', async (c) => {
  const id = c.req.param('id');
  const row = await claimRequest(c.env.DB, id, Date.now());
  if (!row) {
    const current = await requestById(c.env.DB, id);
    return current ? c.json({ error: `Pedido ${current.status}, nao disponivel` }, 409) : c.json({ error: 'Pedido nao encontrado' }, 404);
  }
  const request = toRequest(row);
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'request', request }]);
  return c.json(await requestDetail(c.env.DB, id));
});

/**
 * Every write below only lands while the request is `refining`: a request the
 * owner cancelled mid-conversation answers 409, and the team stops.
 */
async function whileRefining(db: D1Database, id: string): Promise<{ ok: true } | { ok: false; status: 404 | 409; error: string }> {
  const current = await requestById(db, id);
  if (!current) return { ok: false, status: 404, error: 'Pedido nao encontrado' };
  if (current.status !== 'refining') return { ok: false, status: 409, error: `Pedido ${current.status}` };
  return { ok: true };
}

teamRoutes.post('/requests/:id/messages', async (c) => {
  const id = c.req.param('id');
  const parsed = NewMessage.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const gate = await whileRefining(c.env.DB, id);
  if (!gate.ok) return c.json({ error: gate.error }, gate.status);

  const now = Date.now();
  // The message also keeps the claim fresh, so a long conversation is never taken as stale.
  const [added, touched] = await c.env.DB.batch([
    insertMessage(c.env.DB, id, parsed.data, now),
    c.env.DB.prepare('UPDATE requests SET updated_at = ? WHERE id = ? RETURNING *').bind(now, id),
  ]);
  const message = toMessage((added.results as RequestMessageRow[])[0]);
  const request = toRequest((touched.results as RequestRow[])[0]);
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'request', request, message }]);
  return c.json({ message }, 201);
});

/** Only the owner can answer this: the request waits for him. */
teamRoutes.post('/requests/:id/question', async (c) => {
  const id = c.req.param('id');
  const parsed = Question.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const gate = await whileRefining(c.env.DB, id);
  if (!gate.ok) return c.json({ error: gate.error }, gate.status);

  const now = Date.now();
  const [added, moved] = await c.env.DB.batch([
    insertMessage(c.env.DB, id, { author: 'tech-lead', kind: 'question', text: parsed.data.text }, now),
    c.env.DB.prepare(`UPDATE requests SET status = 'needs_input', question = ?, updated_at = ? WHERE id = ? RETURNING *`).bind(
      parsed.data.text,
      now,
      id,
    ),
  ]);
  const message = toMessage((added.results as RequestMessageRow[])[0]);
  const request = toRequest((moved.results as RequestRow[])[0]);
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'request', request, message }]);
  return c.json({ request, message });
});

teamRoutes.post('/requests/:id/fail', async (c) => {
  const id = c.req.param('id');
  const parsed = Failure.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const gate = await whileRefining(c.env.DB, id);
  if (!gate.ok) return c.json({ error: gate.error }, gate.status);

  const row = await c.env.DB.prepare(`UPDATE requests SET status = 'failed', failure = ?, updated_at = ? WHERE id = ? RETURNING *`)
    .bind(parsed.data.reason, Date.now(), id)
    .first<RequestRow>();
  const request = toRequest(row!);
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'request', request }]);
  return c.json({ request });
});

/**
 * The end of refining: the board tasks and the request's close, in one batch.
 * A retry after a lost response finds the request already refined and gets
 * the same tasks back instead of a second set.
 */
teamRoutes.post('/requests/:id/tasks', async (c) => {
  const id = c.req.param('id');
  const parsed = RefinedTasks.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);

  const current = await requestById(c.env.DB, id);
  if (!current) return c.json({ error: 'Pedido nao encontrado' }, 404);
  if (current.status === 'refined') {
    return c.json({ tasks: await existingTasks(c.env.DB, id), request: toRequest(current) });
  }
  if (current.status !== 'refining') return c.json({ error: `Pedido ${current.status}` }, 409);

  const now = Date.now();
  const results = await c.env.DB.batch([
    ...parsed.data.tasks.map((t) =>
      insertTask(
        c.env.DB,
        { ...t, project: current.project, requestId: id, parent: null, source: id, status: 'backlog', branch: null, pr: null, costUsd: 0, blockedReason: null },
        now,
      ),
    ),
    c.env.DB.prepare(`UPDATE requests SET status = 'refined', question = NULL, updated_at = ? WHERE id = ? RETURNING *`).bind(now, id),
  ]);
  const tasks = results.slice(0, -1).map((r) => toTask((r.results as TaskRow[])[0]));
  const request = toRequest((results.at(-1)!.results as RequestRow[])[0]);
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'request', request }, ...tasks.map((task) => ({ kind: 'task' as const, task }))]);
  return c.json({ tasks, request }, 201);
});

async function existingTasks(db: D1Database, requestId: string): Promise<BoardTask[]> {
  const { results } = await db.prepare('SELECT * FROM tasks WHERE request_id = ? ORDER BY id').bind(requestId).all<TaskRow>();
  return results.map(toTask);
}

/** The files of an uploaded design folder (`?prefix=uploads/<id>/`), for the team to download one by one. */
teamRoutes.get('/designs', async (c) => {
  const prefix = c.req.query('prefix') ?? '';
  if (!/^uploads\/[a-f0-9-]{36}\/$/.test(prefix)) return c.json({ error: 'prefixo invalido: use uploads/<id>/' }, 400);
  const listed = await c.env.DESIGNS.list({ prefix, limit: 1000 });
  return c.json({ files: listed.objects.map((o) => ({ key: o.key, size: o.size })) });
});

/** One uploaded design file. */
teamRoutes.get('/designs/:key{.+}', async (c) => {
  const key = c.req.param('key');
  if (!key.startsWith('uploads/')) return c.json({ error: 'Arquivo nao encontrado' }, 404);
  const object = await c.env.DESIGNS.get(key);
  if (!object) return c.json({ error: 'Arquivo nao encontrado' }, 404);
  return new Response(object.body, {
    headers: { 'Content-Type': object.httpMetadata?.contentType ?? 'application/octet-stream', 'Content-Length': String(object.size) },
  });
});

teamRoutes.get('/tasks', async (c) => {
  return c.json({ tasks: await listTasks(c.env.DB, statusFilter(c.req.query('status'), TASK_STATUSES)) });
});

/** `task add`, `intake`, a split and the import of the old files write here; an explicit id must be free. */
teamRoutes.post('/tasks', async (c) => {
  const parsed = NewTask.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  if (parsed.data.id && (await taskById(c.env.DB, parsed.data.id))) return c.json({ error: `Tarefa ${parsed.data.id} ja existe` }, 409);
  const row = await insertTask(c.env.DB, parsed.data, Date.now()).first<TaskRow>();
  const task = toTask(row!);
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'task', task }]);
  return c.json({ task }, 201);
});

teamRoutes.patch('/tasks/:id', async (c) => {
  const id = c.req.param('id');
  const parsed = TaskPatch.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const row = await updateTask(c.env.DB, id, parsed.data, Date.now());
  if (!row) return c.json({ error: 'Tarefa nao encontrada' }, 404);
  const task = toTask(row);
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'task', task }]);
  return c.json({ task });
});

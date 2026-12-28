import { Hono } from 'hono';
import { REQUEST_STATUSES, TASK_STATUSES } from '../../shared/types';
import { requireAccess } from '../auth';
import {
  Answer,
  insertRequest,
  listRequests,
  listTasks,
  missingUploads,
  NewRequest,
  OwnerTaskPatch,
  requestById,
  requestDetail,
  taskSignal,
  toMessage,
  toRequest,
  toTask,
  updateTask,
} from '../backlog';
import { planUpload } from '../designs';
import type { HubEnv, RequestMessageRow, RequestRow } from '../env';
import { pushToFleet } from '../fleet-room';

/** The owner's side of the backlog: register, answer, cancel, reorder, unblock. */
export const backlogRoutes = new Hono<HubEnv>();

backlogRoutes.use('*', requireAccess);

const statusFilter = (raw: string | undefined, allowed: readonly string[]) =>
  (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => allowed.includes(s));

backlogRoutes.get('/requests', async (c) => {
  return c.json({ requests: await listRequests(c.env.DB, statusFilter(c.req.query('status'), REQUEST_STATUSES)) });
});

backlogRoutes.post('/requests', async (c) => {
  const parsed = NewRequest.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const missing = await missingUploads(c.env.DESIGNS, parsed.data.design);
  if (missing.length) return c.json({ error: `arquivo de design nao encontrado: ${missing.join(', ')}; envie de novo` }, 400);
  const row = await insertRequest(c.env.DB, parsed.data, Date.now());
  const request = toRequest(row!);
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'request', request }]);
  return c.json({ request }, 201);
});

/**
 * Design files, uploaded before the request is registered: the form shows
 * them as they arrive and the request is created with their references, so
 * the team never sees a request whose design is still on its way.
 */
backlogRoutes.post('/designs', async (c) => {
  const form = await c.req.formData().catch(() => null);
  if (!form) return c.json({ error: 'Envie os arquivos como multipart/form-data' }, 400);
  const files = form.getAll('files').filter((f): f is File => typeof f !== 'string');
  const plan = planUpload(files, form.getAll('paths').map(String), crypto.randomUUID());
  if (!plan.ok) return c.json({ error: plan.error }, plan.status);
  for (const { key, file, type } of plan.files) await c.env.DESIGNS.put(key, file.stream(), { httpMetadata: { contentType: type } });
  return c.json(plan.upload, 201);
});

backlogRoutes.get('/requests/:id', async (c) => {
  const detail = await requestDetail(c.env.DB, c.req.param('id'));
  return detail ? c.json(detail) : c.json({ error: 'Pedido nao encontrado' }, 404);
});

/** The owner's answer puts the request back in the team's queue, with the answer in the conversation. */
backlogRoutes.post('/requests/:id/answer', async (c) => {
  const id = c.req.param('id');
  const parsed = Answer.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);

  const now = Date.now();
  const [moved, added] = await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE requests SET status = 'new', question = NULL, updated_at = ? WHERE id = ? AND status = 'needs_input' RETURNING *`,
    ).bind(now, id),
    // Only lands when the update above moved the request: same batch, same `now`.
    c.env.DB.prepare(
      `INSERT INTO request_messages (request_id, author, kind, text, at)
       SELECT ?, 'owner', 'answer', ?, ? WHERE EXISTS (SELECT 1 FROM requests WHERE id = ? AND status = 'new' AND updated_at = ?)
       RETURNING *`,
    ).bind(id, parsed.data.text, now, id, now),
  ]);
  const row = (moved.results as RequestRow[])[0];
  if (!row) {
    const current = await requestById(c.env.DB, id);
    return current ? c.json({ error: 'O pedido nao esta esperando resposta' }, 409) : c.json({ error: 'Pedido nao encontrado' }, 404);
  }
  const request = toRequest(row);
  const message = toMessage((added.results as RequestMessageRow[])[0]);
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'request', request, message }]);
  return c.json({ request, message });
});

backlogRoutes.post('/requests/:id/cancel', async (c) => {
  const id = c.req.param('id');
  const row = await c.env.DB.prepare(
    `UPDATE requests SET status = 'cancelled', question = NULL, updated_at = ?
     WHERE id = ? AND status IN ('new', 'refining', 'needs_input') RETURNING *`,
  )
    .bind(Date.now(), id)
    .first<RequestRow>();
  if (!row) {
    const current = await requestById(c.env.DB, id);
    return current ? c.json({ error: 'O pedido ja terminou' }, 409) : c.json({ error: 'Pedido nao encontrado' }, 404);
  }
  const request = toRequest(row);
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'request', request }]);
  return c.json({ request });
});

backlogRoutes.get('/tasks', async (c) => {
  return c.json({ tasks: await listTasks(c.env.DB, statusFilter(c.req.query('status'), TASK_STATUSES)) });
});

/** Reorder, or send a blocked task back to the backlog once its cause is fixed. */
backlogRoutes.patch('/tasks/:id', async (c) => {
  const id = c.req.param('id');
  const parsed = OwnerTaskPatch.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const patch: Record<string, unknown> = { ...parsed.data };
  if (parsed.data.status) patch.blockedReason = null;
  const { row, from } = await updateTask(c.env.DB, id, patch, Date.now(), Boolean(parsed.data.status));
  if (!from) return c.json({ error: 'Tarefa nao encontrada' }, 404);
  if (!row) return c.json({ error: 'So uma tarefa bloqueada volta para o backlog' }, 409);
  const task = toTask(row);
  pushToFleet(c.executionCtx, c.env, async () => [taskSignal(task, { kind: 'human', id: c.get('userEmail') }, from)]);
  return c.json({ task });
});

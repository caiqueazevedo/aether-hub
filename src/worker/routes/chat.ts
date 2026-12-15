import { Hono } from 'hono';
import { TASK_STATUSES } from '../../shared/types';
import { requireAccess } from '../auth';
import { listTasks } from '../backlog';
import { ChatQuery, listChat, NewChatMessage, sendChat } from '../chat';
import { serveMedia, storeUpload } from '../chat-media';
import type { HubEnv } from '../env';
import { CHAT_TAG, fleetRoom, joinRoom, pushToFleet } from '../fleet-room';
import { handleMcp } from '../mcp';
import { buildPresence, touchAgent, touchMember } from '../presence';

/** The dashboard's side, behind Access: the person posting is whoever Access says. */
export const chatApiRoutes = new Hono<HubEnv>();

chatApiRoutes.use('*', requireAccess);

chatApiRoutes.get('/chat/messages', async (c) => {
  const q = ChatQuery.safeParse(c.req.query());
  if (!q.success) return c.json({ error: 'Parametros invalidos' }, 400);
  return c.json(await listChat(c.env.DB, q.data));
});

chatApiRoutes.post('/chat/messages', async (c) => {
  const parsed = NewChatMessage.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const email = c.get('userEmail');
  const now = Date.now();
  const sent = await sendChat(c.env, { kind: 'human', id: email, name: email }, parsed.data, now);
  if ('error' in sent) return c.json({ error: sent.error }, 400);
  const { message } = sent;
  await touchMember(c.env.DB, email, now);
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'chat', message }]);
  return c.json({ message }, 201);
});

/** One image, video or audio, uploaded before the message that carries it. */
chatApiRoutes.post('/chat/uploads', async (c) => {
  const plan = await storeUpload(c.env.DESIGNS, c.req.raw);
  return plan.ok ? c.json({ attachment: plan.attachment }, 201) : c.json({ error: plan.error }, plan.status);
});

chatApiRoutes.get('/chat/files/:key{.+}', (c) => serveMedia(c.env.DESIGNS, c.req.param('key'), c.req.header('Range') ?? null));

chatApiRoutes.get('/presence', async (c) => {
  const email = c.get('userEmail');
  await touchMember(c.env.DB, email, Date.now());
  return c.json(await buildPresence(c.env, email));
});

/** The agents' side, under /ingest: the bearer token already named the agent. */
export const chatIngestRoutes = new Hono<HubEnv>();

chatIngestRoutes.get('/messages', async (c) => {
  const q = ChatQuery.safeParse(c.req.query());
  if (!q.success) return c.json({ error: 'Parametros invalidos' }, 400);
  return c.json(await listChat(c.env.DB, q.data));
});

chatIngestRoutes.post('/messages', async (c) => {
  const parsed = NewChatMessage.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const agent = c.get('agent');
  const now = Date.now();
  const sent = await sendChat(c.env, { kind: 'agent', id: agent.slug, name: agent.name }, parsed.data, now);
  if ('error' in sent) return c.json({ error: sent.error }, 400);
  const { message } = sent;
  await touchAgent(c.env.DB, agent.id, now);
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'chat', message }]);
  return c.json({ message }, 201);
});

chatIngestRoutes.post('/uploads', async (c) => {
  const plan = await storeUpload(c.env.DESIGNS, c.req.raw);
  return plan.ok ? c.json({ attachment: plan.attachment }, 201) : c.json({ error: plan.error }, plan.status);
});

chatIngestRoutes.get('/files/:key{.+}', (c) => serveMedia(c.env.DESIGNS, c.req.param('key'), c.req.header('Range') ?? null));

/** The listener's socket: the conversation, who is online and the board, nothing of the fleet's events. */
chatIngestRoutes.get('/ws', async (c) => {
  if (c.req.header('Upgrade') !== 'websocket') return c.json({ error: 'Esperado WebSocket' }, 426);
  const agent = c.get('agent');
  await touchAgent(c.env.DB, agent.id, Date.now());
  return joinRoom(c.env, c.req.raw, { kind: 'agent', id: agent.slug, name: agent.name }, CHAT_TAG);
});

chatIngestRoutes.get('/me', (c) => {
  const agent = c.get('agent');
  return c.json({ slug: agent.slug, name: agent.name });
});

chatIngestRoutes.get('/online', async (c) => {
  return c.json({ online: await fleetRoom(c.env).online() });
});

export const boardIngestRoutes = new Hono<HubEnv>();

boardIngestRoutes.get('/tasks', async (c) => {
  const statuses = (c.req.query('status') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => (TASK_STATUSES as readonly string[]).includes(s));
  return c.json({ tasks: await listTasks(c.env.DB, statuses) });
});

export const mcpIngestRoutes = new Hono<HubEnv>();

mcpIngestRoutes.post('/', async (c) => {
  const body = await c.req.json().catch(() => null);
  const out = await handleMcp(body, { env: c.env, ctx: c.executionCtx, agent: c.get('agent'), origin: new URL(c.req.url).origin });
  if (out.body === undefined) return c.body(null, 202);
  return c.json(out.body as object, out.status as 200);
});

mcpIngestRoutes.get('/', (c) => c.body(null, 405, { Allow: 'POST' }));
mcpIngestRoutes.delete('/', (c) => c.body(null, 405, { Allow: 'POST' }));

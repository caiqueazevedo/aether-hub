import { z } from 'zod';
import { Hono, type Context } from 'hono';
import { TASK_STATUSES } from '../../shared/types';
import { requireAccess } from '../auth';
import { listTasks } from '../backlog';
import { ChatQuery, listChat, NewChatMessage, sendChat } from '../chat';
import { applyCardAction, CardAction, cardActor, getCard, getCardState } from '../chat-cards';
import { RoomId, canUseRoom, createRoom, isPerson, listRooms, NewRoom, renameRoom, RoomTitle } from '../chat-rooms';
import { AnswerChatDecision, answerChatDecision, answerDecisionByReply, askChatDecision, listAgentDecisions, NewChatDecision, readDecisionPanel } from '../chat-decisions';
import { ChangeChatPlanTask, changeChatPlanTask, createChatPlan, listChatPlans, NewChatPlan } from '../chat-plans';
import { addIssueFile, createIssue, findIssue, IssueNumber, listIssueProjects, NewChatIssue, serveIssueFile } from '../chat-issues';
import { serveMedia, storeUpload } from '../chat-media';
import type { HubEnv } from '../env';
import { CHAT_TAG, MULTICHAT_TAG, fleetRoom, joinRoom, pushChat, pushChatCard, pushChatPlans, pushChatDecisions } from '../fleet-room';
import { handleMcp } from '../mcp';
import { buildPresence, touchAgent, touchMember } from '../presence';

const CardAddress = z.object({ roomId: RoomId.optional(), id: z.coerce.number().int().positive() });

async function handleCard(c: Context<HubEnv>, actor: { kind: 'human' | 'agent'; id: string }) {
  c.header('Cache-Control', 'private, no-store');
  const address = CardAddress.safeParse({ roomId: c.req.query('roomId'), id: c.req.param('id') });
  if (!address.success) return c.json({ error: 'Endereço do cartão inválido' }, 400);
  const { roomId, id } = address.data;
  if (roomId && !await canUseRoom(c.env.DB, actor, roomId)) return c.json({ error: 'Cartão não encontrado' }, 404);
  const card = await getCard(c.env.DB, id, roomId);
  if (!card) return c.json({ error: 'Cartão não encontrado' }, 404);
  const key = cardActor(actor);
  if (c.req.method === 'PATCH') {
    const action = CardAction.safeParse(await c.req.json().catch(() => null));
    if (!action.success) return c.json({ error: 'Ação de cartão inválida' }, 400);
    const error = await applyCardAction(c.env.DB, id, card, key, action.data);
    if (error) return c.json({ error }, 400);
    pushChatCard(c.executionCtx, c.env, id, roomId);
  }
  return c.json({ state: await getCardState(c.env.DB, id, card, key) });
}

const PlanQuery = z.object({ roomId: RoomId.optional(), mine: z.enum(['true', 'false']).optional() });

async function readPlans(c: Context<HubEnv>, actor: { kind: 'human' | 'agent'; id: string }) {
  c.header('Cache-Control', 'private, no-store');
  const query = PlanQuery.safeParse(c.req.query());
  if (!query.success) return c.json({ error: 'Conversa inválida' }, 400);
  const { roomId, mine } = query.data;
  if (roomId && !await canUseRoom(c.env.DB, actor, roomId)) return c.json({ error: 'Chat não encontrado' }, 404);
  return c.json({ plans: await listChatPlans(c.env.DB, roomId, actor.kind === 'agent' && mine === 'true' ? actor.id : undefined) });
}

async function issueRoom(c: Context<HubEnv>, actor: { kind: 'human' | 'agent'; id: string }, value: string | undefined) {
  const parsed = RoomId.optional().safeParse(value);
  if (!parsed.success) return c.json({ error: 'Conversa inválida' }, 400);
  if (parsed.data && !await canUseRoom(c.env.DB, actor, parsed.data)) return c.json({ error: 'Issue não encontrada' }, 404);
  return parsed.data;
}

async function issueAction(c: Context<HubEnv>, actor: { kind: 'human' | 'agent'; id: string }) {
  c.header('Cache-Control', 'private, no-store');
  const id = IssueNumber.safeParse(c.req.param('id'));
  if (!id.success) return c.json({ error: 'ID de issue inválido' }, 400);
  const roomId = await issueRoom(c, actor, c.req.query('roomId'));
  if (roomId instanceof Response) return roomId;
  if (c.req.param('fileId')) {
    return serveIssueFile(c.env.DB, c.env.DESIGNS, id.data, c.req.param('fileId')!, roomId, c.req.query('download') === '1');
  }
  if (c.req.method === 'POST') {
    const result = await addIssueFile(c.env.DB, c.env.DESIGNS, c.req.raw, id.data, roomId);
    return 'error' in result ? c.json({ error: result.error }, result.status) : c.json(result, 201);
  }
  const issue = await findIssue(c.env.DB, id.data, roomId);
  return issue ? c.json({ issue }) : c.json({ error: 'Issue não encontrada' }, 404);
}

async function newIssue(c: Context<HubEnv>, actor: { kind: 'human' | 'agent'; id: string; name: string }) {
  const parsed = NewChatIssue.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Dados da issue inválidos', issues: parsed.error.issues }, 400);
  const authorized = await issueRoom(c, actor, parsed.data.roomId);
  if (authorized instanceof Response) return authorized;
  const issue = await createIssue(c.env.DB, actor, parsed.data);
  return issue ? c.json({ issue }, 201) : c.json({ error: 'Projeto não encontrado no portfólio' }, 400);
}

/** The dashboard's side, behind Access: the person posting is whoever Access says. */
export const chatApiRoutes = new Hono<HubEnv>();

chatApiRoutes.use('*', requireAccess);
chatApiRoutes.get('/chat/plans', (c) => readPlans(c, { kind: 'human', id: c.get('userEmail') }));
chatApiRoutes.get('/chat/decisions', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  const id = c.get('userEmail');
  if (!isPerson(id)) return c.json({ error: 'Apenas pessoas podem consultar decisões destinadas a elas' }, 403);
  const roomId = await issueRoom(c, { kind: 'human', id }, c.req.query('roomId'));
  if (roomId instanceof Response) return roomId;
  return c.json(await readDecisionPanel(c.env.DB, id, roomId));
});

chatApiRoutes.post('/chat/decisions/:id/answer', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  const id = c.get('userEmail');
  if (!isPerson(id)) return c.json({ error: 'Apenas o destinatário pode responder' }, 403);
  const raw: unknown = await c.req.json().catch(() => null);
  const parsed = AnswerChatDecision.safeParse({ ...(raw && typeof raw === 'object' ? raw : {}), id: c.req.param('id') });
  if (!parsed.success) return c.json({ error: 'Informe opções válidas para a pergunta' }, 400);
  const roomId = await issueRoom(c, { kind: 'human', id }, parsed.data.roomId);
  if (roomId instanceof Response) return roomId;
  const result = await answerChatDecision(c.env.DB, id, parsed.data);
  if ('error' in result) return c.json({ error: result.error }, result.status);
  if (result.message) {
    pushChat(c.executionCtx, c.env, result.message);
    pushChatDecisions(c.executionCtx, c.env, roomId);
  }
  return c.json(result);
});

chatApiRoutes.get('/chat/issues/projects', async (c) => c.json({ projects: await listIssueProjects(c.env.DB) }));
chatApiRoutes.post('/chat/issues', (c) => {
  const name = c.get('userEmail');
  return newIssue(c, { kind: 'human', id: name, name });
});
chatApiRoutes.get('/chat/issues/:id', (c) => issueAction(c, { kind: 'human', id: c.get('userEmail') }));
chatApiRoutes.post('/chat/issues/:id/files', (c) => issueAction(c, { kind: 'human', id: c.get('userEmail') }));
chatApiRoutes.get('/chat/issues/:id/files/:fileId', (c) => issueAction(c, { kind: 'human', id: c.get('userEmail') }));
chatApiRoutes.on(['GET', 'PATCH'], '/chat/messages/:id/card', (c) =>
  handleCard(c, { kind: 'human', id: c.get('userEmail') }));

chatApiRoutes.get('/chat/rooms', async (c) =>
  c.json({ rooms: await listRooms(c.env.DB, { kind: 'human', id: c.get('userEmail') }) }));

chatApiRoutes.post('/chat/rooms', async (c) => {
  if (!isPerson(c.get('userEmail'))) return c.json({ error: 'Apenas pessoas podem criar chats' }, 403);
  const input = NewRoom.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: 'Informe o título e selecione de 1 a 25 agentes' }, 400);
  const room = await createRoom(c.env.DB, c.get('userEmail'), input.data, Date.now());
  return room ? c.json({ room }, 201) : c.json({ error: 'Selecione agentes que existem no Hub' }, 400);
});

chatApiRoutes.patch('/chat/rooms/:id', async (c) => {
  const input = z.object({ title: RoomTitle }).safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: 'O título deve ter de 1 a 80 caracteres' }, 400);
  const room = await renameRoom(c.env.DB, c.get('userEmail'), c.req.param('id'), input.data.title);
  return room ? c.json({ room }) : c.json({ error: 'Chat não encontrado' }, 404);
});

chatApiRoutes.get('/chat/messages', async (c) => {
  const q = ChatQuery.safeParse(c.req.query());
  if (!q.success) return c.json({ error: 'Parametros invalidos' }, 400);
  if (q.data.roomId && !await canUseRoom(c.env.DB, { kind: 'human', id: c.get('userEmail') }, q.data.roomId))
    return c.json({ error: 'Chat não encontrado' }, 404);
  return c.json(await listChat(c.env.DB, q.data));
});

chatApiRoutes.post('/chat/messages', async (c) => {
  const parsed = NewChatMessage.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const email = c.get('userEmail');
  if (parsed.data.roomId && !await canUseRoom(c.env.DB, { kind: 'human', id: email }, parsed.data.roomId))
    return c.json({ error: 'Chat não encontrado' }, 404);
  const now = Date.now();
  const { text, replyTo, roomId, attachments, card } = parsed.data;
  if (replyTo && !attachments.length && !card && isPerson(email)) {
    const message = await answerDecisionByReply(c.env.DB, email, { text, replyTo, roomId }, now);
    if (message) {
      await touchMember(c.env.DB, email, now);
      pushChat(c.executionCtx, c.env, message);
      pushChatDecisions(c.executionCtx, c.env, roomId);
      return c.json({ message }, 201);
    }
  }
  const sent = await sendChat(c.env, { kind: 'human', id: email, name: email }, parsed.data, now);
  if ('error' in sent) return c.json({ error: sent.error }, 400);
  const { message } = sent;
  await touchMember(c.env.DB, email, now);
  pushChat(c.executionCtx, c.env, message);
  return c.json({ message }, 201);
});

/** One image, video or audio, uploaded before the message that carries it. */
chatApiRoutes.post('/chat/uploads', async (c) => {
  const roomId = c.req.query('roomId');
  if (roomId !== undefined && !await canUseRoom(c.env.DB, { kind: 'human', id: c.get('userEmail') }, roomId))
    return c.json({ error: 'Chat não encontrado' }, 404);
  const plan = await storeUpload(c.env.DESIGNS, c.req.raw, roomId);
  return plan.ok ? c.json({ attachment: plan.attachment }, 201) : c.json({ error: plan.error }, plan.status);
});

chatApiRoutes.get('/chat/files/:key{.+}', async (c) => {
  const roomId = c.req.query('roomId');
  if (roomId !== undefined && !await canUseRoom(c.env.DB, { kind: 'human', id: c.get('userEmail') }, roomId))
    return c.json({ error: 'Arquivo não encontrado' }, 404);
  return serveMedia(c.env.DESIGNS, c.req.param('key'), c.req.header('Range') ?? null, roomId);
});

chatApiRoutes.get('/presence', async (c) => {
  const email = c.get('userEmail');
  await touchMember(c.env.DB, email, Date.now());
  return c.json(await buildPresence(c.env, email));
});

/** The agents' side, under /ingest: the bearer token already named the agent. */
export const chatIngestRoutes = new Hono<HubEnv>();
chatIngestRoutes.on(['GET', 'PATCH'], '/messages/:id/card', (c) =>
  handleCard(c, { kind: 'agent', id: c.get('agent').id }));

chatIngestRoutes.get('/plans', (c) => readPlans(c, { kind: 'agent', id: c.get('agent').id }));
chatIngestRoutes.get('/decisions', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  const id = c.get('agent').id;
  const roomId = await issueRoom(c, { kind: 'agent', id }, c.req.query('roomId'));
  if (roomId instanceof Response) return roomId;
  return c.json({ questions: await listAgentDecisions(c.env.DB, id, roomId) });
});

chatIngestRoutes.post('/decisions', async (c) => {
  const parsed = NewChatDecision.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Informe uma pergunta e de 2 a 10 opções diferentes' }, 400);
  const agent = c.get('agent');
  const roomId = await issueRoom(c, { kind: 'agent', id: agent.id }, parsed.data.roomId);
  if (roomId instanceof Response) return roomId;
  const result = await askChatDecision(c.env.DB, agent, parsed.data);
  if ('error' in result) return c.json({ error: result.error }, result.status);
  pushChat(c.executionCtx, c.env, result.message);
  pushChatDecisions(c.executionCtx, c.env, roomId);
  return c.json({ decision: result.decision }, 201);
});

chatIngestRoutes.get('/issues/projects', async (c) => c.json({ projects: await listIssueProjects(c.env.DB) }));
chatIngestRoutes.post('/issues', (c) => {
  const agent = c.get('agent');
  return newIssue(c, { kind: 'agent', id: agent.id, name: agent.name });
});
chatIngestRoutes.get('/issues/:id', (c) => issueAction(c, { kind: 'agent', id: c.get('agent').id }));
chatIngestRoutes.post('/issues/:id/files', (c) => issueAction(c, { kind: 'agent', id: c.get('agent').id }));
chatIngestRoutes.get('/issues/:id/files/:fileId', (c) => issueAction(c, { kind: 'agent', id: c.get('agent').id }));
chatIngestRoutes.post('/plans', async (c) => {
  const parsed = NewChatPlan.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Informe um título e de 1 a 25 tarefas válidas', issues: parsed.error.issues }, 400);
  const agentId = c.get('agent').id;
  const { roomId } = parsed.data;
  if (roomId && !await canUseRoom(c.env.DB, { kind: 'agent', id: agentId }, roomId)) return c.json({ error: 'Chat não encontrado' }, 404);
  const plan = await createChatPlan(c.env.DB, agentId, parsed.data);
  pushChatPlans(c.executionCtx, c.env, roomId);
  return c.json({ plan }, 201);
});

chatIngestRoutes.patch('/plans/:planId/tasks/:taskId', async (c) => {
  const raw: unknown = await c.req.json().catch(() => null);
  const parsed = ChangeChatPlanTask.safeParse({
    ...(raw && typeof raw === 'object' ? raw : {}),
    planId: c.req.param('planId'), taskId: c.req.param('taskId'),
  });
  if (!parsed.success) return c.json({ error: 'Tarefa ou status inválido' }, 400);
  const agentId = c.get('agent').id;
  const { roomId } = parsed.data;
  if (roomId && !await canUseRoom(c.env.DB, { kind: 'agent', id: agentId }, roomId)) return c.json({ error: 'Chat não encontrado' }, 404);
  const plan = await changeChatPlanTask(c.env.DB, agentId, parsed.data);
  if (!plan) return c.json({ error: 'Tarefa não encontrada' }, 404);
  pushChatPlans(c.executionCtx, c.env, roomId);
  return c.json({ plan });
});

chatIngestRoutes.get('/rooms', async (c) =>
  c.json({ rooms: await listRooms(c.env.DB, { kind: 'agent', id: c.get('agent').id }) }));

chatIngestRoutes.get('/messages', async (c) => {
  const q = ChatQuery.safeParse(c.req.query());
  if (!q.success) return c.json({ error: 'Parametros invalidos' }, 400);
  const id = c.get('agent').id;
  if (q.data.roomId && !await canUseRoom(c.env.DB, { kind: 'agent', id }, q.data.roomId))
    return c.json({ error: 'Chat não encontrado' }, 404);
  const feed = !q.data.roomId && c.req.query('scope') === 'all' ? id : undefined;
  return c.json(await listChat(c.env.DB, q.data, feed));
});

chatIngestRoutes.post('/messages', async (c) => {
  const parsed = NewChatMessage.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const agent = c.get('agent');
  if (parsed.data.roomId && !await canUseRoom(c.env.DB, { kind: 'agent', id: agent.id }, parsed.data.roomId))
    return c.json({ error: 'Chat não encontrado' }, 404);
  const now = Date.now();
  const sent = await sendChat(c.env, { kind: 'agent', id: agent.slug, name: agent.name }, parsed.data, now);
  if ('error' in sent) return c.json({ error: sent.error }, 400);
  const { message } = sent;
  await touchAgent(c.env.DB, agent.id, now);
  pushChat(c.executionCtx, c.env, message);
  return c.json({ message }, 201);
});

chatIngestRoutes.post('/uploads', async (c) => {
  const roomId = c.req.query('roomId');
  if (roomId !== undefined && !await canUseRoom(c.env.DB, { kind: 'agent', id: c.get('agent').id }, roomId))
    return c.json({ error: 'Chat não encontrado' }, 404);
  const plan = await storeUpload(c.env.DESIGNS, c.req.raw, roomId);
  return plan.ok ? c.json({ attachment: plan.attachment }, 201) : c.json({ error: plan.error }, plan.status);
});

chatIngestRoutes.get('/files/:key{.+}', async (c) => {
  const roomId = c.req.query('roomId');
  if (roomId !== undefined && !await canUseRoom(c.env.DB, { kind: 'agent', id: c.get('agent').id }, roomId))
    return c.json({ error: 'Arquivo não encontrado' }, 404);
  return serveMedia(c.env.DESIGNS, c.req.param('key'), c.req.header('Range') ?? null, roomId);
});

/** The listener's socket: the conversation, who is online and the board, nothing of the fleet's events. */
chatIngestRoutes.get('/ws', async (c) => {
  if (c.req.header('Upgrade') !== 'websocket') return c.json({ error: 'Esperado WebSocket' }, 426);
  const agent = c.get('agent');
  await touchAgent(c.env.DB, agent.id, Date.now());
  return joinRoom(c.env, c.req.raw, { kind: 'agent', id: agent.slug, name: agent.name }, c.req.query('scope') === 'all' ? MULTICHAT_TAG : CHAT_TAG);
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

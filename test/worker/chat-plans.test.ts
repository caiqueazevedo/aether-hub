import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatAgentPlan, FleetMessage } from '../../src/shared/types';
import { mintAccessJwt, mockAccessJwks } from './access';
import { call, postJson, seedAgent } from './helpers';

const dashboard = '/api/chat/plans';
const ingest = '/ingest/chat/plans';
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const headersFor = async (email?: string) => ({
  'Cf-Access-Jwt-Assertion': await mintAccessJwt(email ? { email } : {}),
});
const url = (path: string, roomId?: string) => roomId ? `${path}?roomId=${roomId}` : path;

let access: Record<string, string>;
beforeEach(async () => {
  await mockAccessJwks();
  access = await headersFor();
});
afterEach(() => vi.restoreAllMocks());

async function room(agents: string[]) {
  const result = await postJson('/api/chat/rooms', { title: 'Revisão', agents }, access);
  expect(result.status).toBe(201);
  return ((await result.json()) as { room: { id: string } }).room.id;
}

async function readPlans(headers = access, path = dashboard, roomId?: string) {
  const res = await call(url(path, roomId), { headers });
  expect(res.status).toBe(200);
  expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  return ((await res.json()) as { plans: ChatAgentPlan[] }).plans;
}

async function create(token: string, body: unknown) {
  const response = await postJson(ingest, body, bearer(token));
  expect(response.status).toBe(201);
  return ((await response.json()) as { plan: ChatAgentPlan }).plan;
}

async function patch(plan: ChatAgentPlan, taskId: string, headers: Record<string, string>, status: string, roomId?: string) {
  return call(`${ingest}/${plan.id}/tasks/${taskId}`, {
    method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomId, status, agentId: 'ignorado' }),
  });
}

async function websocket(headers: Record<string, string>) {
  const response = await call('/api/ws?scope=all', { headers: { ...headers, Upgrade: 'websocket' } });
  expect(response.status).toBe(101);
  const ws = response.webSocket!;
  const messages: FleetMessage[] = [];
  ws.accept();
  ws.addEventListener('message', (event) => { if (event.data !== 'pong') messages.push(JSON.parse(event.data as string)); });
  return { ws, messages };
}

interface McpEnvelope { result: { isError?: boolean; structuredContent?: { plan?: ChatAgentPlan; plans?: ChatAgentPlan[] } } }
async function mcp(token: string, name: string, args: unknown) {
  const response = await postJson('/ingest/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, bearer(token));
  expect(response.status).toBe(200);
  return (await response.json() as McpEnvelope).result;
}

describe('planos dos agentes no chat', () => {
  it('cria tarefas ordenadas, inicia em Aguardando, e persiste mudanças sem criar mensagens', async () => {
    const agent = await seedAgent();
    const plan = await create(agent.token, { title: '  Validar o app  ', tasks: ['  Rodar testes  ', 'Revisar logs'], agentId: 'forjado' });
    expect(plan).toMatchObject({ title: 'Validar o app', agent: { slug: agent.slug }, tasks: [
      { title: 'Rodar testes', status: 'waiting' }, { title: 'Revisar logs', status: 'waiting' },
    ]});
    expect(plan.tasks[0].id).not.toBe(plan.tasks[1].id);
    for (const status of ['in_progress', 'done']) {
      const updated = await patch(plan, plan.tasks[0].id, bearer(agent.token), status);
      expect(updated.status).toBe(200);
      expect(await updated.json()).toMatchObject({ plan: { tasks: [{ status }, { status: 'waiting' }] } });
    }
    const saved = (await readPlans()).find((p) => p.id === plan.id)!;
    expect(saved.tasks.map((t) => t.status)).toEqual(['done', 'waiting']);
    expect(saved.updatedAt).toBeGreaterThanOrEqual(plan.updatedAt);
    const repeated = await patch(plan, plan.tasks[0].id, bearer(agent.token), 'done');
    expect(await repeated.json()).toEqual({ plan: saved });
    const chat = await call('/api/chat/messages', { headers: access });
    expect(await chat.json()).toMatchObject({ messages: [] });
  });

  it('protege sala, autoria, status e endpoints autenticados', async () => {
    const a = await seedAgent();
    const b = await seedAgent();
    const outsider = await seedAgent();
    const privateRoom = await room([a.slug, b.slug]);
    const anotherRoom = await room([a.slug]);
    const plan = await create(a.token, { roomId: privateRoom, title: 'Privado', tasks: ['Revisar'] });
    expect((await readPlans()).some((p) => p.id === plan.id)).toBe(false);
    expect((await readPlans(access, dashboard, privateRoom)).map((p) => p.id)).toContain(plan.id);
    expect((await readPlans(bearer(b.token), ingest, privateRoom)).map((p) => p.id)).toContain(plan.id);
    const anotherPerson = await headersFor('fora@example.com');
    expect((await call(url(dashboard, privateRoom), { headers: anotherPerson })).status).toBe(404);
    expect((await call(url(ingest, privateRoom), { headers: bearer(outsider.token) })).status).toBe(404);
    expect((await call(dashboard)).status).toBe(401);
    expect((await postJson(ingest, { title: 'Sem token', tasks: ['Não'] })).status).toBe(401);
    expect((await postJson(ingest, { roomId: privateRoom, title: 'Negado', tasks: ['Não'] }, bearer(outsider.token))).status).toBe(404);
    expect((await postJson(ingest, { title: 'Sem tarefas', tasks: [] }, bearer(a.token))).status).toBe(400);
    for (const [actor, scope] of [[b.token, privateRoom], [outsider.token, privateRoom], [a.token, anotherRoom]] as const) {
      expect((await patch(plan, plan.tasks[0].id, bearer(actor), 'done', scope)).status).toBe(404);
    }
    expect((await patch(plan, plan.tasks[0].id, bearer(a.token), 'done')).status).toBe(404);
    expect((await patch(plan, plan.tasks[0].id, bearer(a.token), 'archived', privateRoom)).status).toBe(400);
    expect((await patch(plan, crypto.randomUUID(), bearer(a.token), 'done', privateRoom)).status).toBe(404);
    expect((await readPlans(access, dashboard, privateRoom))[0].tasks[0].status).toBe('waiting');
  });

  it('publica pelo MCP, lista planos próprios e atualiza no painel autorizado sem vazar evento', async () => {
    const agent = await seedAgent();
    const other = await seedAgent();
    const privateRoom = await room([agent.slug, other.slug]);
    const owner = await websocket(access);
    const outsider = await websocket(await headersFor('fora@example.com'));
    try {
      const made = await mcp(agent.token, 'chat_plan_create', { roomId: privateRoom, title: 'Entregas', tasks: ['Escrever'] });
      expect(made.isError).toBeFalsy();
      const { plan } = made.structuredContent!;
      const args = { roomId: privateRoom, planId: plan!.id, taskId: plan!.tasks[0].id, status: 'done' };
      expect((await mcp(other.token, 'chat_plan_list', { roomId: privateRoom, mine: true })).structuredContent).toEqual({ plans: [] });
      expect((await mcp(other.token, 'chat_plan_update_task', args)).isError).toBe(true);
      expect((await mcp(agent.token, 'chat_plan_update_task', { ...args, roomId: undefined })).isError).toBe(true);
      expect((await mcp(agent.token, 'chat_plan_update_task', args)).structuredContent?.plan?.tasks[0].status).toBe('done');
      await vi.waitFor(() => {
        expect(owner.messages.filter((x) => x.kind === 'chat-plans' && x.roomId === privateRoom)).toHaveLength(2);
      });
      await create(agent.token, { title: 'Geral', tasks: ['Verificar'] });
      for (const { messages } of [owner, outsider]) {
        await vi.waitFor(() => expect(messages.some((x) => x.kind === 'chat-plans' && !x.roomId)).toBe(true));
      }
      expect(outsider.messages.some((x) => x.kind === 'chat-plans' && x.roomId === privateRoom)).toBe(false);
      expect((await readPlans(access, dashboard, privateRoom))[0].tasks[0].status).toBe('done');
    } finally {
      owner.ws.close();
      outsider.ws.close();
    }
  });
});

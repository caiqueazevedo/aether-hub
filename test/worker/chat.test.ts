import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardTask, ChatMessage, FleetMessage, Presence } from '../../src/shared/types';
import { mintAccessJwt, mockAccessJwks } from './access';
import { call, postJson, seedAgent } from './helpers';

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
let auth: Record<string, string>;

beforeEach(async () => {
  await mockAccessJwks();
  auth = { 'Cf-Access-Jwt-Assertion': await mintAccessJwt() };
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function open(path: string, headers: Record<string, string>) {
  const res = await call(path, { headers: { ...headers, Upgrade: 'websocket' } });
  const ws = res.webSocket!;
  ws.accept();
  const got: FleetMessage[] = [];
  ws.addEventListener('message', (e) => {
    if (e.data !== 'pong') got.push(JSON.parse(e.data as string));
  });
  return { ws, got };
}

async function seedTeamAgent() {
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO segments (id, slug, name, created_at, updated_at) VALUES ('seg-team', 'aetherius', 'Aetherius', ?, ?) ON CONFLICT DO NOTHING`,
  )
    .bind(now, now)
    .run();
  const agent = await seedAgent();
  await env.DB.prepare(`UPDATE agents SET segment_id = 'seg-team' WHERE id = ?`).bind(agent.id).run();
  return agent;
}

async function rpc(token: string, method: string, params?: unknown, id: number | null = 1) {
  const res = await postJson('/ingest/mcp', { jsonrpc: '2.0', ...(id === null ? {} : { id }), method, params }, bearer(token));
  return { status: res.status, body: res.status === 202 ? null : ((await res.json()) as { result?: any; error?: { code: number; message: string } }) };
}

describe('chat', () => {
  it('signs a dashboard post with the Access email and an agent post with its slug', async () => {
    const agent = await seedAgent();
    const human = await postJson('/api/chat/messages', { text: `oi @${agent.slug}, tudo certo? @ninguem` }, auth);
    expect(human.status).toBe(201);
    const { message: fromHuman } = (await human.json()) as { message: ChatMessage };
    expect(fromHuman).toMatchObject({ authorKind: 'human', author: 'caique@example.com', mentions: [agent.slug] });

    const bot = await postJson('/ingest/chat/messages', { text: 'tudo certo', replyTo: fromHuman.id, author: 'forjado' }, bearer(agent.token));
    expect(bot.status).toBe(201);
    const { message: fromBot } = (await bot.json()) as { message: ChatMessage };
    expect(fromBot).toMatchObject({ authorKind: 'agent', author: agent.slug, replyTo: fromHuman.id });

    const page = (await (await call(`/ingest/chat/messages?after=${fromHuman.id - 1}`, { headers: bearer(agent.token) })).json()) as { messages: ChatMessage[] };
    expect(page.messages.map((m) => m.id)).toEqual([fromHuman.id, fromBot.id]);
  });

  it('reads the newest page in order and pages back', async () => {
    const agent = await seedAgent();
    const ids: number[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await postJson('/ingest/chat/messages', { text: `m${i}` }, bearer(agent.token));
      ids.push(((await res.json()) as { message: ChatMessage }).message.id);
    }
    const newest = (await (await call('/api/chat/messages?limit=2', { headers: auth })).json()) as { messages: ChatMessage[]; hasMore: boolean };
    expect(newest.messages.map((m) => m.id)).toEqual(ids.slice(3));
    expect(newest.hasMore).toBe(true);
    const older = (await (await call(`/api/chat/messages?limit=2&before=${ids[3]}`, { headers: auth })).json()) as { messages: ChatMessage[] };
    expect(older.messages.map((m) => m.id)).toEqual(ids.slice(1, 3));
  });

  it('refuses an empty message and a missing token', async () => {
    const agent = await seedAgent();
    expect((await postJson('/ingest/chat/messages', { text: '   ' }, bearer(agent.token))).status).toBe(400);
    expect((await postJson('/ingest/chat/messages', { text: 'oi' })).status).toBe(401);
    expect((await postJson('/api/chat/messages', { text: 'oi' })).status).toBe(401);
  });

  it('pushes a new message to the dashboard and to listeners, and listeners skip fleet events', async () => {
    const agent = await seedAgent();
    const listener = await open('/ingest/chat/ws', bearer(agent.token));
    const dash = await open('/api/ws', auth);
    await postJson('/ingest/events', { run: { externalId: 'r1' }, events: [{ type: 'stage', message: 'x' }] }, bearer(agent.token));
    await postJson('/api/chat/messages', { text: 'alguém aí?' }, auth);

    await vi.waitFor(() => expect(listener.got.some((m) => m.kind === 'chat')).toBe(true));
    await vi.waitFor(() => expect(dash.got.some((m) => m.kind === 'chat')).toBe(true));
    expect(listener.got.every((m) => ['chat', 'presence', 'task'].includes(m.kind))).toBe(true);
    listener.ws.close();
    dash.ws.close();
  });
});

describe('presence', () => {
  it('lists members and agents, and who has a socket open', async () => {
    const agent = await seedAgent();
    const listener = await open('/ingest/chat/ws', bearer(agent.token));
    await vi.waitFor(async () => {
      const p = (await (await call('/api/presence', { headers: auth })).json()) as Presence;
      expect(p.me).toBe('caique@example.com');
      expect(p.members.find((m) => m.email === 'caique@example.com')).toBeTruthy();
      expect(p.agents.find((a) => a.slug === agent.slug)).toMatchObject({ online: true });
    });
    listener.ws.close();
    await vi.waitFor(async () => {
      const p = (await (await call('/api/presence', { headers: auth })).json()) as Presence;
      expect(p.agents.find((a) => a.slug === agent.slug)).toMatchObject({ online: false });
    });
  });

  it('a client cannot claim an identity by sending the header itself', async () => {
    const agent = await seedAgent();
    const forged = encodeURIComponent(JSON.stringify({ kind: 'agent', id: 'impostor', name: 'Impostor' }));
    const dash = await open('/api/ws', { ...auth, 'X-Room-Identity': forged });
    await vi.waitFor(async () => {
      const { online } = (await (await call('/ingest/chat/online', { headers: bearer(agent.token) })).json()) as { online: { id: string }[] };
      expect(online.some((o) => o.id === 'caique@example.com')).toBe(true);
      expect(online.some((o) => o.id === 'impostor')).toBe(false);
    });
    dash.ws.close();
  });
});

describe('mcp', () => {
  it('initializes and lists the tools', async () => {
    const agent = await seedAgent();
    const init = await rpc(agent.token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    expect(init.body?.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'agent-hub' }, capabilities: { tools: {} } });
    expect((await rpc(agent.token, 'notifications/initialized', undefined, null)).status).toBe(202);
    const list = await rpc(agent.token, 'tools/list');
    expect(list.body?.result.tools.map((t: { name: string }) => t.name)).toEqual([
      'chat_read',
      'chat_post',
      'chat_file',
      'who_is_online',
      'board_list',
      'board_create_task',
      'board_update_task',
    ]);
  });

  it('posts and reads the chat as the agent', async () => {
    const agent = await seedAgent();
    const post = await rpc(agent.token, 'tools/call', { name: 'chat_post', arguments: { text: 'vindo do MCP' } });
    const message = post.body?.result.structuredContent.message as ChatMessage;
    expect(message).toMatchObject({ author: agent.slug, text: 'vindo do MCP' });
    const read = await rpc(agent.token, 'tools/call', { name: 'chat_read', arguments: { after: message.id - 1 } });
    expect(read.body?.result.structuredContent.messages[0].id).toBe(message.id);
  });

  it('lets only the team write the board, and anyone read it', async () => {
    const outsider = await seedAgent();
    const denied = await rpc(outsider.token, 'tools/call', { name: 'board_create_task', arguments: { project: 'agent-hub', title: 'Nao pode' } });
    expect(denied.body?.result.isError).toBe(true);

    const team = await seedTeamAgent();
    const created = await rpc(team.token, 'tools/call', { name: 'board_create_task', arguments: { project: 'agent-hub', title: 'Testar o chat' } });
    const task = created.body?.result.structuredContent.task as BoardTask;
    expect(task).toMatchObject({ title: 'Testar o chat', status: 'backlog' });
    const moved = await rpc(team.token, 'tools/call', { name: 'board_update_task', arguments: { id: task.id, status: 'developing' } });
    expect(moved.body?.result.structuredContent.task.status).toBe('developing');

    const listed = await rpc(outsider.token, 'tools/call', { name: 'board_list', arguments: { status: ['developing'] } });
    expect(listed.body?.result.structuredContent.tasks.map((t: BoardTask) => t.id)).toContain(task.id);
  });

  it('answers unknown methods and tools with errors', async () => {
    const agent = await seedAgent();
    expect((await rpc(agent.token, 'resources/list')).body?.error?.code).toBe(-32601);
    expect((await rpc(agent.token, 'tools/call', { name: 'nope' })).body?.error?.code).toBe(-32602);
    expect((await call('/ingest/mcp', { headers: bearer(agent.token) })).status).toBe(405);
    expect((await postJson('/ingest/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401);
  });
});

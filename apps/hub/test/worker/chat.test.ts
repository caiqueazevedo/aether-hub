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

  it('não chama agentes quando o slug aparece apenas em código Markdown', async () => {
    const a = await seedAgent();
    const b = await seedAgent();
    const text = ['Use `@' + a.slug + '`', '', '```sh', '@' + a.slug, '```', '@' + b.slug].join('\n');
    const posted = await postJson('/api/chat/messages', { text }, auth);
    expect(posted.status).toBe(201);
    expect(await posted.json()).toMatchObject({ message: { mentions: [b.slug], text } });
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
      'agent_set_activity',
      'agent_profile_media',
      'chat_rooms',
      'chat_read',
      'chat_post',
      'chat_card',
      'chat_plan_list',
      'chat_plan_create',
      'chat_plan_update_task',
      'chat_issue_projects',
      'chat_issue_create',
      'chat_issue_read',
      'chat_decision_ask',
      'chat_decision_list',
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

describe('conversas privadas', () => {
  const roomPath = '/api/chat/rooms';
  async function create(agents: string[], title = 'Sprint') {
    const res = await postJson(roomPath, { title, agents }, auth);
    expect(res.status).toBe(201);
    return ((await res.json()) as { room: { id: string; title: string; agents: string[] } }).room;
  }
  async function anotherPerson() {
    return { 'Cf-Access-Jwt-Assertion': await mintAccessJwt({ email: 'outra@example.com' }) };
  }
  async function patch(id: string, title: string, headers = auth) {
    return call(roomPath + '/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ title }) });
  }
  const msgs = async (path: string, headers: Record<string, string>) =>
    ((await (await call(path, { headers })).json()) as { messages: ChatMessage[] }).messages;

  it('cria, renomeia e pagina o histórico sem misturar salas ou referências', async () => {
    const bot = await seedAgent();
    const outsider = await seedAgent();
    const other = await anotherPerson();
    const a = await create([bot.slug], '  Sprint  ');
    const b = await create([bot.slug, outsider.slug], 'Revisão');
    expect(a.title).toBe('Sprint');
    expect((await postJson(roomPath, { title: 'x', agents: ['nao-existe'] }, auth)).status).toBe(400);
    expect((await patch(a.id, '   ')).status).toBe(400);
    expect((await patch(a.id, 'Proibido', other)).status).toBe(404);
    expect((await (await patch(a.id, '  Sprint mobile  ')).json())).toMatchObject({ room: { id: a.id, title: 'Sprint mobile', agents: [bot.slug] } });
    expect(await (await call(roomPath, { headers: other })).json()).toEqual({ rooms: [] });
    expect(await (await call('/ingest/chat/rooms', { headers: bearer(outsider.token) })).json()).toMatchObject({ rooms: [{ id: b.id }] });

    const general = await postJson('/api/chat/messages', { text: 'Geral' }, auth);
    expect(general.status).toBe(201);
    const generalId = (await general.json() as { message: ChatMessage }).message.id;
    const priv = await postJson('/api/chat/messages', { text: 'Só sprint', roomId: a.id }, auth);
    const first = (await priv.json() as { message: ChatMessage }).message;
    expect(priv.status).toBe(201);
    expect(first).toMatchObject({ roomId: a.id, text: 'Só sprint' });
    const answer = await postJson('/ingest/chat/messages', { text: 'Resposta', roomId: a.id, replyTo: first.id }, bearer(bot.token));
    expect(answer.status).toBe(201);
    expect((await postJson('/ingest/chat/messages', { text: 'Não é desta sala', roomId: b.id, replyTo: first.id }, bearer(bot.token))).status).toBe(400);
    expect((await postJson('/ingest/chat/messages', { text: 'Não publique no geral', replyTo: first.id }, bearer(bot.token))).status).toBe(400);
    expect((await postJson('/ingest/chat/messages', { text: 'Negado', roomId: a.id }, bearer(outsider.token))).status).toBe(404);
    expect((await call('/api/chat/messages?roomId=' + a.id, { headers: other })).status).toBe(404);
    expect((await call('/ingest/chat/messages?roomId=' + a.id, { headers: bearer(outsider.token) })).status).toBe(404);
    expect((await msgs('/api/chat/messages?after=' + (generalId - 1), auth)).map((m) => m.text)).toEqual(['Geral']);
    const page = await msgs('/api/chat/messages?limit=1&roomId=' + a.id, auth);
    expect(page.map((m) => [m.text, m.replyTo])).toEqual([['Resposta', first.id]]);
    expect((await msgs('/api/chat/messages?before=' + page[0].id + '&roomId=' + a.id, auth)).map((m) => m.text)).toEqual(['Só sprint']);
    expect((await msgs('/ingest/chat/messages?scope=all&after=' + (generalId - 1), bearer(bot.token))).map((m) => m.text)).toEqual(['Geral', 'Só sprint', 'Resposta']);
    expect((await msgs('/ingest/chat/messages?scope=all&after=' + (generalId - 1), bearer(outsider.token))).map((m) => m.text)).toEqual(['Geral']);
  });

  it('envia eventos só para clientes atualizados e autorizados', async () => {
    const bot = await seedAgent();
    const outsider = await seedAgent();
    const a = await create([bot.slug]);
    const others = await anotherPerson();
    const clients = await Promise.all([
      open('/api/ws?scope=all', auth), open('/ingest/chat/ws?scope=all', bearer(bot.token)),
      open('/api/ws?scope=all', others), open('/ingest/chat/ws?scope=all', bearer(outsider.token)),
      open('/ingest/chat/ws', bearer(bot.token)), open('/api/ws', auth),
    ]);
    try {
      await postJson('/api/chat/messages', { text: 'Privado', roomId: a.id }, auth);
      for (const { got } of clients.slice(0, 2))
        await vi.waitFor(() => expect(got.some((x) => x.kind === 'chat' && x.message.roomId === a.id)).toBe(true));
      await postJson('/api/chat/messages', { text: 'Sinal público' }, auth);
      for (const { got } of clients) {
        await vi.waitFor(() => expect(got.some((x) => x.kind === 'chat' && x.message.text === 'Sinal público')).toBe(true));
      }
      for (const { got } of clients.slice(2)) expect(got.some((x) => x.kind === 'chat' && x.message.roomId)).toBe(false);
    } finally {
      for (const { ws } of clients) ws.close();
    }
  });

  it('restringe anexos privados no upload, na leitura, no envio e no MCP', async () => {
    const bot = await seedAgent();
    const outsider = await seedAgent();
    const a = await create([bot.slug]);
    const form = new FormData();
    form.set('file', new File([new Uint8Array([137, 80, 78, 71])], 'referencia.png', { type: 'image/png' }));
    const upload = await call('/api/chat/uploads?roomId=' + a.id, { method: 'POST', headers: auth, body: form });
    expect(upload.status).toBe(201);
    const { attachment } = await upload.json() as { attachment: { key: string } };
    const path = '/api/chat/files/' + attachment.key;
    const scoped = path + '?roomId=' + a.id;
    expect((await call(path, { headers: auth })).status).toBe(404);
    expect((await call(scoped, { headers: await anotherPerson() })).status).toBe(404);
    expect((await call(scoped, { headers: auth })).headers.get('Cache-Control')).toContain('no-store');
    expect((await postJson('/api/chat/messages', { attachments: [attachment.key] }, auth)).status).toBe(400);
    const sent = await postJson('/api/chat/messages', { attachments: [attachment.key], roomId: a.id }, auth);
    expect(sent.status).toBe(201);
    const read = (token: string, name: string, args: Record<string, unknown>) =>
      rpc(token, 'tools/call', { name, arguments: args });
    expect((await read(outsider.token, 'chat_read', { roomId: a.id })).body?.result.isError).toBe(true);
    expect((await read(outsider.token, 'chat_post', { roomId: a.id, text: 'Não pode' })).body?.result.isError).toBe(true);
    expect((await read(bot.token, 'chat_rooms', {})).body?.result.structuredContent.rooms).toMatchObject([{ id: a.id }]);
    const messages = (await read(bot.token, 'chat_read', { roomId: a.id })).body?.result.structuredContent.messages;
    expect(messages[0].attachments[0].url).toContain('?roomId=' + a.id);
    expect((await read(bot.token, 'chat_file', { key: attachment.key })).body?.result.isError).toBe(true);
    expect((await read(outsider.token, 'chat_file', { key: attachment.key, roomId: a.id })).body?.result.isError).toBe(true);
    expect((await read(bot.token, 'chat_file', { key: attachment.key, roomId: a.id })).body?.result.content[0].type).toBe('image');
  });
});

describe('cartões do chat', () => {
  const endpoint = (id: number, roomId?: string, agent = false) =>
    (agent ? '/ingest/chat' : '/api/chat') + '/messages/' + id + '/card' + (roomId ? '?roomId=' + roomId : '');
  function change(path: string, action: unknown, headers = auth) {
    return call(path, { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(action) });
  }

  it('valida opções, limita escolha única e mantém seleção por identidade', async () => {
    const card = { kind: 'poll', title: 'Prioridade', multiple: false, options: ['Web', 'App'] };
    expect((await postJson('/api/chat/messages', { card: { ...card, options: ['App', ' app '] } }, auth)).status).toBe(400);
    expect((await postJson('/api/chat/messages', { card: { ...card, options: Array.from({length: 11}, (_, i) => String(i)) } }, auth)).status).toBe(400);
    const res = await postJson('/api/chat/messages', { card }, auth);
    expect(res.status).toBe(201);
    const { message } = await res.json() as { message: ChatMessage };
    expect(message.card).toEqual(card);
    const path = endpoint(message.id);
    expect((await change(path, { kind: 'poll', selection: [0, 1] })).status).toBe(400);
    expect((await change(path, { kind: 'poll', selection: [2] })).status).toBe(400);
    expect((await change(path, { kind: 'poll', selection: [0, 0] })).status).toBe(400);
    expect(await (await change(path, { kind: 'poll', selection: [1] })).json()).toEqual({ state: { kind: 'poll', counts: [0, 1], selection: [1] } });
    const agent = await seedAgent();
    const other = await call(endpoint(message.id, undefined, true), { headers: bearer(agent.token) });
    expect(other.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await other.json()).toEqual({ state: { kind: 'poll', counts: [0, 1], selection: [] } });
    expect(await (await change(endpoint(message.id, undefined, true), { kind: 'poll', selection: [0] }, bearer(agent.token))).json())
      .toEqual({ state: { kind: 'poll', counts: [1, 1], selection: [0] } });
    expect(await (await change(path, { kind: 'poll', selection: [] })).json()).toEqual({ state: { kind: 'poll', counts: [1, 0], selection: [] } });
  });

  it('permite votos múltiplos, substitui o voto anterior e devolve o cartão no histórico', async () => {
    const agent = await seedAgent();
    const card = { kind: 'poll', title: 'Tecnologias', multiple: true, options: ['A', 'B', 'C'] };
    const posted = await rpc(agent.token, 'tools/call', { name: 'chat_post', arguments: { card } });
    const { message } = posted.body!.result.structuredContent as { message: ChatMessage };
    const state = (selection: number[]) => rpc(agent.token, 'tools/call', {
      name: 'chat_card', arguments: { messageId: message.id, action: { kind: 'poll', selection } },
    });
    expect((await state([2, 0])).body!.result.structuredContent).toEqual({ card, state: { kind: 'poll', counts: [1, 0, 1], selection: [0, 2] } });
    expect((await state([1])).body!.result.structuredContent.state).toEqual({ kind: 'poll', counts: [0, 1, 0], selection: [1] });
    const page = await call('/api/chat/messages', { headers: auth });
    expect(await page.json()).toMatchObject({ messages: expect.arrayContaining([expect.objectContaining({ id: message.id, card })]) });
  });

  it('compartilha subtarefas só na conversa certa e não vaza o evento ao mudar estado', async () => {
    const agent = await seedAgent();
    const outsider = await seedAgent();
    const created = await postJson('/api/chat/rooms', { title: 'Teste', agents: [agent.slug] }, auth);
    const { room } = await created.json() as { room: { id: string } };
    const me = await open('/api/ws?scope=all', auth);
    const other = await open('/api/ws?scope=all', { 'Cf-Access-Jwt-Assertion': await mintAccessJwt({ email: 'fora@example.com' }) });
    try {
      const card = { kind: 'checklist', title: 'Testar', items: [{ text: 'Validar', subtasks: ['Desktop', 'Celular'] }] };
      const sent = await postJson('/api/chat/messages', { roomId: room.id, card }, auth);
      expect(sent.status).toBe(201);
      const { message } = await sent.json() as { message: ChatMessage };
      const path = endpoint(message.id, room.id);
      const agentPath = endpoint(message.id, room.id, true);
      expect((await call(endpoint(message.id), { headers: auth })).status).toBe(404);
      expect((await call(agentPath, { headers: bearer(outsider.token) })).status).toBe(404);
      expect((await change(agentPath, {kind:'checklist',key:'0.1',checked:true}, bearer(outsider.token))).status).toBe(404);
      expect((await change(path, {kind:'checklist',key:'0.2',checked:true})).status).toBe(400);
      const marked = await change(agentPath, {kind:'checklist',key:'0.1',checked:true}, bearer(agent.token));
      expect(await marked.json()).toEqual({state:{kind:'checklist',checked:['0.1']}});
      expect(await (await call(path, {headers:auth})).json()).toEqual({state:{kind:'checklist',checked:['0.1']}});
      await vi.waitFor(() => expect(me.got).toContainEqual({kind:'chat-card',roomId:room.id,messageId:message.id}));
      expect(other.got.some((x) => x.kind === 'chat-card' && x.roomId === room.id)).toBe(false);
      expect(await (await change(path, {kind:'checklist',key:'0.1',checked:false})).json()).toEqual({state:{kind:'checklist',checked:[]}});
    } finally {
      me.ws.close();
      other.ws.close();
    }
  });
});

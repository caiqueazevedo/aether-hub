import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatDecision, ChatDecisionPanel, ChatIssue, ChatMessage } from '../../src/shared/types';
import { readTextAnswer } from '../../src/worker/chat-decisions';
import { mintAccessJwt, mockAccessJwks } from './access';
import { call, postJson, seedAgent } from './helpers';

const dash = '/api/chat/decisions';
const ingest = '/ingest/chat/decisions';
const bearer = (token: string) => ({ Authorization: 'Bearer ' + token });
let auth: Record<string, string>;
beforeEach(async () => {
  await mockAccessJwks();
  auth = { 'Cf-Access-Jwt-Assertion': await mintAccessJwt() };
});
afterEach(() => vi.restoreAllMocks());
const scoped = (path: string, room?: string) => path + (room ? '?roomId=' + room : '');

async function createRoom(agents: string[], title: string) {
  const res = await postJson('/api/chat/rooms', { title, agents }, auth);
  expect(res.status).toBe(201);
  return (await res.json() as { room: { id: string } }).room.id;
}
async function makeIssue(roomId?: string) {
  const res = await postJson('/api/chat/issues', { title: 'Ajustar agenda', roomId }, auth);
  expect(res.status).toBe(201);
  return (await res.json() as { issue: ChatIssue }).issue;
}
async function readIssue(id: number, roomId?: string) {
  return (await (await call(scoped('/api/chat/issues/' + id, roomId), { headers: auth })).json() as { issue: ChatIssue }).issue;
}
async function panel(roomId?: string, headers = auth) {
  const res = await call(scoped(dash, roomId), { headers });
  expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  return await res.json() as ChatDecisionPanel;
}
async function ask(token: string, extra: Record<string, unknown> = {}) {
  const res = await postJson(ingest, { question: 'Qual opção seguir?', options: ['A', 'B'], ...extra }, bearer(token));
  expect(res.status).toBe(201);
  return (await res.json() as { decision: ChatDecision }).decision;
}
const answer = (id: string, selection: number[], roomId?: string, headers = auth) =>
  postJson(dash + '/' + id + '/answer', { roomId, selection }, headers);
async function reply(decision: ChatDecision, text: string, roomId?: string, headers = auth) {
  const res = await postJson('/api/chat/messages', { roomId, text, replyTo: decision.questionMessageId }, headers);
  expect(res.status).toBe(201);
  return (await res.json() as { message: ChatMessage }).message;
}
async function rpc(token: string, tool: string, args: unknown) {
  const res = await postJson('/ingest/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }, bearer(token));
  expect(res.status).toBe(200);
  return (await res.json() as { result: { isError?: boolean; structuredContent?: { questions: ChatDecision[] } } }).result;
}

describe('decisões e bloqueios no chat', () => {
  it('só desbloqueia a issue após a última resposta e registra cada resposta no mesmo chat com @menção', async () => {
    const a = await seedAgent();
    const b = await seedAgent();
    const roomId = await createRoom([a.slug, b.slug], 'Planejamento');
    const issue = await makeIssue(roomId);
    const one = await ask(a.token, { roomId, issueId: issue.id });
    const two = await ask(b.token, { roomId, issueId: issue.id, multiple: true, options: ['A', 'B', 'C'] });
    expect((await readIssue(issue.id, roomId))).toMatchObject({ status: 'blocked', blockingDecisions: 2 });
    expect((await panel(roomId)).blockers).toHaveLength(2);
    expect(one.questionMessageId).toEqual(expect.any(Number));
    expect(two.questionMessageId).not.toBe(one.questionMessageId);
    expect((await panel(roomId)).questions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: one.id, questionMessageId: one.questionMessageId }),
      expect.objectContaining({ id: two.id, questionMessageId: two.questionMessageId }),
    ]));
    expect((await answer(one.id, [0, 1], roomId)).status).toBe(400);

    const first = await answer(one.id, [1], roomId);
    expect(first.status).toBe(200);
    const f = await first.json() as { decision: ChatDecision; message: ChatMessage };
    expect(f.decision.selection).toEqual([1]);
    expect(f.message).toMatchObject({ roomId, authorKind: 'human', mentions: [a.slug], replyTo: one.questionMessageId });
    expect(f.message.text).toContain('#ISS-' + issue.id);
    expect((await readIssue(issue.id, roomId))?.blockingDecisions).toBe(1);

    const second = await answer(two.id, [2, 0], roomId);
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ decision: { selection: [0, 2] } });
    expect((await readIssue(issue.id, roomId)).status).toBe('open');
    expect((await panel(roomId)).blockers).toEqual([]);
    const context = await call(scoped('/ingest/chat/messages', roomId), { headers: bearer(b.token) });
    const { messages } = await context.json() as { messages: ChatMessage[] };
    expect(messages).toHaveLength(4);
    expect(messages.at(-1)?.mentions).toEqual([b.slug]);
    expect(messages.at(-1)?.text).toContain('Decisão');
  });

  it('retorna o inbox de todas as salas visíveis só ao destinatário e rejeita vínculos fora da conversa', async () => {
    const agent = await seedAgent();
    const outsider = await seedAgent();
    const one = await createRoom([agent.slug], 'A');
    const two = await createRoom([agent.slug], 'B');
    const issue = await makeIssue(one);
    const fromOne = await ask(agent.token, { roomId: one, issueId: issue.id });
    const fromTwo = await ask(agent.token, { roomId: two });
    expect((await panel(two)).questions.map(q => q.id)).toEqual(expect.arrayContaining([fromOne.id, fromTwo.id]));
    const other = { 'Cf-Access-Jwt-Assertion': await mintAccessJwt({ email: 'outra@example.com' }) };
    expect((await panel(undefined, other)).questions).toEqual([]);
    expect((await answer(fromOne.id, [0], one, other)).status).toBe(404);
    expect((await answer(fromOne.id, [0], two)).status).toBe(404);
    const invalidRoom = await postJson(ingest, { roomId: two, issueId: issue.id, question: 'Não', options: ['A', 'B'] }, bearer(agent.token));
    expect(invalidRoom.status).toBe(404);
    const invalidAgent = await postJson(ingest, { roomId: one, question: 'Não', options: ['A', 'B'] }, bearer(outsider.token));
    expect(invalidAgent.status).toBe(404);
    expect((await rpc(outsider.token, 'chat_decision_list', { roomId: one })).isError).toBe(true);
    expect((await rpc(agent.token, 'chat_decision_list', { roomId: one })).structuredContent?.questions[0].id).toBe(fromOne.id);
  });

  it('registra o destinatário do Geral e torna o reenvio idempotente, sem alterar uma decisão tomada', async () => {
    const agent = await seedAgent();
    await call('/api/presence', { headers: auth });
    const payload = { question: 'Qual?', options: ['A', 'B'] };
    expect((await postJson(ingest, payload, bearer(agent.token))).status).toBe(400);
    expect((await postJson(ingest, { ...payload, recipient: 'desconhecido@example.com' }, bearer(agent.token))).status).toBe(404);
    const decision = await ask(agent.token, { recipient: 'CAIQUE@example.com' });
    const responses = await Promise.all([answer(decision.id, [0]), answer(decision.id, [0])]);
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    const resolutions = await Promise.all(responses.map(r => r.json())) as { decision: ChatDecision; message?: ChatMessage }[];
    expect(resolutions.filter(r => !!r.message)).toHaveLength(1);
    expect(resolutions[0].decision.answerMessageId).toEqual(resolutions[1].decision.answerMessageId);
    expect((await answer(decision.id, [1])).status).toBe(409);
  });

  it('fecha a decisão e libera a issue quando a resposta escrita traz o texto da opção', async () => {
    const agent = await seedAgent();
    const roomId = await createRoom([agent.slug], 'Resposta por texto');
    const issue = await makeIssue(roomId);
    const decision = await ask(agent.token, { roomId, issueId: issue.id, options: ['Aprovo', 'Não aprovo'] });
    const sent = await reply(decision, 'aprovo!', roomId);
    expect(sent).toMatchObject({ authorKind: 'human', roomId, mentions: [agent.slug], replyTo: decision.questionMessageId });
    expect(sent.text).toContain('- Aprovo');
    expect((await panel(roomId)).questions.find((q) => q.id === decision.id)).toMatchObject({ selection: [0], answerMessageId: sent.id });
    expect((await readIssue(issue.id, roomId)).status).toBe('open');
    expect((await reply(decision, 'Não aprovo', roomId)).text).toBe('Não aprovo');
    expect((await panel(roomId)).questions.find((q) => q.id === decision.id)?.selection).toEqual([0]);
  });

  it('mantém a decisão aberta em resposta livre, de outra pessoa, com cartão ou fora da pergunta', async () => {
    const agent = await seedAgent();
    await call('/api/presence', { headers: auth });
    const decision = await ask(agent.token, { recipient: 'caique@example.com', options: ['Sim', 'Não'] });
    const other = { 'Cf-Access-Jwt-Assertion': await mintAccessJwt({ email: 'outra@example.com' }) };
    const free = await reply(decision, 'Sim, mas só amanhã');
    expect(free).toMatchObject({ text: 'Sim, mas só amanhã', replyTo: decision.questionMessageId });
    expect((await reply(decision, 'Sim', undefined, other)).text).toBe('Sim');
    expect((await postJson('/api/chat/messages', { text: 'Sim' }, auth)).status).toBe(201);
    expect((await postJson('/api/chat/messages', { text: 'Sim', replyTo: free.id }, auth)).status).toBe(201);
    const byAgent = await postJson('/ingest/chat/messages', { text: 'Sim', replyTo: decision.questionMessageId }, bearer(agent.token));
    expect(byAgent.status).toBe(201);
    const card = { kind: 'poll', title: 'Enquete', options: ['Um', 'Dois'], multiple: false };
    const withCard = await postJson('/api/chat/messages', { text: 'Sim', replyTo: decision.questionMessageId, card }, auth);
    expect(withCard.status).toBe(201);
    expect((await panel()).questions.find((q) => q.id === decision.id)).toMatchObject({ selection: null, answeredAt: null });
    expect((await reply(decision, '2')).text).toContain('- Não');
    expect((await panel()).questions.find((q) => q.id === decision.id)?.selection).toEqual([1]);
  });

  it.each([
    ['APROVO.', ['Aprovo', 'Não aprovo'], false, [0]],
    ['nao aprovo', ['Aprovo', 'Não aprovo'], false, [1]],
    ['opção 2', ['A', 'B'], false, [1]],
    ['2)', ['A', 'B'], false, [1]],
    ['3', ['A', 'B'], false, null],
    ['0', ['A', 'B'], false, null],
    ['2', ['2', '3'], false, null],
    ['3', ['2', '3'], false, [1]],
    ['1, 2', ['A', 'B'], false, null],
    ['1, 3', ['A', 'B', 'C'], true, [0, 2]],
    ['a e c', ['A', 'B', 'C'], true, [0, 2]],
    ['Um e dois', ['Um e dois', 'Três'], true, [0]],
    ['1 e talvez 2', ['A', 'B'], true, null],
    ['!', ['A', 'B'], false, null],
  ])('lê "%s" entre %j (múltipla: %s) como %j', (text, options, multiple, expected) => {
    expect(readTextAnswer(text, options, multiple)).toEqual(expected);
  });
});

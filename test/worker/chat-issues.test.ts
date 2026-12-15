import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatIssue, ChatIssueAttachment } from '../../src/shared/types';
import { mintAccessJwt, mockAccessJwks } from './access';
import { call, postJson, seedAgent } from './helpers';

const dash = '/api/chat/issues';
const ingest = '/ingest/chat/issues';
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
let auth: Record<string, string>;
beforeEach(async () => { await mockAccessJwks(); auth = { 'Cf-Access-Jwt-Assertion': await mintAccessJwt() }; });
afterEach(() => vi.restoreAllMocks());
const otherPerson = async () => ({ 'Cf-Access-Jwt-Assertion': await mintAccessJwt({ email: 'outra@example.com' }) });
function scoped(path: string, roomId?: string) { return roomId ? path + '?roomId=' + roomId : path; }

async function room(agents: string[], title: string) {
  const response = await postJson('/api/chat/rooms', { title, agents }, auth);
  expect(response.status).toBe(201);
  return ((await response.json()) as { room: { id: string } }).room.id;
}
async function make(payload: Record<string, unknown>, path = dash, headers = auth) {
  const res = await postJson(path, payload, headers);
  expect(res.status).toBe(201);
  return ((await res.json()) as { issue: ChatIssue }).issue;
}
async function attach(id: number, f: File, roomId?: string, base = dash, headers = auth) {
  const form = new FormData();
  form.set('file', f);
  return call(scoped(base + '/' + id + '/files', roomId), { method: 'POST', headers, body: form });
}
async function rpc(agent: string, name: string, args: unknown) {
  const r = await postJson('/ingest/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, bearer(agent));
  expect(r.status).toBe(200);
  return (await r.json() as { result: { isError?: boolean; structuredContent?: { issue: ChatIssue; reference?: string } } }).result;
}

describe('issues do chat', () => {
  it('cria e lê uma issue com ID, projeto do portfólio, datas e autor autenticado', async () => {
    await env.DB.prepare("INSERT INTO portfolio_apps (id,name,tier,status,reported_at) VALUES ('qa-app','Portal QA','foco','active',1) ON CONFLICT DO NOTHING").run();
    expect(await (await call(dash + '/projects', { headers: auth })).json()).toMatchObject({
      projects: expect.arrayContaining([{ id: 'qa-app', name: 'Portal QA' }]),
    });
    const issue = await make({
      title: ' Corrigir login ', description: 'Primeiro parágrafo.\n\nSegundo.', type: 'bug', priority: 'urgent',
      projectId: 'qa-app', assignee: '@muse', dueAt: 1797372000000, author: 'forjado',
    });
    expect(issue).toMatchObject({ title: 'Corrigir login', description: 'Primeiro parágrafo.\n\nSegundo.',
      type: 'bug', status: 'open', priority: 'urgent', project: { id: 'qa-app', name: 'Portal QA' },
      author: { kind: 'human', name: 'caique@example.com' }, assignee: '@muse', dueAt: 1797372000000, attachments: [] });
    const read = await call(`${dash}/${issue.id}`, { headers: auth });
    expect(read.headers.get('Cache-Control')).toContain('no-store');
    expect(await read.json()).toEqual({ issue });
    expect((await postJson(dash, { title: 'Projeto desconhecido', projectId: 'não existe' }, auth)).status).toBe(400);
    expect((await postJson(dash, { title: '  ' }, auth)).status).toBe(400);
    expect((await call(`${dash}/${issue.id}`)).status).toBe(401);
  });

  it('respeita o chat privado na leitura via HTTP e MCP, sem impedir referências ao Geral', async () => {
    const agent = await seedAgent();
    const stranger = await seedAgent();
    const x = await room([agent.slug], 'Privado');
    const y = await room([agent.slug], 'Outro privado');
    const made = await rpc(agent.token, 'chat_issue_create', { roomId: x, title: 'Privada', priority: 'high' });
    const { issue, reference } = made.structuredContent!;
    expect(reference).toBe('#ISS-' + issue.id);
    expect(issue.author).toEqual({ kind: 'agent', name: agent.slug });
    const ownPath = dash + '/' + issue.id;
    expect((await call(ownPath, { headers: auth })).status).toBe(404);
    expect((await call(scoped(ownPath, y), { headers: auth })).status).toBe(404);
    expect((await call(scoped(ownPath, x), { headers: await otherPerson() })).status).toBe(404);
    expect((await call(scoped(ownPath, x), { headers: auth })).status).toBe(200);
    expect((await rpc(stranger.token, 'chat_issue_read', { reference, roomId: x })).isError).toBe(true);
    expect((await rpc(agent.token, 'chat_issue_read', { reference, roomId: y })).isError).toBe(true);
    expect((await rpc(agent.token, 'chat_issue_read', { reference, roomId: x })).structuredContent?.issue.id).toBe(issue.id);
    expect((await postJson(ingest, { roomId: x, title: 'Negada' }, bearer(stranger.token))).status).toBe(404);
    const general = await make({ title: 'Aberta no geral' });
    expect((await call(scoped(dash + '/' + general.id, x), { headers: auth })).status).toBe(200);
  });

  it('anexa imagens verificadas e baixa outros arquivos sem executá-los; protege o anexo por issue e sala', async () => {
    const agent = await seedAgent();
    const x = await room([agent.slug], 'Anexos privados');
    const issue = await make({ roomId: x, title: 'Ver evidência' });
    const other = await make({ roomId: x, title: 'Outro item' });
    const png = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'captura.png', { type: 'image/png' });
    const image = await attach(issue.id, png, x, ingest, bearer(agent.token));
    expect(image.status).toBe(201);
    const { attachment } = await image.json() as { attachment: ChatIssueAttachment };
    const filePath = `${dash}/${issue.id}/files/${attachment.id}`;
    expect((await call(filePath, { headers: auth })).status).toBe(404);
    expect((await call(scoped(filePath, x), { headers: await otherPerson() })).status).toBe(404);
    expect((await call(scoped(`${dash}/${other.id}/files/${attachment.id}`, x), { headers: auth })).status).toBe(404);
    const fetched = await call(scoped(filePath, x), { headers: auth });
    expect(fetched.headers.get('content-disposition')).toMatch(/^inline/);
    expect(fetched.headers.get('content-type')).toBe('image/png');
    expect(await fetched.arrayBuffer()).toEqual(await png.arrayBuffer());
    const html = await attach(issue.id, new File(['<script>'], 'relatório.html', { type: 'image/png' }), x);
    const raw = (await html.json() as { attachment: ChatIssueAttachment }).attachment;
    expect(raw.contentType).toBe('application/octet-stream');
    const download = await call(scoped(`${dash}/${issue.id}/files/${raw.id}`, x), { headers: auth });
    expect(download.headers.get('content-disposition')).toMatch(/^attachment/);
    expect(download.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new TextDecoder().decode(await download.arrayBuffer())).toBe('<script>');
    const full = await call(scoped(dash + '/' + issue.id, x), { headers: auth });
    expect(await full.json()).toMatchObject({ issue: { attachments: expect.arrayContaining([attachment, raw]) } });
  });

  it('limita uploads por issue e retorna o link só para o agente autorizado', async () => {
    const agent = await seedAgent();
    const { id } = await make({ title: 'Vários arquivos' }, ingest, bearer(agent.token));
    const outcomes = await Promise.all(Array.from({ length: 11 }, (_, i) => attach(id, new File(['x'], `${i}.txt`))));
    expect(outcomes.filter((r) => r.status === 201)).toHaveLength(10);
    expect(outcomes.filter((r) => r.status === 409)).toHaveLength(1);
    const read = await rpc(agent.token, 'chat_issue_read', { reference: '#ISS-' + id });
    expect(read.structuredContent?.issue.attachments).toHaveLength(10);
    expect(read.structuredContent?.issue.attachments[0]).toMatchObject({ url: expect.stringMatching(new RegExp('/ingest/chat/issues/' + id + '/files/')) });
  });
});

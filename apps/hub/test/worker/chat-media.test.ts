import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ChatAttachment, ChatMessage } from '../../src/shared/types';
import { mediaType, parseRange, planMedia, safeName } from '../../src/worker/chat-media';
import { mintAccessJwt, mockAccessJwks } from './access';
import { call, postJson, seedAgent } from './helpers';

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
let auth: Record<string, string>;

beforeEach(async () => {
  await mockAccessJwks();
  auth = { 'Cf-Access-Jwt-Assertion': await mintAccessJwt() };
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

async function upload(path: string, headers: Record<string, string>, file: File) {
  const form = new FormData();
  form.append('file', file);
  return call(path, { method: 'POST', headers, body: form });
}

async function rpc(token: string, name: string, args: unknown) {
  const res = await postJson('/ingest/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, bearer(token));
  return ((await res.json()) as { result: { content: { type: string; text?: string; data?: string; mimeType?: string }[]; structuredContent?: any; isError?: boolean } }).result;
}

describe('chat media helpers', () => {
  it('takes only media the browser plays and names files safely', () => {
    expect(mediaType('a.png', 'image/png')).toBe('image/png');
    expect(mediaType('voz.m4a', 'audio/x-m4a')).toBe('audio/mp4');
    expect(mediaType('clip.mov', '')).toBe('video/quicktime');
    expect(mediaType('logo.svg', 'image/svg+xml')).toBeNull();
    expect(mediaType('page.html', 'text/html')).toBeNull();
    expect(safeName('../../etc/Foto da Tela!.png', 'image/png')).toBe('Foto-da-Tela.png');
    expect(safeName('', 'audio/webm')).toBe('audio.webm');
    expect(planMedia('big.mp4', 'video/mp4', 51 * 1024 * 1024, crypto.randomUUID())).toMatchObject({ ok: false, status: 413 });
  });

  it('reads one byte range', () => {
    expect(parseRange('bytes=0-9', 100)).toEqual({ offset: 0, length: 10 });
    expect(parseRange('bytes=90-', 100)).toEqual({ offset: 90, length: 10 });
    expect(parseRange('bytes=-5', 100)).toEqual({ offset: 95, length: 5 });
    expect(parseRange('bytes=200-', 100)).toBe('invalid');
    expect(parseRange('bytes=0-1,4-5', 100)).toBeNull();
    expect(parseRange(null, 100)).toBeNull();
  });
});

describe('/api/chat media', () => {
  it('uploads an image, sends it without text and serves it back, with ranges', async () => {
    const up = await upload('/api/chat/uploads', auth, new File([PNG], 'tela.png', { type: 'image/png' }));
    expect(up.status).toBe(201);
    const { attachment } = (await up.json()) as { attachment: ChatAttachment };
    expect(attachment).toMatchObject({ name: 'tela.png', type: 'image/png', size: PNG.byteLength, kind: 'image' });
    expect(attachment.key).toMatch(/^chat\/[a-f0-9-]{36}\/tela\.png$/);

    const sent = await postJson('/api/chat/messages', { text: '', attachments: [attachment.key] }, auth);
    expect(sent.status).toBe(201);
    const { message } = (await sent.json()) as { message: ChatMessage };
    expect(message.text).toBe('');
    expect(message.attachments).toEqual([attachment]);

    const page = (await (await call('/api/chat/messages?limit=1', { headers: auth })).json()) as { messages: ChatMessage[] };
    expect(page.messages[0].attachments).toEqual([attachment]);

    const file = await call(`/api/chat/files/${attachment.key}`, { headers: auth });
    expect(file.status).toBe(200);
    expect(file.headers.get('Content-Type')).toBe('image/png');
    expect(file.headers.get('Accept-Ranges')).toBe('bytes');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(PNG);

    const part = await call(`/api/chat/files/${attachment.key}`, { headers: { ...auth, Range: 'bytes=2-5' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('Content-Range')).toBe(`bytes 2-5/${PNG.byteLength}`);
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(PNG.slice(2, 6));
    expect((await call(`/api/chat/files/${attachment.key}`, { headers: { ...auth, Range: 'bytes=999-' } })).status).toBe(416);
  });

  it('refuses other file types, made-up attachments and strangers', async () => {
    expect((await upload('/api/chat/uploads', auth, new File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' }))).status).toBe(415);
    expect((await upload('/api/chat/uploads', auth, new File(['<p>'], 'x.html', { type: 'text/html' }))).status).toBe(415);
    expect((await call('/api/chat/uploads', { method: 'POST', headers: auth, body: new FormData() })).status).toBe(400);
    expect((await postJson('/api/chat/messages', { text: '', attachments: [] }, auth)).status).toBe(400);
    expect((await postJson('/api/chat/messages', { text: 'oi', attachments: [`chat/${crypto.randomUUID()}/nada.png`] }, auth)).status).toBe(400);
    expect((await postJson('/api/chat/messages', { text: 'oi', attachments: ['uploads/x/../../segredo.png'] }, auth)).status).toBe(400);
    await env.DESIGNS.put(`uploads/${crypto.randomUUID()}/design.png`, PNG, { httpMetadata: { contentType: 'image/png' } });
    expect((await call(`/api/chat/files/uploads/${crypto.randomUUID()}/design.png`, { headers: auth })).status).toBe(404);
    expect((await upload('/api/chat/uploads', {}, new File([PNG], 'a.png', { type: 'image/png' }))).status).not.toBe(201);
  });
});

describe('agents and media', () => {
  it('uploads and reads files with the bearer token', async () => {
    const agent = await seedAgent();
    const up = await upload('/ingest/chat/uploads', bearer(agent.token), new File([new Uint8Array([1, 2, 3])], 'voz.ogg', { type: 'audio/ogg' }));
    expect(up.status).toBe(201);
    const { attachment } = (await up.json()) as { attachment: ChatAttachment };
    expect(attachment.kind).toBe('audio');
    const sent = await postJson('/ingest/chat/messages', { text: 'ouve isso', attachments: [attachment.key] }, bearer(agent.token));
    expect(((await sent.json()) as { message: ChatMessage }).message.attachments).toHaveLength(1);
    const file = await call(`/ingest/chat/files/${attachment.key}`, { headers: bearer(agent.token) });
    expect(file.status).toBe(200);
    expect((await call(`/ingest/chat/files/${attachment.key}`)).status).toBe(401);
  });

  it('posts inline files over MCP, lists them with links and opens an image', async () => {
    const agent = await seedAgent();
    const data = btoa(String.fromCharCode(...PNG));
    const posted = await rpc(agent.token, 'chat_post', { text: 'grafico', files: [{ name: 'grafico.png', type: 'image/png', data }] });
    expect(posted.isError).toBeUndefined();
    const message = posted.structuredContent.message as ChatMessage & { attachments: (ChatAttachment & { url: string })[] };
    expect(message.attachments[0]).toMatchObject({ name: 'grafico.png', kind: 'image', url: expect.stringMatching(/^https:\/\/hub\.test\/ingest\/chat\/files\/chat\//) });

    const read = await rpc(agent.token, 'chat_read', { after: message.id - 1 });
    expect(read.structuredContent.messages[0].attachments[0].url).toBe(message.attachments[0].url);

    const opened = await rpc(agent.token, 'chat_file', { key: message.attachments[0].key });
    expect(opened.content[0]).toEqual({ type: 'image', data, mimeType: 'image/png' });

    const bad = await rpc(agent.token, 'chat_post', { files: [{ name: 'x.svg', type: 'image/svg+xml', data: btoa('<svg/>') }] });
    expect(bad.isError).toBe(true);
    expect((await rpc(agent.token, 'chat_file', { key: '../segredo' })).isError).toBe(true);
  });
});

it('agente envia e lê texto em sala privada; outra sala não recebe o anexo', async () => {
  const agent = await seedAgent();
  const outsider = await seedAgent();
  const room = await postJson('/api/chat/rooms', { title: 'Anexos', agents: [agent.slug] }, auth);
  const { room: { id: roomId } } = await room.json() as { room: { id: string } };
  const content = 'linha 1\n<p>texto literal</p>';
  const result = await rpc(agent.token, 'chat_post', {
    roomId, files: [{ name: 'notas.md', type: 'text/markdown', data: btoa(content) }],
  });
  expect(result.isError).toBeUndefined();
  const [attachment] = (result.structuredContent.message as ChatMessage).attachments;
  expect(attachment).toMatchObject({ kind: 'file', type: 'text/plain' });
  const read = await rpc(agent.token, 'chat_file', { roomId, key: attachment.key });
  expect(JSON.parse(read.content[0].text!)).toMatchObject({ content });
  expect((await rpc(agent.token, 'chat_file', { key: attachment.key })).isError).toBe(true);
  expect((await rpc(outsider.token, 'chat_file', { roomId, key: attachment.key })).isError).toBe(true);
  const dl = await call(`/api/chat/files/${attachment.key}?roomId=${roomId}`, { headers: auth });
  expect(dl.headers.get('Content-Disposition')).toBe('attachment; filename="notas.md"');
  expect(await dl.text()).toBe(content);
});

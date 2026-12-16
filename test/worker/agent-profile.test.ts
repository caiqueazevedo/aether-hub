import { env } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentProfile } from '../../src/shared/agent-profile';
import { storeMedia } from '../../src/worker/chat-media';
import { mintAccessJwt, mockAccessJwks } from './access';
import { call, postJson, seedAgent } from './helpers';

let auth: Record<string, string>;
beforeEach(async () => {
  await mockAccessJwks();
  auth = { 'Cf-Access-Jwt-Assertion': await mintAccessJwt() };
});
afterEach(() => vi.restoreAllMocks());
const path = (slug: string) => '/api/agents/' + slug + '/profile';
const bearer = (token: string) => ({ Authorization: 'Bearer ' + token });
async function profile(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  return (await response.json() as { profile: AgentProfile }).profile;
}
function upload(url: string, file: File, state?: string) {
  const body = new FormData();
  body.set('kind', state ? 'clip' : 'photo');
  body.set('file', file);
  if (state) {
    body.set('state', state);
    body.set('durationSeconds', '6');
  }
  return call(url + '/media', { method: 'POST', headers: auth, body });
}
const png = () => new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='), x => x.charCodeAt(0))], 'a.png', { type: 'image/png' });

it('preserves agent identity and scopes profile photos, mutations and ranged reads', async () => {
  const agent = await seedAgent();
  const url = path(agent.slug);
  const other = path((await seedAgent()).slug);
  expect((await call(url, { headers: bearer(agent.token) })).status).toBe(401);
  expect((await upload(url, new File(['<svg onload="alert(1)">'.repeat(5)], 'x.png', { type: 'image/png' }))).status).toBe(415);
  const first = await profile(await upload(url, png()));
  const photo = first.photos[0];
  expect(first.primaryPhotoId).toBe(photo.id);
  const second = (await profile(await upload(url, png()))).photos[1];
  const patch = { method: 'PATCH', headers: auth, body: JSON.stringify({ name: 'Maya', role: 'Dev', primaryPhotoId: second.id }) };
  expect((await call(other, patch)).status).toBe(400);
  expect(await profile(await call(url, patch))).toMatchObject({ name: 'Maya', role: 'Dev', primaryPhotoId: second.id, slug: agent.slug });
  expect((await call(photo.url)).status).toBe(401);
  expect((await call(other + '/media/' + photo.id, { headers: auth })).status).toBe(404);
  const part = await call(photo.url, { headers: { ...auth, Range: 'bytes=0-3' } });
  expect(part.status).toBe(206);
  expect(part.headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(new Uint8Array(await part.arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71]));
  expect((await profile(await call(second.url, { method: 'DELETE', headers: auth }))).primaryPhotoId).toBe(photo.id);
  expect((await call(second.url, { headers: auth })).status).toBe(404);
});

it('reports via MCP and REST for self, expires without setting heartbeat and isolates waiting by viewer', async () => {
  const agent = await seedAgent({ kind: 'claude-code' });
  const headers = bearer(agent.token);
  const rest = '/ingest/agent/activity';
  const read = async (h = auth) => (await profile(await call(path(agent.slug), { headers: h }))).activity;
  expect((await postJson(rest, { state: 'working' })).status).toBe(401);
  expect((await postJson(rest, { state: 'working', slug: 'other' }, headers)).status).toBe(400);
  expect((await postJson(rest, { state: 'working', ttlSeconds: 301 }, headers)).status).toBe(400);
  expect((await postJson(rest, { state: 'working' }, headers)).status).toBe(200);
  expect(await read()).toMatchObject({ state: 'working' });
  await postJson('/ingest/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'agent_set_activity', arguments: { state: 'typing' } } }, headers);
  expect(await read()).toMatchObject({ state: 'typing' });
  await env.DB.prepare('UPDATE agents SET activity_expires_at=1 WHERE id=?').bind(agent.id).run();
  expect(await read()).toBeNull();
  expect(await env.DB.prepare('SELECT last_seen_at FROM agents WHERE id=?').bind(agent.id).first('last_seen_at')).toBeNull();
  await env.DB.prepare(`INSERT INTO chat_decisions(id,agent_id,recipient,question,options,created_at)
    VALUES(?,?,'caique@example.com','Ok?','["A","B"]',1)`).bind(crypto.randomUUID(), agent.id).run();
  expect(await read()).toMatchObject({ state: 'waiting', source: 'decision', live: false });
  await postJson(rest, { state: 'idle' }, headers);
  expect(await read()).toMatchObject({ state: 'waiting', source: 'decision', live: true });
  expect(await read({ 'Cf-Access-Jwt-Assertion': await mintAccessJwt({ email: 'other@example.com' }) })).toMatchObject({ state: 'idle', source: 'reported', live: true });
  await postJson(rest, { state: 'thinking' }, headers);
  expect(await read()).toMatchObject({ state: 'thinking', source: 'reported', live: true });
  await postJson(rest, { state: 'milestone' }, headers);
  expect(await read()).toMatchObject({ state: 'milestone', source: 'reported', live: true });
});

it('lets an agent put a chat attachment on its own profile via MCP', async () => {
  const agent = await seedAgent({ kind: 'claude-code' });
  const other = await seedAgent();
  const tool = async (args: Record<string, unknown>) => {
    const response = await postJson('/ingest/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'agent_profile_media', arguments: args } }, bearer(agent.token));
    return (await response.json() as { result: { isError?: boolean; content: { text: string }[] } }).result;
  };
  const bytes = new Uint8Array(await png().arrayBuffer());
  const stored = await storeMedia(env.DESIGNS, 'maya.png', 'image/png', bytes, bytes.length);
  if (!stored.ok) throw new Error(stored.error);
  const attachment = stored.attachment.key;
  const privateRoom = await storeMedia(env.DESIGNS, 'p.png', 'image/png', bytes, bytes.length, crypto.randomUUID());
  if (!privateRoom.ok) throw new Error(privateRoom.error);

  expect((await tool({ key: attachment, kind: 'clip' })).isError).toBe(true);
  expect((await tool({ key: privateRoom.attachment.key, kind: 'photo' })).isError).toBe(true);
  expect((await tool({ key: 'agent-profiles/x', kind: 'photo' })).isError).toBe(true);
  expect((await tool({ key: attachment, kind: 'clip', state: 'idle' })).isError).toBe(true);

  const first = await tool({ key: attachment, kind: 'photo' });
  expect(first.isError).toBeFalsy();
  const second = JSON.parse((await tool({ key: attachment, kind: 'photo', primary: true })).content[0].text) as { id: string };
  const mine = await profile(await call(path(agent.slug), { headers: auth }));
  expect(mine.photos).toHaveLength(2);
  expect(mine.primaryPhotoId).toBe(second.id);
  expect((await profile(await call(path(other.slug), { headers: auth }))).photos).toHaveLength(0);
});

it('checks video duration on the server and replaces only the selected action', async () => {
  const url = path((await seedAgent()).slug);
  function clip(seconds: number) {
    const box = (type: string, content: string) => String.fromCharCode(0, 0, 0, content.length + 8) + type + content;
    const mvhd = box('mvhd', '\0'.repeat(15) + '\x01\0\0\0' + String.fromCharCode(seconds));
    const trak = box('trak', box('mdia', box('hdlr', '\0'.repeat(8) + 'vide')));
    return new File([box('ftyp', 'isom') + box('moov', mvhd + trak) + box('mdat', 'data')], 'v.mp4', { type: 'video/mp4' });
  }
  expect((await upload(url, clip(15), 'idle')).status).toBe(415);
  const first = (await profile(await upload(url, clip(5), 'idle'))).clips.idle!;
  await profile(await upload(url, clip(7), 'working'));
  const next = await profile(await upload(url, clip(10), 'idle'));
  expect(next.clips.idle?.durationSeconds).toBe(10);
  expect(next.clips.working?.durationSeconds).toBe(7);
  expect((await profile(await upload(url, clip(8), 'milestone'))).clips.milestone?.durationSeconds).toBe(8);
  expect((await call(first.url, { headers: auth })).status).toBe(404);
});

import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary, AgentTalk, ChatMessage, Presence } from '../../src/shared/types';
import { sha256Hex } from '../../src/worker/auth';
import { agentSlug } from '../../src/worker/claude-code';
import { mintAccessJwt, mockAccessJwks } from './access';
import { call, postJson, seedAgent } from './helpers';

let auth: Record<string, string>;

beforeEach(async () => {
  await mockAccessJwks();
  auth = { 'Cf-Access-Jwt-Assertion': await mintAccessJwt() };
});
afterEach(() => {
  vi.restoreAllMocks();
});

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const remove = (slug: string, headers: Record<string, string> = auth) => call(`/api/agents/${slug}`, { method: 'DELETE', headers });
const row = (slug: string) => env.DB.prepare('SELECT * FROM agents WHERE slug = ?').bind(slug).first<Record<string, unknown>>();

describe('DELETE /api/agents/:slug', () => {
  it('needs Access and answers 404 for an unknown or already removed agent', async () => {
    const { slug } = await seedAgent();
    expect((await remove(slug, {})).status).toBe(401);
    expect((await remove('ninguem-aqui')).status).toBe(404);
    expect((await remove(slug)).status).toBe(200);
    expect((await remove(slug)).status).toBe(404);
  });

  it('revokes the token and hides the agent, but keeps its row and history', async () => {
    const { id, slug, token } = await seedAgent();
    await postJson('/ingest/events', { run: { externalId: 'r1', status: 'done' }, events: [{ type: 'stage', message: 'Feito' }] }, bearer(token));
    await postJson('/ingest/chat/messages', { text: 'mensagem antiga' }, bearer(token));

    const res = await remove(slug);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { removed: { slug: string } }).removed.slug).toBe(slug);

    // The token no longer opens any agent route.
    expect((await postJson('/ingest/events', { run: { externalId: 'r2' }, events: [] }, bearer(token))).status).toBe(401);
    expect((await postJson('/ingest/chat/messages', { text: 'oi' }, bearer(token))).status).toBe(401);

    // Gone from every list and lookup.
    const { agents } = (await (await call('/api/agents', { headers: auth })).json()) as { agents: AgentSummary[] };
    expect(agents.some((a) => a.slug === slug)).toBe(false);
    expect((await call(`/api/agents/${slug}`, { headers: auth })).status).toBe(404);
    expect((await call(`/api/agents/${slug}/token`, { method: 'POST', headers: auth })).status).toBe(404);
    const presence = (await (await call('/api/presence', { headers: auth })).json()) as Presence;
    expect(presence.agents.some((a) => a.slug === slug)).toBe(false);

    // Archived, not erased: runs, events and chat messages still point at it.
    const stored = await row(slug);
    expect(stored).toMatchObject({ id, desired_state: 'off' });
    expect(stored!.archived_at).toEqual(expect.any(Number));
    expect(stored!.token_hash).not.toBe(await sha256Hex(token));
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM runs WHERE agent_id = ?').bind(id).first()).toEqual({ n: 1 });
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM events WHERE agent_id = ?').bind(id).first()).toEqual({ n: 1 });
    const { messages } = (await (await call('/api/chat/messages', { headers: auth })).json()) as { messages: ChatMessage[] };
    expect(messages.some((m) => m.author === slug && m.text === 'mensagem antiga')).toBe(true);
  });

  it('cancels running runs, frees its subordinates and leaves chat rooms', async () => {
    const boss = await seedAgent();
    const worker = await seedAgent();
    await postJson('/ingest/events', { run: { externalId: 'live' }, events: [] }, bearer(boss.token));
    await env.DB.prepare('UPDATE agents SET parent_slug = ? WHERE id = ?').bind(boss.slug, worker.id).run();
    const room = await postJson('/api/chat/rooms', { title: 'Sala', agents: [boss.slug, worker.slug] }, auth);
    expect(room.status).toBe(201);

    expect((await remove(boss.slug)).status).toBe(200);

    expect(await env.DB.prepare('SELECT status, ended_at IS NOT NULL AS ended FROM runs WHERE agent_id = ?').bind(boss.id).first()).toEqual({ status: 'cancelled', ended: 1 });
    expect((await row(worker.slug))!.parent_slug).toBeNull();
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM chat_room_agents WHERE agent_id = ?').bind(boss.id).first()).toEqual({ n: 0 });
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM chat_room_agents WHERE agent_id = ?').bind(worker.id).first()).toEqual({ n: 1 });
  });

  it('can no longer be mentioned, picked for a room or chosen as a superior', async () => {
    const gone = await seedAgent();
    const other = await seedAgent();
    await remove(gone.slug);

    const posted = await postJson('/api/chat/messages', { text: `oi @${gone.slug} e @${other.slug}` }, auth);
    expect(((await posted.json()) as { message: ChatMessage }).message.mentions).toEqual([other.slug]);
    expect((await postJson('/api/chat/rooms', { title: 'Sala', agents: [gone.slug] }, auth)).status).toBe(400);
    const patch = await call(`/api/agents/${other.slug}`, { method: 'PATCH', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ parent: gone.slug }) });
    expect(patch.status).toBe(400);
  });

  it('drops its links from the graph', async () => {
    const a = await seedAgent();
    const b = await seedAgent();
    await env.DB.prepare('INSERT INTO agent_talk (from_slug, to_slug, last_at, count) VALUES (?, ?, ?, 1)').bind(a.slug, b.slug, Date.now()).run();
    const before = (await (await call('/api/links', { headers: auth })).json()) as { talk: AgentTalk[] };
    expect(before.talk.some((t) => t.from === a.slug)).toBe(true);

    await remove(b.slug);
    const after = (await (await call('/api/links', { headers: auth })).json()) as { talk: AgentTalk[] };
    expect(after.talk.some((t) => t.from === a.slug || t.to === b.slug)).toBe(false);
  });

  it('keeps the slug taken', async () => {
    const { slug } = await seedAgent();
    await remove(slug);
    expect((await postJson('/api/agents', { slug, name: 'De novo', kind: 'runtime' }, auth)).status).toBe(409);
  });

  it('ignores Claude Code hooks for a removed subagent instead of bringing it back', async () => {
    const project = `proj-${crypto.randomUUID().slice(0, 6)}`;
    const token = `ah_${crypto.randomUUID()}`;
    await env.DB.prepare('INSERT INTO collectors (id, slug, project, token_hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), `cc-${crypto.randomUUID().slice(0, 8)}`, project, await sha256Hex(token), Date.now())
      .run();
    const send = (payload: object) => postJson('/hooks/claude-code', payload, bearer(token));
    const sub = { session_id: 's1', cwd: '/repo', transcript_path: 'x.jsonl', agent_id: 'a1', agent_type: 'revisor' };
    await send({ ...sub, hook_event_name: 'SubagentStart' });
    const slug = agentSlug('revisor', project);
    const id = (await row(slug))!.id;
    expect((await remove(slug)).status).toBe(200);

    expect((await send({ ...sub, agent_id: 'a2', hook_event_name: 'SubagentStart' })).status).toBe(204);
    expect((await row(slug))!.archived_at).toEqual(expect.any(Number));
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM runs WHERE agent_id = ?').bind(id).first()).toEqual({ n: 1 });

    // Removing the project's main session silences the whole collector.
    expect((await remove(agentSlug('claude-code', project))).status).toBe(200);
    expect((await send({ ...sub, agent_type: 'outro', hook_event_name: 'SubagentStart' })).status).toBe(204);
    expect(await row(agentSlug('outro', project))).toBeNull();
  });
});

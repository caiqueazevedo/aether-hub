import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary, Segment } from '../../src/shared/types';
import { sha256Hex } from '../../src/worker/auth';
import { mintAccessJwt, mockAccessJwks } from './access';
import { call, postJson, seedAgent } from './helpers';

let auth: Record<string, string>;

beforeEach(async () => {
  await mockAccessJwks();
  auth = { 'Cf-Access-Jwt-Assertion': await mintAccessJwt(), 'Content-Type': 'application/json' };
});
afterEach(() => {
  vi.restoreAllMocks();
});

const send = (method: string, path: string, body?: unknown) =>
  call(path, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });

async function createSegment(body: Record<string, unknown>) {
  const res = await send('POST', '/api/segments', body);
  return { res, segment: res.ok ? ((await res.json()) as { segment: Segment }).segment : null };
}

const uniq = () => crypto.randomUUID().slice(0, 6);

describe('/api/segments', () => {
  it('creates a segment with a slug from the name, and lists it', async () => {
    const name = `Pogo ${uniq()}`;
    const { res, segment } = await createSegment({ name, description: 'Pokémon GO', icon: 'gamepad-2' });
    expect(res.status).toBe(201);
    expect(segment).toMatchObject({ name, slug: name.toLowerCase().replace(' ', '-'), icon: 'gamepad-2', description: 'Pokémon GO' });

    const { segments } = (await (await send('GET', '/api/segments')).json()) as { segments: Segment[] };
    expect(segments.map((s) => s.slug)).toContain(segment!.slug);
  });

  it('answers 409 for a duplicate slug and refuses the reserved one and unknown icons', async () => {
    const slug = `dup-${uniq()}`;
    expect((await createSegment({ name: 'A', slug })).res.status).toBe(201);
    expect((await createSegment({ name: 'B', slug })).res.status).toBe(409);
    expect((await createSegment({ name: 'C', slug: 'sem-segmento' })).res.status).toBe(400);
    expect((await createSegment({ name: 'D', icon: 'skull' })).res.status).toBe(400);
    expect((await createSegment({ name: '!!!' })).res.status).toBe(400);
  });

  it('edits name, description and icon but keeps the slug, which is the URL', async () => {
    const { segment } = await createSegment({ name: `Trabalho ${uniq()}` });
    const res = await send('PATCH', `/api/segments/${segment!.slug}`, { name: 'Aetherius', icon: 'bot' });
    expect(((await res.json()) as { segment: Segment }).segment).toMatchObject({ slug: segment!.slug, name: 'Aetherius', icon: 'bot' });
    expect((await send('PATCH', `/api/segments/${segment!.slug}`, {})).status).toBe(400);
    expect((await send('PATCH', '/api/segments/nao-existe', { name: 'x' })).status).toBe(404);
  });

  it('deleting a segment releases its agents and collectors instead of deleting them', async () => {
    const { segment } = await createSegment({ name: `Temp ${uniq()}` });
    const a = await seedAgent();
    await send('PATCH', `/api/agents/${a.slug}`, { segment: segment!.slug });
    const collectorSlug = `cc-${uniq()}`;
    await postJson('/api/collectors', { slug: collectorSlug, project: 'p', segment: segment!.slug }, auth);

    const res = await send('DELETE', `/api/segments/${segment!.slug}`);
    expect(await res.json()).toEqual({ released: 1 });
    expect(await env.DB.prepare('SELECT segment_id FROM agents WHERE slug = ?').bind(a.slug).first()).toEqual({ segment_id: null });
    expect(await env.DB.prepare('SELECT segment_id FROM collectors WHERE slug = ?').bind(collectorSlug).first()).toEqual({ segment_id: null });
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM agents WHERE slug = ?').bind(a.slug).first()).toEqual({ n: 1 });
  });

  it('refuses requests without an Access assertion', async () => {
    expect((await call('/api/segments')).status).toBe(401);
  });
});

describe('agents and segments', () => {
  it('moves an agent into a segment and back out, and the summary carries it', async () => {
    const { segment } = await createSegment({ name: `Pogo ${uniq()}` });
    const a = await seedAgent();

    const moved = (await (await send('PATCH', `/api/agents/${a.slug}`, { segment: segment!.slug })).json()) as { agent: AgentSummary };
    expect(moved.agent.segmentId).toBe(segment!.id);

    // The list and the single card agree.
    const { agents } = (await (await send('GET', '/api/agents')).json()) as { agents: AgentSummary[] };
    expect(agents.find((x) => x.slug === a.slug)?.segmentId).toBe(segment!.id);

    const released = (await (await send('PATCH', `/api/agents/${a.slug}`, { segment: null })).json()) as { agent: AgentSummary };
    expect(released.agent.segmentId).toBeNull();
  });

  it('refuses an unknown segment instead of silently releasing the agent', async () => {
    const a = await seedAgent();
    const res = await send('PATCH', `/api/agents/${a.slug}`, { segment: 'nao-existe' });
    expect(res.status).toBe(400);
    expect((await send('PATCH', '/api/agents/nao-existe', { segment: null })).status).toBe(404);
  });

  it('registers an agent directly into a segment', async () => {
    const { segment } = await createSegment({ name: `Aetherius ${uniq()}` });
    const res = await postJson('/api/agents', { slug: `team-${uniq()}`, name: 'Equipe', kind: 'runtime', segment: segment!.slug }, auth);
    expect(((await res.json()) as { agent: AgentSummary }).agent.segmentId).toBe(segment!.id);
    expect((await postJson('/api/agents', { slug: `x-${uniq()}`, name: 'X', kind: 'runtime', segment: 'nao-existe' }, auth)).status).toBe(400);
  });

  it('renames an agent keeping its slug, history and segment, and refuses an empty patch', async () => {
    const { segment } = await createSegment({ name: `Aetherius ${uniq()}` });
    const a = await seedAgent();
    await send('PATCH', `/api/agents/${a.slug}`, { segment: segment!.slug });

    const renamed = (await (await send('PATCH', `/api/agents/${a.slug}`, { name: 'Tech-lead', description: 'Planeja e decide' })).json()) as {
      agent: AgentSummary;
    };
    expect(renamed.agent).toMatchObject({ slug: a.slug, name: 'Tech-lead', description: 'Planeja e decide', segmentId: segment!.id });
    expect((await send('PATCH', `/api/agents/${a.slug}`, {})).status).toBe(400);
    expect((await send('PATCH', `/api/agents/${a.slug}`, { name: '' })).status).toBe(400);
  });

  it('registers a runtime agent as watch-only when it is driven by another', async () => {
    const res = await postJson('/api/agents', { slug: `tasks-${uniq()}`, name: 'Tasks', kind: 'runtime', controllable: false }, auth);
    const { agent } = (await res.json()) as { agent: AgentSummary };
    expect(agent.controllable).toBe(false);
    expect((await send('POST', `/api/agents/${agent.slug}/state`, { state: 'paused' })).status).toBe(409);
    const plain = (await (await postJson('/api/agents', { slug: `rt-${uniq()}`, name: 'Rt', kind: 'runtime' }, auth)).json()) as { agent: AgentSummary };
    expect(plain.agent.controllable).toBe(true);
  });

  it('gives new subagents the segment of the collector that created them', async () => {
    const { segment } = await createSegment({ name: `Pogo ${uniq()}` });
    const project = `proj-${uniq()}`;
    const token = `ah_${crypto.randomUUID()}`;
    await env.DB.prepare('INSERT INTO collectors (id, slug, project, token_hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), `cc-${project}`, project, await sha256Hex(token), Date.now())
      .run();
    // An existing collector is pointed at the segment afterwards, as with cc-questlog.
    expect((await send('PATCH', `/api/collectors/cc-${project}`, { segment: segment!.slug })).status).toBe(200);

    await postJson(
      '/hooks/claude-code',
      { hook_event_name: 'SubagentStart', session_id: 's', agent_id: 'a1', agent_type: 'pogo-asset-auditor' },
      { Authorization: `Bearer ${token}` },
    );
    const agent = await env.DB.prepare('SELECT segment_id FROM agents WHERE slug = ?').bind(`pogo-asset-auditor-${project}`).first();
    expect(agent).toEqual({ segment_id: segment!.id });
  });

  it('pushes the new segment list to open dashboards', async () => {
    const res = await call('/api/ws', { headers: { ...auth, Upgrade: 'websocket' } });
    const ws = res.webSocket!;
    ws.accept();
    // The room is shared: pushes still in flight from other tests can arrive first.
    const got = new Promise<unknown>((resolve) =>
      ws.addEventListener('message', (e) => {
        const msg = JSON.parse(e.data as string) as { kind: string };
        if (msg.kind === 'segments') resolve(msg);
      }),
    );
    const { segment } = await createSegment({ name: `Ao vivo ${uniq()}` });
    expect(await got).toMatchObject({ kind: 'segments', segments: expect.arrayContaining([expect.objectContaining({ slug: segment!.slug })]) });
    ws.close();
  });
});

import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary, Run } from '../../src/shared/types';
import { verifyAccessJwt } from '../../src/worker/auth';
import { ACCESS, mintAccessJwt, mockAccessJwks } from './access';
import { call, postJson, seedAgent } from './helpers';

let auth: Record<string, string>;

beforeEach(async () => {
  await mockAccessJwks();
  auth = { 'Cf-Access-Jwt-Assertion': await mintAccessJwt() };
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('verifyAccessJwt', () => {
  it('accepts a valid token and returns the email', async () => {
    expect(await verifyAccessJwt(await mintAccessJwt(), ACCESS.DOMAIN, ACCESS.AUD)).toBe('caique@example.com');
  });

  it('rejects the wrong audience, an expired token, an unknown key and a tampered body', async () => {
    expect(await verifyAccessJwt(await mintAccessJwt({ aud: ['other'] }), ACCESS.DOMAIN, ACCESS.AUD)).toBeNull();
    expect(await verifyAccessJwt(await mintAccessJwt({ exp: 1 }), ACCESS.DOMAIN, ACCESS.AUD)).toBeNull();
    expect(await verifyAccessJwt(await mintAccessJwt({ nbf: Math.floor(Date.now() / 1000) + 3600 }), ACCESS.DOMAIN, ACCESS.AUD)).toBeNull();
    expect(await verifyAccessJwt(await mintAccessJwt({}, 'other-kid'), ACCESS.DOMAIN, ACCESS.AUD)).toBeNull();

    const [h, , s] = (await mintAccessJwt()).split('.');
    const forged = btoa(JSON.stringify({ aud: ['test-aud'], iss: `https://${ACCESS.DOMAIN}`, email: 'x@y', exp: 9e9 })).replace(/=+$/, '');
    expect(await verifyAccessJwt(`${h}.${forged}.${s}`, ACCESS.DOMAIN, ACCESS.AUD)).toBeNull();
  });
});

describe('/api', () => {
  it('refuses requests without an Access assertion', async () => {
    expect((await call('/api/agents')).status).toBe(401);
  });

  it('registers an agent and returns a working token once', async () => {
    const res = await postJson('/api/agents', { slug: 'willow', name: 'Professor Willow', kind: 'runtime', project: 'questlog' }, auth);
    expect(res.status).toBe(201);
    const { token, agent } = (await res.json()) as { token: string; agent: AgentSummary };
    expect(agent).toMatchObject({ slug: 'willow', controllable: true, status: 'online' });

    const ingest = await postJson('/ingest/events', { run: { externalId: 'r' }, events: [] }, { Authorization: `Bearer ${token}` });
    expect(ingest.status).toBe(202);
    expect((await postJson('/api/agents', { slug: 'willow', name: 'x', kind: 'runtime' }, auth)).status).toBe(409);
  });

  it('lists agents with derived status and today counters', async () => {
    const { slug, token } = await seedAgent();
    await postJson(
      '/ingest/events',
      { run: { externalId: 'r1', addUsage: { costUsd: 0.1 } }, events: [{ type: 'stage', message: 'Trabalhando' }] },
      { Authorization: `Bearer ${token}` },
    );

    const { agents } = (await (await call('/api/agents', { headers: auth })).json()) as { agents: AgentSummary[] };
    const mine = agents.find((a) => a.slug === slug)!;
    expect(mine.status).toBe('working');
    expect(mine.lastEvent?.message).toBe('Trabalhando');
    expect(mine.today).toMatchObject({ runs: 1, failures: 0 });
    expect(mine.today.costUsd).toBeCloseTo(0.1);
  });

  it('switching off flags the running run; switching back on withdraws it', async () => {
    const { slug, token } = await seedAgent();
    const bearer = { Authorization: `Bearer ${token}` };
    await postJson('/ingest/events', { run: { externalId: 'long-job' }, events: [] }, bearer);

    const off = await postJson(`/api/agents/${slug}/state`, { state: 'off' }, auth);
    expect(((await off.json()) as { agent: AgentSummary }).agent.status).toBe('offline');
    expect(await (await call('/ingest/control', { headers: bearer })).json()).toEqual({ desiredState: 'off', cancelExternalIds: ['long-job'] });

    await postJson(`/api/agents/${slug}/state`, { state: 'online' }, auth);
    expect(await (await call('/ingest/control', { headers: bearer })).json()).toEqual({ desiredState: 'online', cancelExternalIds: [] });
  });

  it('refuses to control a watch-only Claude Code agent', async () => {
    const { slug } = await seedAgent({ kind: 'claude-code' });
    expect((await postJson(`/api/agents/${slug}/state`, { state: 'paused' }, auth)).status).toBe(409);
  });

  it('returns runs for a São Paulo day, the active days of a month, and searches events', async () => {
    const { id, slug } = await seedAgent();
    const at = Date.parse('2026-09-10T15:00:00Z');
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO runs (id, agent_id, external_id, status, started_at, last_event_at) VALUES ('run-a', ?, 'a', 'done', ?, ?)`,
      ).bind(id, at, at),
      env.DB.prepare(
        `INSERT INTO runs (id, agent_id, external_id, status, started_at, last_event_at) VALUES ('run-b', ?, 'b', 'failed', ?, ?)`,
      ).bind(id, at + 60_000, at),
      env.DB.prepare(`INSERT INTO events (run_id, agent_id, ts, type, message) VALUES ('run-a', ?, ?, 'stage', 'Extraindo Community Day')`).bind(
        id,
        at,
      ),
      env.DB.prepare(`INSERT INTO events (run_id, agent_id, ts, type, message) VALUES ('run-a', ?, ?, 'log', '100% concluido')`).bind(id, at + 1),
    ]);

    const runs = (await (await call(`/api/agents/${slug}/runs?date=2026-09-10`, { headers: auth })).json()) as { runs: Run[] };
    expect(runs.runs.map((r) => r.id)).toEqual(['run-b', 'run-a']);

    const days = (await (await call(`/api/agents/${slug}/days?month=2026-09`, { headers: auth })).json()) as { days: Record<string, unknown> };
    expect(days.days).toEqual({ '2026-09-10': { runs: 2, failures: 1 } });

    const hit = (await (await call(`/api/agents/${slug}/search?date=2026-09-10&q=community`, { headers: auth })).json()) as {
      events: { message: string }[];
    };
    expect(hit.events.map((e) => e.message)).toEqual(['Extraindo Community Day']);

    // `%` is matched literally, not as a wildcard.
    const pct = (await (await call(`/api/agents/${slug}/search?date=2026-09-10&q=${encodeURIComponent('0%')}`, { headers: auth })).json()) as {
      events: unknown[];
    };
    expect(pct.events).toHaveLength(1);

    const events = (await (await call('/api/runs/run-a/events?after=0', { headers: auth })).json()) as { events: unknown[] };
    expect(events.events).toHaveLength(2);

    expect((await call(`/api/agents/${slug}/runs?date=ontem`, { headers: auth })).status).toBe(400);
  });

  it('answers 409, not 500, when two registrations race for the same slug', async () => {
    const body = { slug: 'corrida', name: 'Corrida', kind: 'runtime' };
    const statuses = (await Promise.all([postJson('/api/agents', body, auth), postJson('/api/agents', body, auth)])).map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409]);
  });

  it('lists the fleet with the same cards summarize() builds one by one', async () => {
    const a = await seedAgent();
    const b = await seedAgent({ kind: 'claude-code' });
    const bearerA = { Authorization: `Bearer ${a.token}` };
    await postJson('/ingest/events', { run: { externalId: 'old', status: 'failed', addUsage: { costUsd: 0.2 } }, events: [{ type: 'error', message: 'x' }] }, bearerA);
    await postJson('/ingest/events', { run: { externalId: 'new', addUsage: { costUsd: 0.3 } }, events: [{ type: 'stage', message: 'agora' }] }, bearerA);

    const { agents } = (await (await call('/api/agents', { headers: auth })).json()) as { agents: AgentSummary[] };
    for (const slug of [a.slug, b.slug]) {
      const fromList = agents.find((x) => x.slug === slug)!;
      const single = ((await (await call(`/api/agents/${slug}`, { headers: auth })).json()) as { agent: AgentSummary }).agent;
      expect({ ...fromList, asOf: 0 }).toEqual({ ...single, asOf: 0 });
    }
    const cardA = agents.find((x) => x.slug === a.slug)!;
    expect(cardA).toMatchObject({ status: 'working', activeRun: { externalId: 'new' }, lastEvent: { message: 'agora' }, today: { runs: 2, failures: 1 } });
    expect(cardA.today.costUsd).toBeCloseTo(0.5);
    expect(agents.find((x) => x.slug === b.slug)).toMatchObject({ status: 'offline', activeRun: null, lastEvent: null, today: { runs: 0 } });
  });

  it('pages run events with after/limit and reports hasMore', async () => {
    const { token } = await seedAgent();
    const events = Array.from({ length: 30 }, (_, i) => ({ type: 'log', message: `p${i}` }));
    const { runId } = (await (await postJson('/ingest/events', { run: { externalId: 'paged' }, events }, { Authorization: `Bearer ${token}` })).json()) as {
      runId: string;
    };
    type Page = { events: { id: number; message: string }[]; hasMore: boolean };
    const first = (await (await call(`/api/runs/${runId}/events?limit=20`, { headers: auth })).json()) as Page;
    expect(first.events).toHaveLength(20);
    expect(first.hasMore).toBe(true);
    const second = (await (await call(`/api/runs/${runId}/events?after=${first.events[19].id}&limit=20`, { headers: auth })).json()) as Page;
    expect(second.events.map((e) => e.message)).toEqual(Array.from({ length: 10 }, (_, i) => `p${i + 20}`));
    expect(second.hasMore).toBe(false);
  });

  it('pushes ingested events to open dashboards over the WebSocket', async () => {
    const { slug, token } = await seedAgent();
    const res = await call('/api/ws', { headers: { ...auth, Upgrade: 'websocket' } });
    const ws = res.webSocket!;
    ws.accept();
    const got: unknown[] = [];
    const arrived = new Promise<void>((resolve) =>
      ws.addEventListener('message', (e) => {
        got.push(JSON.parse(e.data as string));
        if (got.length === 2) resolve();
      }),
    );

    await postJson(
      '/ingest/events',
      { run: { externalId: 'live' }, events: [{ type: 'stage', message: 'ao vivo' }] },
      { Authorization: `Bearer ${token}` },
    );
    await arrived;
    expect(got[0]).toMatchObject({ kind: 'events', agentSlug: slug, events: [{ message: 'ao vivo' }] });
    expect(got[1]).toMatchObject({ kind: 'agent', agent: { slug, status: 'working' } });
    ws.close();
  });
});

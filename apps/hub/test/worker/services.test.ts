import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FleetMessage, FleetService } from '../../src/shared/types';
import { mintAccessJwt, mockAccessJwks } from './access';
import { call, seedAgent } from './helpers';

let auth: Record<string, string>;

beforeEach(async () => {
  await mockAccessJwks();
  auth = { 'Cf-Access-Jwt-Assertion': await mintAccessJwt(), 'Content-Type': 'application/json' };
});
afterEach(() => {
  vi.restoreAllMocks();
});

const svc = (over: Record<string, unknown> = {}) => ({
  name: 'team',
  label: 'Equipe Aetherius',
  status: 'running',
  pid: 4242,
  startedAt: 1_000,
  restarts: 0,
  lastError: null,
  stoppable: true,
  desired: 'on',
  desiredAt: 0,
  logTail: ['fila vazia'],
  ...over,
});
const hubSvc = (over: Record<string, unknown> = {}) => svc({ name: 'hub', label: 'Agent Hub', stoppable: false, pid: 1, ...over });

type Control = { services: { name: string; desired: 'on' | 'off'; desiredAt: number; restartRequestedAt: number | null }[] };

function reporter(token: string) {
  return async (services: unknown[]) => {
    const res = await call('/ingest/services', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ services }),
    });
    return { status: res.status, body: (await res.json()) as Control };
  };
}

const owner = (method: string, path: string) => call(path, { method, headers: auth });
const listed = async () => ((await (await owner('GET', '/api/services')).json()) as { services: FleetService[] }).services;

describe('services', () => {
  it('stores what the supervisor reports and counts it as its heartbeat', async () => {
    const agent = await seedAgent();
    const { status, body } = await reporter(agent.token)([hubSvc(), svc()]);
    expect(status).toBe(200);
    expect(body.services).toEqual([
      { name: 'hub', desired: 'on', desiredAt: 0, restartRequestedAt: null },
      { name: 'team', desired: 'on', desiredAt: 0, restartRequestedAt: null },
    ]);
    const mine = (await listed()).filter((s) => s.agentId === agent.id);
    expect(mine.map((s) => [s.name, s.status, s.stoppable, s.logTail])).toEqual([
      ['hub', 'running', false, ['fila vazia']],
      ['team', 'running', true, ['fila vazia']],
    ]);
    expect(mine[0].agentSlug).toBe(agent.slug);

    const summary = (await (await owner('GET', `/api/agents/${agent.slug}`)).json()) as { agent: { lastSeenAt: number } };
    expect(summary.agent.lastSeenAt).toBeGreaterThan(Date.now() - 10_000);
  });

  it('hands the owner\'s clicks back in the answer to the next report', async () => {
    const agent = await seedAgent();
    const report = reporter(agent.token);
    await report([hubSvc(), svc()]);

    expect((await owner('POST', `/api/services/${agent.slug}/team/stop`)).status).toBe(200);
    let control = (await report([hubSvc(), svc()])).body.services.find((s) => s.name === 'team')!;
    expect(control.desired).toBe('off');
    const offAt = control.desiredAt;

    expect((await owner('POST', `/api/services/${agent.slug}/team/restart`)).status).toBe(200);
    control = (await report([hubSvc(), svc({ desired: 'off', desiredAt: offAt })])).body.services.find((s) => s.name === 'team')!;
    expect(control).toMatchObject({ desired: 'on' });
    expect(control.restartRequestedAt).toBeGreaterThanOrEqual(offAt);
  });

  it('keeps the newer wish: a start on the PC after the hub switched it off wins', async () => {
    const agent = await seedAgent();
    const report = reporter(agent.token);
    await report([svc()]);
    await owner('POST', `/api/services/${agent.slug}/team/stop`);
    const later = Date.now() + 60_000;
    const control = (await report([svc({ desired: 'on', desiredAt: later })])).body.services[0];
    expect(control).toMatchObject({ desired: 'on', desiredAt: later });
  });

  it('never stops a service that is restart-only, such as the hub itself', async () => {
    const agent = await seedAgent();
    await reporter(agent.token)([hubSvc()]);
    expect((await owner('POST', `/api/services/${agent.slug}/hub/stop`)).status).toBe(409);
    expect((await owner('POST', `/api/services/${agent.slug}/hub/restart`)).status).toBe(200);
    expect((await owner('POST', `/api/services/${agent.slug}/nope/start`)).status).toBe(404);
    expect((await owner('POST', `/api/services/${agent.slug}/hub/explode`)).status).toBe(404);
  });

  it('drops a service the supervisor no longer runs, and never touches another agent\'s', async () => {
    const plantao = await seedAgent();
    const other = await seedAgent();
    await reporter(plantao.token)([hubSvc(), svc()]);
    await reporter(other.token)([svc()]);
    await reporter(plantao.token)([hubSvc()]);
    const all = await listed();
    expect(all.filter((s) => s.agentId === plantao.id).map((s) => s.name)).toEqual(['hub']);
    expect(all.filter((s) => s.agentId === other.id).map((s) => s.name)).toEqual(['team']);
  });

  it('refuses a bad report and a missing token, and needs Access to click', async () => {
    const agent = await seedAgent();
    expect((await reporter(agent.token)([svc({ status: 'exploded' })])).status).toBe(400);
    expect((await reporter('ah_nope')([svc()])).status).toBe(401);
    expect((await call(`/api/services/${agent.slug}/team/stop`, { method: 'POST' })).status).toBe(401);
  });

  it('pushes the services to open dashboards', async () => {
    const agent = await seedAgent();
    const res = await call('/api/ws', { headers: { ...auth, Upgrade: 'websocket' } });
    const ws = res.webSocket!;
    ws.accept();
    const got: FleetMessage[] = [];
    ws.addEventListener('message', (e) => {
      got.push(JSON.parse(e.data as string));
    });
    await reporter(agent.token)([svc()]);
    await vi.waitFor(() => expect(got.some((m) => m.kind === 'services')).toBe(true));
    expect(got.find((m) => m.kind === 'services')).toMatchObject({ agentId: agent.id, services: [{ name: 'team', status: 'running' }] });
    ws.close();
  });
});

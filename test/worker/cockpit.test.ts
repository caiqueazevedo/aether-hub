import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NightSummary, OpsView, Portfolio } from '../../src/shared/types';
import { detectAlerts, diffTree, GPU_IDLE_MS, nextMeta, STALE_SNAPSHOT_MS, STUCK_MS, type OpsReport } from '../../src/worker/cockpit';
import { sweep } from '../../src/worker/maintenance';
import { mintAccessJwt, mockAccessJwks } from './access';
import { call, seedAgent } from './helpers';

let auth: Record<string, string>;

beforeEach(async () => {
  await mockAccessJwks();
  auth = { 'Cf-Access-Jwt-Assertion': await mintAccessJwt(), 'Content-Type': 'application/json' };
  await env.DB.batch([env.DB.prepare('DELETE FROM portfolio_apps'), env.DB.prepare('DELETE FROM ops_snapshots'), env.DB.prepare('DELETE FROM ops_events')]);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const app = (over: Record<string, unknown> = {}) => ({
  id: 'affection',
  name: 'Affection',
  parent: null,
  tier: 'foco',
  front: 'affection',
  status: 'ativo',
  path: 'G:\\affection',
  docs: 'projetos/affection',
  resume: null,
  openTasks: 66,
  doneTasks: 197,
  testsTotal: 580,
  testsTested: 0,
  nextTask: 'Revisar fotos',
  lastCommit: '2026-10-17',
  tierAt: '2026-10-17',
  ...over,
});

const node = (over: Record<string, unknown> = {}) => ({
  id: 'main',
  parent: null,
  kind: 'main',
  name: 'Sessão principal',
  activity: '',
  status: 'rodando',
  progress: null,
  started: null,
  elapsed_s: null,
  eta_s: null,
  note: '',
  queue: [],
  details: [],
  ...over,
});

const report = (nodes: Record<string, unknown>[], sections: Record<string, unknown> = {}, takenAt = Date.now()) =>
  ({ takenAt, tree: { root: 'main', nodes: nodes.map(node) }, sections }) as OpsReport;

function put(token: string, path: string, body: unknown) {
  return call(`/ingest/cockpit${path}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
const get = async <T>(path: string) => (await (await call(path, { headers: auth })).json()) as T;

describe('cockpit ingest', () => {
  it('refuses a report without an agent token', async () => {
    const res = await call('/ingest/cockpit/portfolio', { method: 'PUT', body: JSON.stringify({ apps: [] }) });
    expect(res.status).toBe(401);
  });

  it('replaces the whole portfolio on each report', async () => {
    const agent = await seedAgent();
    expect((await put(agent.token, '/portfolio', { apps: [app(), app({ id: 'zenid', name: 'ZenID', front: 'zenid' })] })).status).toBe(200);
    expect((await put(agent.token, '/portfolio', { apps: [app({ openTasks: 10 })] })).status).toBe(200);
    const { portfolio } = await get<{ portfolio: Portfolio }>('/api/cockpit/portfolio');
    expect(portfolio.apps.map((a) => [a.id, a.openTasks, a.tier])).toEqual([['affection', 10, 'foco']]);
    expect(portfolio.reportedAt).toBeGreaterThan(0);
  });

  it('rejects an unknown tier', async () => {
    const agent = await seedAgent();
    expect((await put(agent.token, '/portfolio', { apps: [app({ tier: 'urgente' })] })).status).toBe(400);
  });

  it('records the status changes between snapshots as the night timeline', async () => {
    const agent = await seedAgent();
    await put(agent.token, '/ops/madrugada', report([{}, { id: 'study:a', parent: 'main', kind: 'study', name: 'Poses', progress: 10 }]));
    await put(agent.token, '/ops/madrugada', report([{}, { id: 'study:a', parent: 'main', kind: 'study', name: 'Poses', status: 'falhou', progress: 40 }]));
    const { ops } = await get<{ ops: OpsView }>('/api/cockpit/ops/madrugada');
    expect(ops.events.map((e) => [e.kind, e.message])).toEqual([['failed', 'Poses falhou']]);
    expect(ops.alerts.map((a) => a.kind)).toEqual(['failed']);
    expect(ops.tree?.nodes).toHaveLength(2);

    const { summary } = await get<{ summary: NightSummary }>('/api/cockpit/ops/madrugada/resumo');
    expect(summary.failed).toEqual(['Poses falhou']);
    expect(summary.events).toBe(1);
  });

  it('pushes the new snapshot to the dashboards', async () => {
    const agent = await seedAgent();
    const res = await call('/api/ws', { headers: { ...auth, Upgrade: 'websocket' } });
    const ws = res.webSocket!;
    ws.accept();
    const got = new Promise<unknown>((resolve) => ws.addEventListener('message', (e) => resolve(JSON.parse(e.data as string))));
    await put(agent.token, '/ops/madrugada', report([{}]));
    expect(await got).toMatchObject({ kind: 'ops', ops: { source: 'madrugada' } });
    ws.close();
  });

  it('refuses a malformed source name', async () => {
    const agent = await seedAgent();
    expect((await put(agent.token, '/ops/Madrugada!', report([{}]))).status).toBe(400);
  });

  it('prunes timeline entries past the retention', async () => {
    await env.DB.prepare("INSERT INTO ops_events (source, at, level, kind, message) VALUES ('madrugada', 1, 'info', 'finished', 'velho')").run();
    const { prunedOpsEvents } = await sweep(env.DB);
    expect(prunedOpsEvents).toBe(1);
  });
});

describe('cockpit alerts', () => {
  const t0 = 1_800_000_000_000;

  it('flags a running node whose progress stands still', () => {
    const r = report([{ id: 's', name: 'Nitidez', progress: 40 }], {}, t0);
    let meta = nextMeta({ progress: {}, gpuIdleSince: null }, r, t0);
    meta = nextMeta(meta, r, t0 + STUCK_MS);
    expect(detectAlerts(r, meta, t0 + STUCK_MS, t0 + STUCK_MS).map((a) => a.kind)).toEqual(['stuck']);
    // Progress moved: the clock restarts.
    const moved = report([{ id: 's', name: 'Nitidez', progress: 41 }], {}, t0);
    const after = nextMeta(meta, moved, t0 + STUCK_MS + 1);
    expect(detectAlerts(moved, after, t0 + STUCK_MS + 1, t0 + STUCK_MS + 1)).toEqual([]);
  });

  it('flags the pod burning money with an idle GPU', () => {
    const sections = { gpu: { value: { ok: true, gpus: [{ util_pct: 0 }] }, error: null, at: 0 }, services: { value: [{ up: true }], error: null, at: 0 } };
    const r = report([{}], sections, t0);
    let meta = nextMeta({ progress: {}, gpuIdleSince: null }, r, t0);
    meta = nextMeta(meta, r, t0 + GPU_IDLE_MS);
    expect(detectAlerts(r, meta, t0 + GPU_IDLE_MS, t0 + GPU_IDLE_MS).map((a) => a.kind)).toEqual(['gpu-idle']);
    const busy = report([{}], { ...sections, gpu: { value: { ok: true, gpus: [{ util_pct: 90 }] }, error: null, at: 0 } }, t0);
    expect(nextMeta(meta, busy, t0 + GPU_IDLE_MS).gpuIdleSince).toBeNull();
  });

  it('warns when the panel stops reporting', () => {
    const alerts = detectAlerts(report([{}], {}, t0), { progress: {}, gpuIdleSince: null }, t0, t0 + STALE_SNAPSHOT_MS + 1);
    expect(alerts.map((a) => a.kind)).toEqual(['stale']);
  });

  it('sets a baseline on the first snapshot instead of flooding the timeline', () => {
    const tree = report([{}, { id: 'x', status: 'concluído' }]).tree;
    expect(diffTree(null, tree, t0)).toEqual([]);
    expect(diffTree(tree, report([{}, { id: 'x', status: 'concluído' }, { id: 'y', name: 'Novo' }]).tree, t0)).toEqual([
      { at: t0, level: 'info', kind: 'started', nodeId: 'y', message: 'Novo começou' },
    ]);
  });
});

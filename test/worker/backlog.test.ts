import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BacklogRequest, BoardTask, FleetMessage, RequestDetail } from '../../src/shared/types';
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

const owner = (method: string, path: string, body?: unknown) =>
  call(path, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });

/** An agent of the team's segment (`TEAM_SEGMENT` in wrangler.jsonc). */
async function seedTeamAgent() {
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO segments (id, slug, name, created_at, updated_at) VALUES ('seg-team', 'aetherius', 'Aetherius', ?, ?) ON CONFLICT DO NOTHING`,
  )
    .bind(now, now)
    .run();
  const agent = await seedAgent();
  await env.DB.prepare(`UPDATE agents SET segment_id = (SELECT id FROM segments WHERE slug = 'aetherius') WHERE id = ?`).bind(agent.id).run();
  return agent;
}

function asAgent(token: string) {
  return (method: string, path: string, body?: unknown) =>
    call(`/ingest/team${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
}

async function register(body: Record<string, unknown> = {}) {
  const res = await owner('POST', '/api/requests', { project: 'agent-hub', title: 'Mostrar custo no cabeçalho', brief: 'custo de hoje', ...body });
  return { res, request: res.ok ? ((await res.json()) as { request: BacklogRequest }).request : null };
}

const refined = (title: string) => ({ title, brief: `faz ${title}`, areas: ['front-end'], criteria: ['teste cobre'], complexity: 2, priority: 2 });

describe('/api/requests (owner)', () => {
  it('registers a request with a sequential id, even without details', async () => {
    const a = await register({ brief: '' });
    const b = await register();
    expect(a.res.status).toBe(201);
    expect(a.request).toMatchObject({ status: 'new', project: 'agent-hub', brief: '', priority: 3 });
    expect(a.request!.id).toMatch(/^P-\d{3}$/);
    expect(Number(b.request!.id.slice(2))).toBe(Number(a.request!.id.slice(2)) + 1);

    const { requests } = (await (await owner('GET', '/api/requests?status=new')).json()) as { requests: BacklogRequest[] };
    expect(requests.map((r) => r.id)).toEqual(expect.arrayContaining([a.request!.id, b.request!.id]));
  });

  it('refuses a bad project, a short title and a priority out of range', async () => {
    expect((await register({ project: 'Agent Hub' })).res.status).toBe(400);
    expect((await register({ title: 'x' })).res.status).toBe(400);
    expect((await register({ priority: 9 })).res.status).toBe(400);
  });

  it('needs Access', async () => {
    const res = await call('/api/requests', { method: 'POST', body: JSON.stringify({ project: 'agent-hub', title: 'sem login' }) });
    expect(res.status).toBe(401);
  });

  it('answers only a request that is waiting, and puts it back in the queue', async () => {
    const team = asAgent((await seedTeamAgent()).token);
    const { request } = await register();
    expect((await owner('POST', `/api/requests/${request!.id}/answer`, { text: 'cedo demais' })).status).toBe(409);

    await team('POST', `/requests/${request!.id}/claim`);
    await team('POST', `/requests/${request!.id}/question`, { text: 'Em reais ou dólares?' });
    const res = await owner('POST', `/api/requests/${request!.id}/answer`, { text: 'Dólares, como na frota' });
    expect(res.status).toBe(200);

    const detail = (await (await owner('GET', `/api/requests/${request!.id}`)).json()) as RequestDetail;
    expect(detail.request).toMatchObject({ status: 'new', question: null });
    expect(detail.messages.map((m) => [m.author, m.kind, m.text])).toEqual([
      ['tech-lead', 'question', 'Em reais ou dólares?'],
      ['owner', 'answer', 'Dólares, como na frota'],
    ]);
    expect((await owner('POST', '/api/requests/P-999/answer', { text: 'x' })).status).toBe(404);
  });

  it('cancels an open request, and the team can no longer write to it', async () => {
    const team = asAgent((await seedTeamAgent()).token);
    const { request } = await register();
    await team('POST', `/requests/${request!.id}/claim`);
    expect((await owner('POST', `/api/requests/${request!.id}/cancel`)).status).toBe(200);
    expect((await team('POST', `/requests/${request!.id}/messages`, { author: 'tasks', kind: 'note', text: 'oi' })).status).toBe(409);
    expect((await team('POST', `/requests/${request!.id}/tasks`, { tasks: [refined('x tarefa')] })).status).toBe(409);
    expect((await owner('POST', `/api/requests/${request!.id}/cancel`)).status).toBe(409);
  });
});

describe('/ingest/team (the team)', () => {
  it('refuses agents outside the team segment', async () => {
    const outsider = asAgent((await seedAgent()).token);
    expect((await outsider('GET', '/requests')).status).toBe(403);
    expect((await asAgent('ah_wrong')('GET', '/requests')).status).toBe(401);
  });

  it('lets one claim win and the other get 409', async () => {
    const team = asAgent((await seedTeamAgent()).token);
    const { request } = await register();
    const [a, b] = await Promise.all([team('POST', `/requests/${request!.id}/claim`), team('POST', `/requests/${request!.id}/claim`)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });

  it('takes back a refining request whose team went silent', async () => {
    const team = asAgent((await seedTeamAgent()).token);
    const { request } = await register();
    await team('POST', `/requests/${request!.id}/claim`);
    await env.DB.prepare('UPDATE requests SET updated_at = ? WHERE id = ?').bind(Date.now() - 31 * 60_000, request!.id).run();
    expect((await team('POST', `/requests/${request!.id}/claim`)).status).toBe(200);
  });

  it('records the conversation and turns the request into board tasks once, even on a retry', async () => {
    const team = asAgent((await seedTeamAgent()).token);
    const { request } = await register({ priority: 1 });
    const claimed = (await (await team('POST', `/requests/${request!.id}/claim`)).json()) as RequestDetail;
    expect(claimed.request.status).toBe('refining');

    await team('POST', `/requests/${request!.id}/messages`, { author: 'tasks', kind: 'question', text: 'Qual formato de custo?' });
    await team('POST', `/requests/${request!.id}/messages`, { author: 'tech-lead', kind: 'answer', text: 'formatCost' });

    const body = { tasks: [refined('Mostrar custo'), refined('Mostrar execuções')] };
    const first = await team('POST', `/requests/${request!.id}/tasks`, body);
    expect(first.status).toBe(201);
    const { tasks } = (await first.json()) as { tasks: BoardTask[] };
    expect(tasks).toHaveLength(2);
    expect(tasks[0]).toMatchObject({ requestId: request!.id, project: 'agent-hub', status: 'backlog', areas: ['front-end'], criteria: ['teste cobre'] });
    expect(Number(tasks[1].id.slice(2))).toBe(Number(tasks[0].id.slice(2)) + 1);

    const retry = (await (await team('POST', `/requests/${request!.id}/tasks`, body)).json()) as { tasks: BoardTask[] };
    expect(retry.tasks.map((t) => t.id)).toEqual(tasks.map((t) => t.id));

    const detail = (await (await team('GET', `/requests/${request!.id}`)).json()) as RequestDetail;
    expect(detail.request.status).toBe('refined');
    expect(detail.messages).toHaveLength(2);
    expect(detail.tasks).toHaveLength(2);
  });

  it('writes and patches tasks directly, keeping an imported id', async () => {
    const team = asAgent((await seedTeamAgent()).token);
    const id = `T-${900 + Math.floor(Math.random() * 99)}`;
    const created = await team('POST', '/tasks', { id, project: 'agent-hub', title: 'Tarefa importada', status: 'done', costUsd: 0.31 });
    expect(created.status).toBe(201);
    expect((await team('POST', '/tasks', { id, project: 'agent-hub', title: 'de novo' })).status).toBe(409);

    const res = await team('PATCH', `/tasks/${id}`, { status: 'blocked', blockedReason: 'Front-end desligado', areas: ['front-end'] });
    expect(((await res.json()) as { task: BoardTask }).task).toMatchObject({ id, status: 'blocked', blockedReason: 'Front-end desligado', areas: ['front-end'] });
    expect((await team('PATCH', '/tasks/T-99999', { status: 'done' })).status).toBe(404);
  });

  it('fails a request with the reason', async () => {
    const team = asAgent((await seedTeamAgent()).token);
    const { request } = await register({ project: 'desconhecido' });
    await team('POST', `/requests/${request!.id}/claim`);
    const res = await team('POST', `/requests/${request!.id}/fail`, { reason: 'projeto "desconhecido" nao esta no team.config.ts' });
    expect(((await res.json()) as { request: BacklogRequest }).request).toMatchObject({ status: 'failed', failure: expect.stringContaining('desconhecido') });
  });
});

describe('the board (owner)', () => {
  it('sends only a blocked task back to the backlog, clearing the reason', async () => {
    const team = asAgent((await seedTeamAgent()).token);
    const make = async (status: string) =>
      ((await (await team('POST', '/tasks', { project: 'agent-hub', title: `Tarefa ${status}`, status, blockedReason: status === 'blocked' ? 'motivo' : null })).json()) as { task: BoardTask }).task;
    const blocked = await make('blocked');
    const done = await make('done');

    const res = await owner('PATCH', `/api/tasks/${blocked.id}`, { status: 'backlog' });
    expect(((await res.json()) as { task: BoardTask }).task).toMatchObject({ status: 'backlog', blockedReason: null });
    expect((await owner('PATCH', `/api/tasks/${done.id}`, { status: 'backlog' })).status).toBe(409);
    expect((await owner('PATCH', `/api/tasks/${done.id}`, { status: 'done' })).status).toBe(400);
    expect((await owner('PATCH', `/api/tasks/${done.id}`, { priority: 1 })).status).toBe(200);

    const { tasks } = (await (await owner('GET', '/api/tasks?status=backlog')).json()) as { tasks: BoardTask[] };
    expect(tasks.map((t) => t.id)).toContain(blocked.id);
  });
});

describe('live channel', () => {
  async function open(path: string, headers: Record<string, string>) {
    const res = await call(path, { headers: { ...headers, Upgrade: 'websocket' } });
    const ws = res.webSocket!;
    ws.accept();
    const got: FleetMessage[] = [];
    ws.addEventListener('message', (e) => {
      got.push(JSON.parse(e.data as string));
    });
    return { ws, got };
  }

  it('distinguishes real task transitions from snapshots and keeps dashboard metadata off team sockets', async () => {
    const agent = await seedTeamAgent();
    const write = asAgent(agent.token);
    const team = await open('/ingest/team/ws', { Authorization: `Bearer ${agent.token}` });
    const dash = await open('/api/ws', auth);
    const tasks = (signals: FleetMessage[]) => signals.filter((signal) => signal.kind === 'task');
    try {
      const created = await write('POST', '/tasks', { project: 'agent-hub', title: 'Ajustar os avisos' });
      const { task } = await created.json() as { task: BoardTask };
      const target = '/tasks/' + task.id;
      await write('PATCH', target, { status: 'blocked' });
      await write('PATCH', target, { status: 'blocked', priority: 2 });
      await owner('PATCH', '/api' + target, { status: 'backlog' });
      await vi.waitFor(() => expect(tasks(dash.got)).toHaveLength(4));
      await vi.waitFor(() => expect(tasks(team.got)).toHaveLength(4));
      const changes = tasks(dash.got).map((event) => event.change);
      expect(changes).toContainEqual(expect.objectContaining({ action: 'created', from: null, actor: { kind: 'agent', id: agent.slug } }));
      expect(changes).toContainEqual(expect.objectContaining({ action: 'moved', from: 'backlog' }));
      expect(changes).toContainEqual(expect.objectContaining({ action: 'moved', from: 'blocked', actor: { kind: 'human', id: 'caique@example.com' } }));
      expect(changes.filter(Boolean)).toHaveLength(3);
      expect(new Set(changes.filter(Boolean).map((c) => c!.id)).size).toBe(3);
      expect(tasks(team.got).every((event) => !event.change)).toBe(true);
    } finally {
      team.ws.close();
      dash.ws.close();
    }
  });

  it('tells the team about a new request, but not about agent events', async () => {
    const agent = await seedTeamAgent();
    const team = await open('/ingest/team/ws', { Authorization: `Bearer ${agent.token}` });
    const dash = await open('/api/ws', auth);

    await call('/ingest/events', {
      method: 'POST',
      headers: { Authorization: `Bearer ${agent.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ run: { externalId: 'r1' }, events: [{ type: 'stage', message: 'trabalhando' }] }),
    });
    const { request } = await register();
    await vi.waitFor(() => expect(team.got.some((m) => m.kind === 'request')).toBe(true));
    await vi.waitFor(() => expect(dash.got.some((m) => m.kind === 'request')).toBe(true));

    expect(team.got.map((m) => m.kind)).toEqual(['request']);
    expect(team.got[0]).toMatchObject({ kind: 'request', request: { id: request!.id, status: 'new' } });
    expect(dash.got.map((m) => m.kind)).toEqual(expect.arrayContaining(['events', 'agent', 'request']));
    team.ws.close();
    dash.ws.close();
  });

  it('a dashboard cannot join the team channel by sending the tag itself', async () => {
    const dash = await open('/api/ws', { ...auth, 'X-Room-Tag': 'team' });
    const agent = await seedAgent();
    await call('/ingest/events', {
      method: 'POST',
      headers: { Authorization: `Bearer ${agent.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ run: { externalId: 'r2' }, events: [{ type: 'stage', message: 'x' }] }),
    });
    await vi.waitFor(() => expect(dash.got.some((m) => m.kind === 'events')).toBe(true));
    dash.ws.close();
  });
});

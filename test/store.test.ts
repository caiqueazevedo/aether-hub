import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpTeamHub, RequestClosed } from '../src/infra/hub.ts';
import { FileTaskStore, fromBoard, HubTaskStore, toBoardPatch, type BoardTask } from '../src/tasks/store.ts';
import { listTasks } from '../src/tasks/task-file.ts';

const board = (over: Partial<BoardTask> = {}): BoardTask => ({
  id: 'T-010',
  requestId: 'P-002',
  project: 'agent-hub',
  title: 'Mostrar custo',
  brief: 'no cabeçalho',
  complexity: 2,
  areas: ['front-end', 'mobile'],
  criteria: ['teste cobre'],
  parent: null,
  source: 'P-002',
  priority: 1,
  status: 'backlog',
  branch: null,
  pr: null,
  costUsd: 0.5,
  blockedReason: null,
  ...over,
});

describe('the hub board as a task store', () => {
  it('reads a board task as the orchestrator knows it, dropping an area it does not know', () => {
    expect(fromBoard(board())).toEqual({
      meta: expect.objectContaining({ id: 'T-010', areas: ['front-end'], cost_usd: 0.5, blocked_reason: null, status: 'backlog', priority: 1 }),
      brief: 'no cabeçalho',
    });
    expect(fromBoard(board({ status: 'weird' })).meta.status).toBe('backlog');
  });

  it('sends only the fields the hub may change, under its names', () => {
    expect(toBoardPatch({ status: 'blocked', blocked_reason: 'x', cost_usd: 1.2, title: 'ignorado' })).toEqual({ status: 'blocked', blockedReason: 'x', costUsd: 1.2 });
  });

  it('patches through the hub and returns what it answered', async () => {
    const patchTask = vi.fn(async (_id: string, _patch: Record<string, unknown>) => board({ status: 'in_progress' }));
    const store = new HubTaskStore({ patchTask } as never);
    const updated = await store.update(fromBoard(board()), { status: 'in_progress', blocked_reason: null });
    expect(patchTask).toHaveBeenCalledWith('T-010', { status: 'in_progress', blockedReason: null });
    expect(updated.meta.status).toBe('in_progress');
  });
});

describe('the team hub client', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const reply = (status: number, body: unknown) => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
  const hub = () => new HttpTeamHub('http://hub.test', 'ah_tok', () => {});

  it('authenticates as the agent, on the team routes', async () => {
    reply(200, { tasks: [board()] });
    await hub().tasks();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://hub.test/ingest/team/tasks');
    expect(init.headers.Authorization).toBe('Bearer ah_tok');
  });

  it('does not fail open: an error from the hub stops the caller', async () => {
    reply(500, { error: 'Erro interno' });
    await expect(hub().patchTask('T-001', { status: 'done' })).rejects.toThrow('500');
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(hub().tasks()).rejects.toThrow('ECONNREFUSED');
  });

  it('reads a lost claim as null, and a closed request as RequestClosed', async () => {
    reply(409, { error: 'Pedido refining, nao disponivel' });
    expect(await hub().claim('P-001')).toBeNull();
    reply(409, { error: 'Pedido cancelled' });
    await expect(hub().say('P-001', { author: 'tasks', kind: 'note', text: 'x' })).rejects.toBeInstanceOf(RequestClosed);
  });
});

describe('the files as a task store (no hub)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'team-store-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('numbers new tasks, keeps a given id, and updates in place', async () => {
    const store = new FileTaskStore(dir);
    const a = await store.create({ title: 'Primeira', project: 'agent-hub', brief: 'a' });
    const b = await store.create({ id: 'T-007', title: 'Importada', project: 'agent-hub', brief: 'b', status: 'done' });
    const c = await store.create({ title: 'Terceira', project: 'agent-hub', brief: 'c' });
    expect([a.meta.id, b.meta.id, c.meta.id]).toEqual(['T-001', 'T-007', 'T-008']);

    await store.update(a, { status: 'blocked', blocked_reason: 'motivo' });
    expect(listTasks(dir).find((t) => t.meta.id === 'T-001')!.meta).toMatchObject({ status: 'blocked', blocked_reason: 'motivo' });
    await expect(store.update({ ...a, meta: { ...a.meta, id: 'T-099' } }, { status: 'done' })).rejects.toThrow('T-099');
  });
});

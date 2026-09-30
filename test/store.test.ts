import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
    expect(toBoardPatch({ design: ['G:/d/home.zip'], design_viewports: ['1440x900'] })).toEqual({ design: ['G:/d/home.zip'], designViewports: ['1440x900'] });
  });

  it('carries the design both ways, and reads a hub without it as no design', async () => {
    const design = ['hub:uploads/0f0f0f0f-0000-4000-8000-000000000000/home.zip'];
    expect(fromBoard(board({ design, designViewports: ['1440x900'] })).meta).toMatchObject({ design, design_viewports: ['1440x900'] });
    expect(fromBoard(board()).meta).toMatchObject({ design: [], design_viewports: [] });
    const createTask = vi.fn(async (t: Record<string, unknown>) => board({ ...(t as Partial<BoardTask>), id: 'T-011' }));
    await new HubTaskStore({ createTask } as never).create({ title: 'Tela', project: 'agent-hub', brief: 'b', design, design_viewports: ['1440x900'] });
    expect(createTask.mock.calls[0][0]).toMatchObject({ design, designViewports: ['1440x900'] });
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

  describe('downloading an uploaded design', () => {
    const id = '0f0f0f0f-0000-4000-8000-000000000000';
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'team-dl-'));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('brings a file once: uploads never change', async () => {
      fetchMock.mockResolvedValueOnce(new Response('PK-zip'));
      const path = await hub().downloadDesign(`hub:uploads/${id}/home.zip`, dir);
      expect(path).toBe(join(dir, id, 'home.zip'));
      expect(readFileSync(path, 'utf8')).toBe('PK-zip');
      expect(fetchMock.mock.calls[0][0]).toBe(`http://hub.test/ingest/team/designs/uploads/${id}/home.zip`);
      expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer ah_tok');
      await hub().downloadDesign(`hub:uploads/${id}/home.zip`, dir);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('brings a folder file by file, keeping its paths', async () => {
      reply(200, { files: [{ key: `uploads/${id}/index.html` }, { key: `uploads/${id}/css/a.css` }] });
      fetchMock.mockResolvedValueOnce(new Response('<html>')).mockResolvedValueOnce(new Response('a{}'));
      const path = await hub().downloadDesign(`hub:uploads/${id}/`, dir);
      expect(path).toBe(join(dir, id));
      expect(readFileSync(join(path, 'css', 'a.css'), 'utf8')).toBe('a{}');
      expect(fetchMock.mock.calls[0][0]).toBe(`http://hub.test/ingest/team/designs?prefix=${encodeURIComponent(`uploads/${id}/`)}`);
    });

    it('writes nothing outside the upload, and refuses what is not an upload', async () => {
      reply(200, { files: [{ key: `uploads/${id}/../../evil.js` }] });
      await expect(hub().downloadDesign(`hub:uploads/${id}/`, dir)).rejects.toThrow('caminho de design invalido');
      await expect(hub().downloadDesign('hub:secrets/x', dir)).rejects.toThrow('referencia de design invalida');
    });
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

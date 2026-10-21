import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain ESM script without type declarations
import { appPaths, newestDate, nextOpenTask, toOpsReport, toPortfolioApp } from '../../scripts/lib/cockpit-sync-lib.mjs';

const backlogFile = {
  app: {
    id: 'aether',
    name: 'Aether',
    parent: null,
    path: 'G:\\aether · G:\\aether-api (a criar)',
    status: 'pausado',
    tier: 'gaveta',
    front: null,
    tierAt: '2026-10-17',
    docs: 'projetos/aether',
    resume: 'Parado no login; retomar pelo OAuth.',
  },
  tasks: [
    { id: 't-001', title: 'Feita', done: true },
    { id: 't-002', title: 'Ligar o OAuth', done: false },
    { id: 't-003', title: 'Depois', done: false },
  ],
  tests: [
    { id: 'c-001', tested: true },
    { id: 'c-002', tested: false },
  ],
};

describe('appPaths', () => {
  it('pulls every Windows path out of the free text', () => {
    expect(appPaths('G:\\affection (frontend/ + backend/)')).toEqual(['G:\\affection']);
    expect(appPaths('G:\\genese · fase 0 em G:\\affection-motores')).toEqual(['G:\\genese', 'G:\\affection-motores']);
    expect(appPaths('G:\\Pogo Events · G:\\Pogo Events - ADMIN')).toEqual(['G:\\Pogo Events', 'G:\\Pogo Events - ADMIN']);
    expect(appPaths('G:\\aetherion-os\\apps\\<nome>')).toEqual(['G:\\aetherion-os\\apps\\']);
    expect(appPaths(undefined)).toEqual([]);
  });
});

describe('toPortfolioApp', () => {
  it('counts tasks and tests and keeps the tier fields', () => {
    expect(toPortfolioApp(backlogFile, '2026-10-01')).toEqual({
      id: 'aether',
      name: 'Aether',
      parent: null,
      tier: 'gaveta',
      front: null,
      status: 'pausado',
      path: 'G:\\aether · G:\\aether-api (a criar)',
      docs: 'projetos/aether',
      resume: 'Parado no login; retomar pelo OAuth.',
      openTasks: 2,
      doneTasks: 1,
      testsTotal: 2,
      testsTested: 1,
      nextTask: 'Ligar o OAuth',
      lastCommit: '2026-10-01',
      tierAt: '2026-10-17',
    });
  });

  it('fills the gaps of an old file without tier or tests', () => {
    const app = toPortfolioApp({ app: { id: 'old', path: 'G:\\old' } });
    expect(app).toMatchObject({ name: 'old', tier: 'gaveta', status: 'desconhecido', testsTotal: 0, nextTask: null, resume: null });
  });
});

describe('helpers', () => {
  it('nextOpenTask skips the done ones', () => {
    expect(nextOpenTask([{ title: 'a', done: true }])).toBeNull();
    expect(nextOpenTask(backlogFile.tasks)).toBe('Ligar o OAuth');
  });

  it('newestDate ignores missing dates', () => {
    expect(newestDate([null, '2026-09-01', '2026-10-02', ''])).toBe('2026-10-02');
    expect(newestDate([null])).toBeNull();
  });
});

describe('toOpsReport', () => {
  it('drops the subagents, converts seconds to ms and keeps the tree', () => {
    const status = {
      gpu: { value: { ok: true, gpus: [{ util_pct: 90 }] }, error: null, at: 1_700_000_000.5 },
      subagents: { value: { agents: [{ id: 'x', tail: 'segredo' }] }, error: null, at: 1_700_000_000 },
      agents: { value: { main: {} }, error: null, at: 1_700_000_000 },
      tree: { value: { root: 'main', nodes: [{ id: 'main', parent: null, kind: 'group', name: 'Main', status: 'rodando' }] }, error: null, at: 1 },
      now: 1_700_000_001,
    };
    const report = toOpsReport(status);
    expect(report.takenAt).toBe(1_700_000_001_000);
    expect(Object.keys(report.sections)).toEqual(['gpu']);
    expect(report.sections.gpu.at).toBe(1_700_000_000_500);
    expect(report.tree.root).toBe('main');
    expect(JSON.stringify(report)).not.toContain('segredo');
  });

  it('sends a null tree when the panel failed to build one', () => {
    expect(toOpsReport({ tree: { value: null, error: 'boom', at: 1 }, now: 2 }).tree).toBeNull();
  });
});

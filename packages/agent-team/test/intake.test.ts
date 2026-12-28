import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRequest, AgentResult, AgentRunner } from '../src/agents/runner.ts';
import { TeamConfig } from '../src/config.ts';
import { Budget } from '../src/infra/budget.ts';
import type { DesiredState, Hub, HubEvent, HubRun } from '../src/infra/hub.ts';
import { IntakeItem, runIntake, writeIntake } from '../src/pipeline/intake.ts';
import { FileTaskStore } from '../src/tasks/store.ts';
import { listTasks, TaskMeta, writeTask } from '../src/tasks/task-file.ts';
import rawConfig from '../team.config.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'team-intake-'));
  mkdirSync(join(dir, 'tasks'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const item = (over: Partial<Record<string, unknown>> = {}) =>
  IntakeItem.parse({
    title: 'Mostrar custo por segmento',
    brief: 'Somar o custo do dia de cada segmento na home.',
    areas: ['back-end', 'front-end'],
    complexity: 3,
    acceptance_criteria: ['teste da rota', 'teste da tela'],
    priority: 2,
    question: '',
    ...over,
  });

describe('writing the list as tasks', () => {
  const write = (items: IntakeItem[]) => writeIntake(items, { project: 'agent-hub', source: 'lista.md', tasks: new FileTaskStore(join(dir, 'tasks')) });

  it('writes clear items already refined, so the Tasks sub-agent does not read them again', async () => {
    const { created } = await write([item(), item({ title: 'Criar CI', areas: ['cloud'], complexity: 2, priority: 1 })]);
    expect(created.map((t) => [t.meta.id, t.meta.status, t.meta.areas, t.meta.complexity, t.meta.priority])).toEqual([
      ['T-001', 'backlog', ['back-end', 'front-end'], 3, 2],
      ['T-002', 'backlog', ['cloud'], 2, 1],
    ]);
    expect(created[0].meta).toMatchObject({ criteria: ['teste da rota', 'teste da tela'], source: 'lista.md', project: 'agent-hub' });
    expect(created[0].brief).toBe('Somar o custo do dia de cada segmento na home.');
  });

  it('holds a vague item back with the question, and one with no area too', async () => {
    const { questions } = await write([item({ title: 'Melhorar a home', question: 'Melhorar o que na home?' }), item({ title: 'Algo', areas: [] })]);
    expect(questions.map((t) => [t.meta.status, t.meta.blocked_reason, t.meta.areas])).toEqual([
      ['blocked', 'Tech-lead pergunta: Melhorar o que na home?', []],
      ['blocked', 'Tech-lead pergunta: quais areas essa tarefa envolve?', []],
    ]);
  });

  it('skips what is already in the backlog and numbers after the last task', async () => {
    writeTask({ path: join(dir, 'tasks', 'T-004-x.md'), meta: TaskMeta.parse({ id: 'T-004', title: 'Mostrar custo por segmento', project: 'agent-hub' }), brief: 'x' });
    const { created, duplicates } = await write([item(), item({ title: 'Criar CI', areas: ['cloud'] }), item({ title: 'Criar  CI!' })]);
    expect(duplicates).toEqual([
      { title: 'Mostrar custo por segmento', id: 'T-004' },
      { title: 'Criar  CI!', id: 'T-005' },
    ]);
    expect(created.map((t) => t.meta.id)).toEqual(['T-005']);
  });

  it('carries the design links of an item into its task', async () => {
    const { created } = await write([item({ design: ['https://www.figma.com/design/AbC/Hub?node-id=1-2', 'https://www.figma.com/design/AbC/Hub?node-id=1-3'] })]);
    expect(created[0].meta.design).toEqual(['https://www.figma.com/design/AbC/Hub?node-id=1-2', 'https://www.figma.com/design/AbC/Hub?node-id=1-3']);
  });

  it('keeps the numbers the model gives inside 1–5 and drops areas that do not exist', () => {
    const parsed = item({ complexity: 9, priority: 0, areas: ['front-end', 'mobile', 'front-end'] });
    expect(parsed).toMatchObject({ complexity: 5, priority: 1, areas: ['front-end'] });
  });
});

class StubHub implements Hub {
  sends: { run: HubRun; events: HubEvent[] }[] = [];
  constructor(public state: DesiredState = 'online') {}
  async send(run: HubRun, events: HubEvent[]) {
    this.sends.push({ run, events });
  }
  async control() {
    return { desiredState: this.state, cancelExternalIds: [] };
  }
}

describe('the Tech-lead reading a list', () => {
  const config = TeamConfig.parse(rawConfig);
  const answer = {
    summary: 'Duas entregas: a rota e a tela juntas, e o CI a parte.',
    tasks: [
      { title: 'Mostrar custo por segmento', brief: 'rota + tela', areas: ['back-end', 'front-end'], complexity: 3, acceptance_criteria: ['ok'], priority: 1, question: '', design: [] },
      { title: 'Criar CI', brief: 'workflow', areas: ['cloud'], complexity: 2, acceptance_criteria: ['ok'], priority: 2, question: '' },
      { title: 'Melhorar a home', brief: '?', areas: [], complexity: 2, acceptance_criteria: [], priority: 3, question: 'O que melhorar?' },
    ],
  };

  function setup(result: Partial<AgentResult>, state: DesiredState = 'online') {
    const calls: AgentRequest[] = [];
    const runner: AgentRunner = {
      run: async (req) => {
        calls.push(req);
        return { sessionId: 's', subtype: 'success', text: '', structured: answer, sessionCostUsd: 0.4, turns: 5, isError: false, errorKind: null, ...result };
      },
    };
    const hub = new StubHub(state);
    const budget = new Budget(join(dir, 'state'), config.budget);
    const deps = { config, runner, hubs: () => hub, budget, tasks: new FileTaskStore(join(dir, 'tasks')), now: () => 1 };
    return { calls, hub, budget, deps };
  }

  it('reads once on Fable, read-only in the repo, writes the tasks and tells the hub who got what', async () => {
    const { calls, hub, budget, deps } = setup({});
    const result = await runIntake({ file: 'G:/listas/lista.md', text: '- custo por segmento\n- CI\n- melhorar a home', project: 'agent-hub' }, deps);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ role: 'tech-lead', purpose: 'intake', model: 'claude-fable-5-1', cwd: 'G:/Aetherion2.0' });
    expect(calls[0].prompt).toContain('- custo por segmento');
    const opts = { signal: new AbortController().signal, toolUseID: 't', requestId: 'r' } as Parameters<AgentRequest['canUseTool']>[2];
    expect(await calls[0].canUseTool('Edit', { file_path: 'G:/Aetherion2.0/plugins/agent-hub/App.tsx' }, opts)).toMatchObject({ behavior: 'deny' });

    expect(listTasks(join(dir, 'tasks')).map((t) => [t.meta.id, t.meta.status])).toEqual([
      ['T-001', 'backlog'],
      ['T-002', 'backlog'],
      ['T-003', 'blocked'],
    ]);
    expect(result.summary).toBe(answer.summary);
    expect(budget.spentToday()).toBeCloseTo(0.4);
    const last = hub.sends.at(-1)!;
    expect(last.run).toMatchObject({ externalId: 'intake:lista.md:1', status: 'done', addUsage: { costUsd: 0.4 } });
    expect(last.events[0].message).toBe('Tech-lead leu lista.md: 3 tarefa(s) (Front-end 1, Back-end 1, Cloud 1); 1 com pergunta');
  });

  it('does not read while the Tech-lead is paused or off', async () => {
    const { calls, deps } = setup({}, 'paused');
    await expect(runIntake({ file: 'l.md', text: 'x', project: 'agent-hub' }, deps)).rejects.toThrow('o Tech-lead esta pausado no hub');
    expect(calls).toHaveLength(0);
  });

  it('writes nothing when the API refused, and says why', async () => {
    const { deps, hub } = setup({ isError: true, errorKind: 'billing_error', text: 'Credit balance is too low', structured: undefined });
    await expect(runIntake({ file: 'l.md', text: 'x', project: 'agent-hub' }, deps)).rejects.toThrow('billing_error');
    expect(listTasks(join(dir, 'tasks'))).toHaveLength(0);
    expect(hub.sends.at(-1)!.run.status).toBe('failed');
  });
});

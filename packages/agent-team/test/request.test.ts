import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRequest, AgentResult, AgentRunner } from '../src/agents/runner.ts';
import { TeamConfig } from '../src/config.ts';
import { Budget } from '../src/infra/budget.ts';
import {
  RequestClosed,
  type BacklogRequest,
  type DesiredState,
  type Hub,
  type HubEvent,
  type HubRun,
  type RefinedTask,
  type RequestDetail,
  type RequestMessage,
  type TeamHub,
} from '../src/infra/hub.ts';
import { judgeTasks, refineRequest, type RequestDeps } from '../src/pipeline/request.ts';
import { HubTaskStore, type BoardTask } from '../src/tasks/store.ts';
import rawConfig from '../team.config.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'team-request-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The hub's backlog in memory, with the same rules as the real routes. */
class MemoryTeamHub implements TeamHub {
  requests_: BacklogRequest[] = [];
  messages: (RequestMessage & { requestId: string })[] = [];
  board: BoardTask[] = [];
  claims = 0;

  add(over: Partial<BacklogRequest> = {}): BacklogRequest {
    const r: BacklogRequest = {
      id: `P-00${this.requests_.length + 1}`,
      project: 'demo',
      title: 'Mostrar custo no cabeçalho',
      brief: 'custo de hoje',
      priority: 2,
      status: 'new',
      question: null,
      failure: null,
      createdAt: 1,
      updatedAt: 1,
      ...over,
    };
    this.requests_.push(r);
    return r;
  }
  get(id: string) {
    return this.requests_.find((r) => r.id === id)!;
  }
  private refining(id: string) {
    if (this.get(id).status !== 'refining') throw new RequestClosed(`Pedido ${this.get(id).status}`);
  }
  async requests(statuses: string[]) {
    return this.requests_.filter((r) => statuses.includes(r.status));
  }
  async claim(id: string): Promise<RequestDetail | null> {
    const r = this.get(id);
    if (r.status !== 'new') return null;
    this.claims++;
    r.status = 'refining';
    return { request: r, messages: this.messages.filter((m) => m.requestId === id), tasks: [] };
  }
  async say(id: string, m: { author: 'tasks' | 'tech-lead' | 'system'; kind: RequestMessage['kind']; text: string }) {
    this.refining(id);
    this.messages.push({ ...m, id: this.messages.length + 1, at: 1, requestId: id });
  }
  async ask(id: string, question: string) {
    this.refining(id);
    this.messages.push({ author: 'tech-lead', kind: 'question', text: question, id: this.messages.length + 1, at: 1, requestId: id });
    Object.assign(this.get(id), { status: 'needs_input', question });
  }
  async fail(id: string, reason: string) {
    this.refining(id);
    Object.assign(this.get(id), { status: 'failed', failure: reason });
  }
  answer(id: string, text: string) {
    this.messages.push({ author: 'owner', kind: 'answer', text, id: this.messages.length + 1, at: 1, requestId: id });
    Object.assign(this.get(id), { status: 'new', question: null });
  }
  async createTasks(id: string, tasks: RefinedTask[]) {
    this.refining(id);
    const created = tasks.map((t) => this.put({ ...t, requestId: id, source: id, project: this.get(id).project }));
    this.get(id).status = 'refined';
    return created;
  }
  put(t: Partial<BoardTask> & { title: string; project: string }): BoardTask {
    const task: BoardTask = {
      id: `T-${String(this.board.length + 1).padStart(3, '0')}`,
      requestId: null,
      brief: '',
      complexity: null,
      areas: [],
      criteria: [],
      parent: null,
      source: null,
      priority: 3,
      status: 'backlog',
      branch: null,
      pr: null,
      costUsd: 0,
      blockedReason: null,
      ...t,
    };
    this.board.push(task);
    return task;
  }
  async tasks() {
    return this.board;
  }
  async createTask(t: Record<string, unknown>) {
    return this.put(t as unknown as BoardTask);
  }
  async patchTask(id: string, patch: Record<string, unknown>) {
    const t = this.board.find((x) => x.id === id)!;
    Object.assign(t, patch);
    return t;
  }
  subscribe() {
    return () => {};
  }
  async downloadDesign(ref: string, dir: string) {
    return join(dir, ref.replace(/[:/]/g, '_'));
  }
  said(id: string) {
    return this.messages.filter((m) => m.requestId === id).map((m) => `${m.author}/${m.kind}: ${m.text}`);
  }
}

class FakeHub implements Hub {
  sends: { run: HubRun; events: HubEvent[] }[] = [];
  state: DesiredState = 'online';
  async send(run: HubRun, events: HubEvent[]) {
    this.sends.push({ run, events });
  }
  async control() {
    return { desiredState: this.state, cancelExternalIds: [] };
  }
}

type Turn = Partial<AgentResult> & { structured?: unknown };

/** Answers by role in order; records every request so tests can check who was asked what. */
class ScriptedRunner implements AgentRunner {
  calls: AgentRequest[] = [];
  constructor(private readonly script: Partial<Record<'tasks' | 'tech-lead', Turn[]>>) {}
  async run(req: AgentRequest): Promise<AgentResult> {
    this.calls.push(req);
    const queue = this.script[req.role as 'tasks' | 'tech-lead'];
    const next = queue?.shift();
    if (!next) throw new Error(`sem roteiro para ${req.role}`);
    return { sessionId: 's', subtype: 'success', text: '', structured: null, sessionCostUsd: 0.1, turns: 3, isError: false, errorKind: null, ...next };
  }
}

const clear = (
  tasks: Record<string, unknown>[] = [{ title: 'Mostrar custo de hoje', brief: 'no cabeçalho', areas: ['front-end'], complexity: 2, acceptance_criteria: ['teste cobre'] }],
) => ({
  structured: { ready: true, questions: [], tasks },
});
const asks = (...questions: string[]) => ({ structured: { ready: false, questions, tasks: [] } });
const lead = (answers: [string, string][], owner = '') => ({
  structured: { answers: answers.map(([question, answer]) => ({ question, answer })), owner_question: owner },
});

function config(over: Record<string, unknown> = {}) {
  return TeamConfig.parse({
    ...rawConfig,
    projects: {
      demo: {
        repo: dir,
        base: 'master',
        areas: { 'front-end': ['src/web/**'], 'back-end': ['src/worker/**'], cloud: [] },
      },
    },
    ...over,
  });
}

function setup(runner: ScriptedRunner, cfg = config()) {
  const team = new MemoryTeamHub();
  const hubs = new Map<string, FakeHub>();
  const hubOf = (slug: string) => {
    if (!hubs.has(slug)) hubs.set(slug, new FakeHub());
    return hubs.get(slug)!;
  };
  const budget = new Budget(join(dir, 'state'), cfg.budget);
  const deps: RequestDeps = {
    config: cfg,
    runner,
    hubs: hubOf,
    team,
    tasks: new HubTaskStore(team),
    budget,
    stateDir: join(dir, 'state'),
    log: () => {},
  };
  return { team, hubOf, budget, deps };
}

describe('refining a request', () => {
  it('a clear request becomes board tasks in one Tasks call, read-only, on Sonnet', async () => {
    const runner = new ScriptedRunner({ tasks: [clear()] });
    const { team, deps, budget } = setup(runner);
    const req = team.add();

    const outcome = await refineRequest(req, deps);

    expect(outcome).toEqual({ kind: 'refined', tasks: ['T-001'] });
    expect(team.get(req.id).status).toBe('refined');
    expect(team.board[0]).toMatchObject({ title: 'Mostrar custo de hoje', areas: ['front-end'], criteria: ['teste cobre'], priority: 2, requestId: req.id });
    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0]).toMatchObject({ role: 'tasks', model: 'claude-sonnet-5-5', cwd: dir });
    const opts = { signal: new AbortController().signal, toolUseID: 't', requestId: 'r' } as Parameters<AgentRequest['canUseTool']>[2];
    expect(await runner.calls[0].canUseTool('Edit', { file_path: join(dir, 'x.ts') }, opts)).toMatchObject({ behavior: 'deny' });
    expect(budget.spentToday()).toBeCloseTo(0.1);
  });

  it('Tasks asks, the Tech-lead answers from the code, and Tasks then writes the tasks with the answer in hand', async () => {
    const runner = new ScriptedRunner({
      tasks: [asks('Custo em reais ou dólares?'), clear()],
      'tech-lead': [lead([['Custo em reais ou dólares?', 'Dólares, com formatCost, como na frota']])],
    });
    const { team, deps, hubOf } = setup(runner);
    const req = team.add();

    expect(await refineRequest(req, deps)).toEqual({ kind: 'refined', tasks: ['T-001'] });

    expect(runner.calls.map((c) => [c.role, c.model])).toEqual([
      ['tasks', 'claude-sonnet-5-5'],
      ['tech-lead', 'claude-fable-5-1'],
      ['tasks', 'claude-sonnet-5-5'],
    ]);
    expect(runner.calls[1].prompt).toContain('1. Custo em reais ou dólares?');
    expect(runner.calls[2].prompt).toContain('Tech lead (answer): Custo em reais ou dólares?\n→ Dólares, com formatCost');
    expect(team.said(req.id)).toEqual(['tasks/question: Custo em reais ou dólares?', 'tech-lead/answer: Custo em reais ou dólares?\n→ Dólares, com formatCost, como na frota']);
    const techStages = hubOf('team').sends.flatMap((s) => s.events.map((e) => e.message));
    expect(techStages).toContain('Tasks → Tech-lead: 1 pergunta(s) sobre P-001');
    expect(techStages).toContain('Tasks → quadro: T-001');
  });

  it('what only the owner can decide goes to him, and his answer resumes the conversation', async () => {
    const runner = new ScriptedRunner({
      tasks: [asks('Mostrar o custo para todos os agentes ou só os da equipe?'), clear()],
      'tech-lead': [lead([['Mostrar o custo para todos os agentes ou só os da equipe?', '']], 'Todos os agentes ou só os da equipe Aetherius?')],
    });
    const { team, deps } = setup(runner);
    const req = team.add();

    expect(await refineRequest(req, deps)).toEqual({ kind: 'asked', question: 'Todos os agentes ou só os da equipe Aetherius?' });
    expect(team.get(req.id)).toMatchObject({ status: 'needs_input', question: 'Todos os agentes ou só os da equipe Aetherius?' });

    team.answer(req.id, 'Todos');
    expect(await refineRequest(team.get(req.id), deps)).toEqual({ kind: 'refined', tasks: ['T-001'] });
    expect(runner.calls.at(-1)!.prompt).toContain('Owner (answer): Todos');
  });

  it('after the rounds run out, asks the owner with what is still open', async () => {
    const runner = new ScriptedRunner({
      tasks: [asks('A?'), asks('B?')],
      'tech-lead': [lead([['A?', 'a']]), lead([['B?', 'b']])],
    });
    const { team, deps } = setup(runner, config({ refineRounds: 2 }));
    const req = team.add();
    const outcome = await refineRequest(req, deps);
    expect(outcome).toMatchObject({ kind: 'asked', question: expect.stringContaining('nao fechou as tarefas em 2 rodadas') });
    expect((outcome as { question: string }).question).toContain('B?');
  });

  it('sends tasks without area or criteria back to Tasks instead of putting them on the board', async () => {
    const vague = clear([{ title: 'Algo', brief: 'x', areas: [], complexity: 2, acceptance_criteria: [] }]);
    const runner = new ScriptedRunner({ tasks: [vague, clear()] });
    const { team, deps } = setup(runner);
    expect(await refineRequest(team.add(), deps)).toEqual({ kind: 'refined', tasks: ['T-001'] });
    expect(runner.calls[1].prompt).toContain('"Algo" has no area');
    expect(team.board).toHaveLength(1);
  });

  it('does not repeat what is already on the board, and fails when that is everything', async () => {
    const runner = new ScriptedRunner({ tasks: [clear()] });
    const { team, deps } = setup(runner);
    team.put({ title: 'Mostrar custo de hoje!', project: 'demo' });
    const req = team.add();
    expect(await refineRequest(req, deps)).toMatchObject({ kind: 'failed', reason: expect.stringContaining('T-001') });
    expect(team.get(req.id).status).toBe('failed');
  });

  it('fails a request for a project the team does not know, without calling a model', async () => {
    const runner = new ScriptedRunner({});
    const { team, deps } = setup(runner);
    const req = team.add({ project: 'zenid' });
    expect(await refineRequest(req, deps)).toMatchObject({ kind: 'failed', reason: expect.stringContaining('"zenid"') });
    expect(team.get(req.id)).toMatchObject({ status: 'failed' });
    expect(runner.calls).toHaveLength(0);
  });

  it('claims nothing while the Tech-lead is paused', async () => {
    const runner = new ScriptedRunner({});
    const { team, deps, hubOf } = setup(runner);
    hubOf('team').state = 'paused';
    const req = team.add();
    expect(await refineRequest(req, deps)).toEqual({ kind: 'paused', reason: 'Tech-lead pausado' });
    expect(team.get(req.id).status).toBe('new');
  });

  it('stops at the request cap and says so', async () => {
    const runner = new ScriptedRunner({ tasks: [asks('A?')], 'tech-lead': [lead([['A?', 'a']])] });
    runner.run = (async (req: AgentRequest) => {
      runner.calls.push(req);
      if (req.role === 'tasks') return { sessionId: 's', subtype: 'success', text: '', structured: asks('A?').structured, sessionCostUsd: 0.6, turns: 1, isError: false, errorKind: null };
      return { sessionId: 's', subtype: 'success', text: '', structured: lead([['A?', 'a']]).structured, sessionCostUsd: 0.6, turns: 1, isError: false, errorKind: null };
    }) as AgentRunner['run'];
    const cfg = config({ budget: { perTaskUsd: 10, perDayUsd: 40, perRequestUsd: 1 } });
    const { team, deps } = setup(runner, cfg);
    const req = team.add();
    expect(await refineRequest(req, deps)).toMatchObject({ kind: 'failed', reason: expect.stringContaining('teto do pedido') });
    expect(runner.calls.every((c) => c.maxBudgetUsd <= 1)).toBe(true);
    expect(team.get(req.id).status).toBe('failed');
  });

  it('stops quietly when the owner cancels mid-conversation', async () => {
    const runner = new ScriptedRunner({ tasks: [asks('A?')] });
    const { team, deps } = setup(runner);
    const req = team.add();
    const say = team.say.bind(team);
    team.say = async (id, m) => {
      team.get(id).status = 'cancelled';
      return say(id, m);
    };
    expect(await refineRequest(req, deps)).toMatchObject({ kind: 'closed' });
  });

  it('fails the request, with the reason, when the API refuses', async () => {
    const runner = new ScriptedRunner({ tasks: [{ isError: true, errorKind: 'billing_error', text: 'Credit balance is too low' }] });
    const { team, deps } = setup(runner);
    const req = team.add();
    expect(await refineRequest(req, deps)).toMatchObject({ kind: 'failed', reason: expect.stringContaining('billing_error') });
    expect(team.get(req.id).failure).toContain('billing_error');
  });
});

describe('judging the tasks', () => {
  it('keeps the request priority, drops duplicates by title and lists what is missing', () => {
    const judged = judgeTasks(
      [
        { title: 'Nova', brief: 'b', areas: ['front-end'], complexity: 2, acceptance_criteria: ['ok'], design: [] },
        { title: 'Velha', brief: 'b', areas: ['back-end'], complexity: 2, acceptance_criteria: ['ok'], design: [] },
        { title: 'Sem área', brief: 'b', areas: [], complexity: 1, acceptance_criteria: ['ok'], design: [] },
      ],
      [{ id: 'T-004', title: 'velha' }],
      1,
    );
    expect(judged.accepted.map((t) => [t.title, t.priority])).toEqual([
      ['Nova', 1],
      ['Sem área', 1],
    ]);
    expect(judged.duplicates).toEqual([{ title: 'Velha', id: 'T-004' }]);
    expect(judged.problems).toEqual(['"Sem área" has no area: say which specialist changes files for it.']);
  });

  describe('with the design the owner attached', () => {
    const figma = 'https://www.figma.com/design/AbC/Hub?node-id=1-2';
    const zip = 'hub:uploads/0f0f0f0f-0000-4000-8000-000000000000/home.zip';
    const design = { refs: [figma, zip], viewports: ['1440x900'] };
    const item = (title: string, areas: string[], refs: string[] = []) => ({ title, brief: 'b', areas, complexity: 3, acceptance_criteria: ['ok'], design: refs });

    it('keeps what the model placed, and gives the task the widths and the Front-end', () => {
      const judged = judgeTasks([item('Rota', ['back-end']), item('Tela', ['back-end'], [figma, zip])], [], 2, design);
      expect(judged.problems).toEqual([]);
      expect(judged.accepted.map((t) => [t.title, t.areas, t.design, t.designViewports])).toEqual([
        ['Rota', ['back-end'], [], []],
        ['Tela', ['back-end', 'front-end'], [figma, zip], ['1440x900']],
      ]);
    });

    it('refuses a reference the request does not have', () => {
      const judged = judgeTasks([item('Tela', ['front-end'], [figma, 'https://www.figma.com/design/Outro/X?node-id=9-9'])], [], 2, design);
      expect(judged.problems).toEqual([expect.stringContaining('not in the request: https://www.figma.com/design/Outro/X?node-id=9-9')]);
      expect(judged.accepted[0].design).toEqual([figma, zip]); // the made-up one out, the missing one placed
    });

    it('places what the model left out when one task is the obvious owner, and asks when none is', () => {
      const one = judgeTasks([item('Rota', ['back-end']), item('Tela', ['front-end'])], [], 2, design);
      expect(one.accepted.find((t) => t.title === 'Tela')!.design).toEqual([figma, zip]);

      const two = judgeTasks([item('Tela A', ['front-end']), item('Tela B', ['front-end'])], [], 2, design);
      expect(two.problems).toEqual([expect.stringContaining('not placed')]);
    });

    it('keeps a design in one task: split, no part could pass the check against the final screens', () => {
      const judged = judgeTasks([item('Tema', ['front-end'], [zip]), item('Sidebar', ['front-end'], [zip, figma])], [], 2, design);
      expect(judged.problems).toEqual([expect.stringContaining(`The design ${zip} is in 2 tasks (Tema, Sidebar)`)]);
    });
  });
});

describe('a request linking documentation', () => {
  it('reads the pages for the agents, who have no internet, and says so in the conversation', async () => {
    const link = 'https://platform.claude.com/docs/pt-BR/build-with-claude/prompt-caching';
    const fetchImpl = (async (input: string | URL) =>
      String(input) === `${link}.md`
        ? new Response('---\ntitle: Cache de prompt\n---\nLeituras do cache custam 10% do preco de entrada.\n```py\ncliente()\n```', {
            headers: { 'content-type': 'text/markdown' },
          })
        : new Response('nada', { status: 404 })) as typeof fetch;
    const runner = new ScriptedRunner({ tasks: [clear()] });
    const { team, deps } = setup(runner);
    const req = team.add({ brief: `Vale a pena? ${link} e https://exemplo.com/fora-da-lista` });

    expect(await refineRequest(req, { ...deps, fetch: fetchImpl })).toMatchObject({ kind: 'refined' });
    const prompt = runner.calls[0].prompt;
    expect(prompt).toContain('## Documentation the owner linked');
    expect(prompt).toContain('Leituras do cache custam 10% do preco de entrada.');
    expect(prompt).not.toContain('cliente()');
    expect(team.said(req.id)).toContain('system/note: Li para a equipe 1 pagina(s) de documentacao: Cache de prompt.');
  });
});

describe('a request with a design', () => {
  it('shows the design to the Tasks sub-agent and puts it on the board with the task that implements it', async () => {
    const figma = 'https://www.figma.com/design/AbC/Hub?node-id=1-2';
    const runner = new ScriptedRunner({
      tasks: [clear([{ title: 'Nova home', brief: 'tela', areas: ['front-end'], complexity: 3, acceptance_criteria: ['igual ao design'], design: [figma] }])],
    });
    const { team, deps } = setup(runner);
    const req = team.add({ design: [figma], designViewports: ['1440x900'] });
    expect(await refineRequest(req, deps)).toEqual({ kind: 'refined', tasks: ['T-001'] });
    expect(runner.calls[0].prompt).toContain(`## Design the owner attached`);
    expect(runner.calls[0].prompt).toContain(`- ${figma}`);
    expect(team.board[0]).toMatchObject({ design: [figma], designViewports: ['1440x900'], areas: ['front-end'] });
  });
});

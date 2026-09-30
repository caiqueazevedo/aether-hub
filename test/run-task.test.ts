import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRequest, AgentResult, AgentRunner } from '../src/agents/runner.ts';
import { TeamConfig } from '../src/config.ts';
import { Budget } from '../src/infra/budget.ts';
import { exec } from '../src/infra/exec.ts';
import { commitsAhead, createWorktree, isClean, removeWorktree } from '../src/infra/git.ts';
import type { DesiredState, Hub, HubEvent, HubRun } from '../src/infra/hub.ts';
import { movedReferences, pinReferences, prepareDesignDir, type DesignBundle } from '../src/design/bundle.ts';
import type { DesignKit } from '../src/design/kit.ts';
import { acceptDesignScreen, acceptScreen } from '../src/pipeline/accept-design.ts';
import { resumeTask } from '../src/pipeline/resume-task.ts';
import { runQueue } from '../src/pipeline/queue.ts';
import { runTask } from '../src/pipeline/run-task.ts';
import { belongsTo, freshState, StateStore, type TaskState } from '../src/tasks/state-store.ts';
import { FileTaskStore } from '../src/tasks/store.ts';
import { listTasks, readTask, TaskMeta, writeTask, type TaskFile } from '../src/tasks/task-file.ts';
import rawConfig from '../team.config.ts';

let root: string;
let repo: string;

const sh = async (cmd: string, cwd: string) => {
  const r = await exec(cmd, { cwd, timeoutMs: 60_000 });
  if (r.code !== 0) throw new Error(`${cmd}: ${r.stderr}`);
  return r.stdout.trim();
};

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'team-run-'));
  repo = join(root, 'repo');
  for (const d of ['.claude', 'src/web', 'src/worker']) mkdirSync(join(repo, d), { recursive: true });
  writeFileSync(join(repo, 'README.md'), '# repo\n');
  writeFileSync(join(repo, '.gitignore'), '.worktrees/\n');
  writeFileSync(join(repo, 'src/web/App.tsx'), 'export const App = 1;\n');
  writeFileSync(join(repo, 'src/worker/index.ts'), 'export const api = 1;\n');
  writeFileSync(join(repo, '.claude', 'quality.json'), JSON.stringify({ commands: { test: 'fake-test' } }));
  await sh('git init -q -b master', repo);
  await sh('git config user.email team@test && git config user.name team', repo);
  await sh('git add -A && git commit -q -m "chore: init"', repo);
  mkdirSync(join(root, 'tasks'));
  mkdirSync(join(root, 'state'));
  mkdirSync(join(root, 'ws', 'equipe'), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function config(overrides: Partial<TeamConfig> = {}) {
  return TeamConfig.parse({
    ...rawConfig,
    projects: {
      demo: {
        repo,
        base: 'master',
        setup: ['fake-setup'],
        verify: ['test'],
        areas: { 'front-end': ['src/web/**'], 'back-end': ['src/worker/**'], cloud: ['wrangler.jsonc'] },
        shared: ['package.json'],
        workspace: join(root, 'ws'),
        stack: 'node-ts',
      },
    },
    ...overrides,
  });
}

function task(meta: Partial<TaskMeta> = {}): TaskFile {
  const t: TaskFile = {
    path: join(root, 'tasks', 'T-001-custo.md'),
    meta: TaskMeta.parse({ id: 'T-001', title: 'Mostrar custo', project: 'demo', ...meta }),
    brief: 'Mostrar o custo de hoje em `AgentView`.',
  };
  writeTask(t);
  return t;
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
  runs() {
    return [...new Set(this.sends.map((s) => s.run.externalId))];
  }
}

class FakeHubs {
  private map = new Map<string, FakeHub>();
  get = (slug: string) => {
    if (!this.map.has(slug)) this.map.set(slug, new FakeHub());
    return this.map.get(slug)!;
  };
  /** Which agents reported anything, and their runs. */
  summary() {
    return Object.fromEntries([...this.map].filter(([, h]) => h.sends.length).map(([slug, h]) => [slug, h.runs()]));
  }
}

type Script = (req: AgentRequest, call: number) => Promise<Partial<AgentResult>> | Partial<AgentResult>;

const AREA_DIR = { 'front-end': 'src/web', 'back-end': 'src/worker', cloud: '.' } as const;

/** A specialist that really edits its own area and commits; cost is cumulative per session, as the SDK reports it. */
async function commitInArea(req: AgentRequest, n: number): Promise<Partial<AgentResult>> {
  const dirOf = AREA_DIR[req.role as keyof typeof AREA_DIR];
  writeFileSync(join(req.cwd, dirOf, `change-${req.purpose}-${n}.ts`), `export const x = '${crypto.randomUUID()}';\n`);
  await sh(`git add -A && git commit -q -m "feature: ${req.role} ${req.purpose} ${n}"`, req.cwd);
  return { sessionId: `${req.role}-session`, sessionCostUsd: 1.0 * n };
}

const refinement = (over: Record<string, unknown> = {}) => ({
  ready: true,
  question: '',
  acceptance_criteria: ['teste cobre o custo'],
  areas: ['front-end'],
  complexity: 2,
  split: [],
  ...over,
});
const plan = {
  summary: 'custo por agente',
  steps: [
    { area: 'back-end', description: 'rota que soma o custo' },
    { area: 'front-end', description: 'cabecalho mostra o custo' },
  ],
  order: ['back-end', 'front-end'],
  contracts: 'GET /api/cost → { usd: number }',
  acceptance_criteria: ['rota testada', 'tela testada'],
  risks: [],
};
const docRecord = {
  slug: 'show-today-cost',
  funcionalidade: 'equipe',
  type: 'feature',
  problem: 'Faltava o custo.',
  solution: 'Mostrar o custo.',
  technical: 'AgentView.',
  pr_body: 'Mostra o custo do dia.',
};
const noFindings = { summary: 'ok', findings: [] };

const DEFAULTS: Record<string, Script> = {
  'tasks:refine': () => ({ structured: refinement(), sessionCostUsd: 0.05 }),
  'tech-lead:plan': () => ({ structured: plan, sessionCostUsd: 0.5 }),
  'tech-lead:decide': () => ({ structured: { decision: 'deliver', reason: 'ok' }, sessionCostUsd: 0.3 }),
  'front-end:implement': commitInArea,
  'back-end:implement': commitInArea,
  'front-end:fix': commitInArea,
  'back-end:fix': commitInArea,
  'front-end:review': () => ({ structured: noFindings, sessionCostUsd: 0.2 }),
  'back-end:review': () => ({ structured: noFindings, sessionCostUsd: 0.2 }),
  'documentation:document': () => ({ structured: docRecord, sessionCostUsd: 0.1 }),
};

class FakeRunner implements AgentRunner {
  calls: AgentRequest[] = [];
  private count: Record<string, number> = {};
  constructor(private readonly scripts: Record<string, Script> = {}) {}
  async run(req: AgentRequest): Promise<AgentResult> {
    this.calls.push(req);
    const key = `${req.role}:${req.purpose}`;
    // Numbered per role, so a specialist's fixes continue its implementing session's count.
    const n = (this.count[req.role] = (this.count[req.role] ?? 0) + 1);
    const script = this.scripts[key] ?? DEFAULTS[key];
    if (!script) throw new Error(`sem roteiro para ${key}`);
    const partial = await script(req, n);
    return {
      sessionId: `${req.role}-${req.purpose}-session`,
      subtype: 'success',
      text: `${key} ok`,
      structured: undefined,
      sessionCostUsd: 0,
      turns: 3,
      isError: false,
      errorKind: null,
      ...partial,
    };
  }
  keys() {
    return this.calls.map((c) => `${c.role}:${c.purpose}`);
  }
  find(key: string) {
    return this.calls.filter((c) => `${c.role}:${c.purpose}` === key);
  }
}

function deps(runner: AgentRunner, hubs: FakeHubs, testResults: boolean[] = [true], cfg = config()) {
  let i = 0;
  return {
    config: cfg,
    runner,
    hubs: hubs.get,
    store: new StateStore(join(root, 'state')),
    budget: new Budget(join(root, 'state'), cfg.budget),
    tasks: new FileTaskStore(join(root, 'tasks')),
    tasksDir: join(root, 'tasks'),
    push: false,
    log: () => {},
    controlPollMs: 20,
    now: () => Date.parse('2026-09-30T12:00:00Z'),
    run: async (cmd: string, cwd: string) => {
      if (cmd === 'fake-test') {
        const passed = testResults[Math.min(i++, testResults.length - 1)];
        return { code: passed ? 0 : 1, stdout: passed ? '' : 'FAIL src/worker/cost.test.ts > soma', stderr: '', timedOut: false, durationMs: 1 };
      }
      // Real git for the diff stat and the commit list the task doc records.
      if (cmd.startsWith('git ')) return exec(cmd, { cwd, timeoutMs: 60_000 });
      return { code: 0, stdout: cmd.startsWith('graphify query') ? 'AgentView -> useAgent' : '', stderr: '', timedOut: false, durationMs: 1 };
    },
  };
}

describe('git helpers', () => {
  it('creates a worktree on its own branch, counts commits, and removes it keeping the branch', async () => {
    const wt = await createWorktree(repo, 'T-009', 'agent/T-009-x', 'master');
    expect(await isClean(wt)).toBe(true);
    writeFileSync(join(wt, 'a.txt'), 'a');
    await sh('git add -A && git commit -q -m "feature: a"', wt);
    expect(await commitsAhead(wt, 'master')).toBe(1);
    expect(await createWorktree(repo, 'T-009', 'agent/T-009-x', 'master')).toBe(wt);
    await removeWorktree(repo, wt);
    expect(existsSync(wt)).toBe(false);
    expect(await sh('git branch --list agent/T-009-x', repo)).toContain('agent/T-009-x');
  });
});

describe('a small task of one area', () => {
  it('goes Tasks → the specialist on Sonnet → its own fresh review → Documentation, without the Tech-lead', async () => {
    const hubs = new FakeHubs();
    const runner = new FakeRunner();
    const outcome = await runTask(task(), deps(runner, hubs));

    expect(outcome).toMatchObject({ phase: 'done', pr: null });
    expect(runner.keys()).toEqual(['tasks:refine', 'front-end:implement', 'front-end:review', 'documentation:document']);
    const [refine, implement, review] = runner.calls;
    expect(refine.model).toBe('claude-sonnet-5-5');
    expect(implement.model).toBe('claude-sonnet-5-5'); // complexity 2
    expect(implement.prompt).toContain('teste cobre o custo');
    expect(implement.prompt).toContain('AgentView -> useAgent'); // the graph dossier
    expect(review.resume).toBeUndefined(); // a fresh session, not the implementer's
    expect(review.prompt).toContain('Review, as the front-end specialist');

    const file = readTask(join(root, 'tasks', 'T-001-custo.md'));
    expect(file.meta).toMatchObject({ status: 'done', areas: ['front-end'], criteria: ['teste cobre o custo'], complexity: 2 });
    expect(file.meta.cost_usd).toBeCloseTo(0.05 + 1.0 + 0.2 + 0.1);

    expect(hubs.summary()).toEqual({
      team: ['T-001#1'],
      'team-tasks': ['T-001#1:refine:0'],
      'team-front-end': ['T-001#1:implement:0', 'T-001#1:review:0'],
      'team-docs': ['T-001#1:document:0'],
    });
  });

  it('writes the task doc into the workspace, with the facts from the orchestrator', async () => {
    const outcome = await runTask(task(), deps(new FakeRunner(), new FakeHubs()));
    const doc = 'doc' in outcome ? outcome.doc : null;
    expect(doc).toBe(join(root, 'ws', 'equipe', 'show-today-cost', 'index.md'));
    const text = readFileSync(doc!, 'utf8');
    // An all-digit hash is quoted, or YAML would read a number and the site's schema would reject it.
    expect(text).toMatch(/refs:\n {2}task: T-001\n {2}commits:\n {4}- "?[0-9a-f]{7}"?\n/);
    expect(text).toContain('## Problema\n\nFaltava o custo.');
    expect(text).toContain('refining → context');
    expect(text).toContain('Entregue pela equipe Aetherius');
  });

  it('skips the Tasks sub-agent when the task is already refined', async () => {
    const runner = new FakeRunner();
    await runTask(task({ areas: ['front-end'], criteria: ['o meu criterio'], complexity: 1 }), deps(runner, new FakeHubs()));
    expect(runner.keys()[0]).toBe('front-end:implement');
    expect(runner.calls[0].prompt).toContain('o meu criterio');
  });
});

describe('a task across areas', () => {
  const twoAreas = () => ({ structured: refinement({ areas: ['front-end', 'back-end'], complexity: 3 }), sessionCostUsd: 0.05 });

  it('is planned by the Tech-lead, built in its order, and reviewed area by area', async () => {
    const hubs = new FakeHubs();
    const runner = new FakeRunner({ 'tasks:refine': twoAreas });
    const outcome = await runTask(task(), deps(runner, hubs));

    expect(outcome.phase).toBe('done');
    expect(runner.keys()).toEqual([
      'tasks:refine',
      'tech-lead:plan',
      'back-end:implement',
      'front-end:implement',
      'back-end:review',
      'front-end:review',
      'documentation:document',
    ]);
    expect(runner.find('tech-lead:plan')[0].model).toBe('claude-fable-5-1');
    const front = runner.find('front-end:implement')[0];
    expect(front.model).toBe('claude-opus-5-5');
    expect(front.prompt).toContain('Your steps (front-end):\n1. cabecalho mostra o custo');
    expect(front.prompt).toContain('GET /api/cost → { usd: number }');
    expect(hubs.get('team-back-end').runs()).toEqual(['T-001#1:implement:0', 'T-001#1:review:0']);
  });

  it('confines each specialist to its area: the front-end cannot edit the worker', async () => {
    const runner = new FakeRunner({ 'tasks:refine': twoAreas });
    await runTask(task(), deps(runner, new FakeHubs()));
    const front = runner.find('front-end:implement')[0];
    const opts = { signal: new AbortController().signal, toolUseID: 't', requestId: 'r' } as Parameters<AgentRequest['canUseTool']>[2];
    expect(await front.canUseTool('Edit', { file_path: join(front.cwd, 'src/web/App.tsx') }, opts)).toMatchObject({ behavior: 'allow' });
    expect(await front.canUseTool('Edit', { file_path: join(front.cwd, 'src/worker/index.ts') }, opts)).toMatchObject({
      behavior: 'deny',
      message: expect.stringContaining('fora da area front-end'),
    });
  });

  it('sends a failing check to the area that owns it, resuming that specialist and counting only new spend', async () => {
    const runner = new FakeRunner({ 'tasks:refine': twoAreas });
    // The failure names src/worker/cost.test.ts: the back-end's.
    const outcome = await runTask(task(), deps(runner, new FakeHubs(), [false, false, true]));

    expect(outcome.phase).toBe('done');
    const fixes = runner.calls.filter((c) => c.purpose === 'fix');
    expect(fixes.map((c) => c.role)).toEqual(['back-end']);
    expect(fixes[0].resume).toBe('back-end-session');
    expect(fixes[0].prompt).toContain('FAIL src/worker/cost.test.ts');
    // back-end session: 1.0 then cumulative 2.0 → 1.0 new; front-end 1.0; plan 0.5; refine 0.05; reviews 0.4; docs 0.1
    expect(readTask(join(root, 'tasks', 'T-001-custo.md')).meta.cost_usd).toBeCloseTo(0.05 + 0.5 + 1.0 + 1.0 + 1.0 + 0.4 + 0.1);
  });

  it('gives a severe finding back to the specialist that raised it, with only its findings', async () => {
    const severe = { summary: 'bug', findings: [{ file: 'src/web/change.ts', line: 1, severity: 4, title: 'custo errado', scenario: 'x' }] };
    const runner = new FakeRunner({
      'tasks:refine': twoAreas,
      'front-end:review': (_r, n) => ({ structured: n <= 2 ? severe : noFindings }),
    });
    const outcome = await runTask(task(), deps(runner, new FakeHubs()));
    expect(outcome.phase).toBe('done');
    const fixes = runner.calls.filter((c) => c.purpose === 'fix');
    expect(fixes.map((c) => c.role)).toEqual(['front-end']);
    expect(fixes[0].prompt).toContain('custo errado');
    expect(fixes[0].resume).toBe('front-end-session');
  });

  it('asks the Tech-lead only in the grey zone, and routes its fix to the area of the moderate findings', async () => {
    const moderate = { summary: 'quase', findings: [{ file: 'src/worker/a.ts', line: 2, severity: 3, title: 'sem teste de borda', scenario: 'zero' }] };
    const runner = new FakeRunner({
      'tasks:refine': twoAreas,
      'back-end:review': (_r, n) => ({ structured: n <= 2 ? moderate : noFindings }),
      'tech-lead:decide': () => ({ structured: { decision: 'fix', reason: 'cubra o zero' } }),
    });
    const outcome = await runTask(task(), deps(runner, new FakeHubs()));
    expect(outcome.phase).toBe('done');
    expect(runner.find('tech-lead:decide')[0].model).toBe('claude-fable-5-1');
    const fix = runner.calls.find((c) => c.purpose === 'fix')!;
    expect(fix.role).toBe('back-end');
    expect(fix.prompt).toContain('cubra o zero');
  });
});

describe('the Tasks sub-agent', () => {
  it('blocks a vague demand with its question, before any specialist is paid', async () => {
    const runner = new FakeRunner({ 'tasks:refine': () => ({ structured: refinement({ ready: false, question: 'Em qual tela?' }) }) });
    const outcome = await runTask(task(), deps(runner, new FakeHubs()));
    expect(outcome).toEqual({ phase: 'blocked', reason: 'Tasks pergunta: Em qual tela?' });
    expect(runner.keys()).toEqual(['tasks:refine']);
    expect(readTask(join(root, 'tasks', 'T-001-custo.md')).meta.blocked_reason).toBe('Tasks pergunta: Em qual tela?');
  });

  it('splits a large demand into child tasks and closes the parent', async () => {
    const item = (title: string, areas: string[]) => ({ title, brief: `faça ${title}`, areas, complexity: 2, acceptance_criteria: [`${title} testado`] });
    const runner = new FakeRunner({
      'tasks:refine': () => ({ structured: refinement({ split: [item('Rota de custo', ['back-end']), item('Tela de custo', ['front-end'])] }) }),
    });
    const outcome = await runTask(task(), deps(runner, new FakeHubs()));
    expect(outcome).toEqual({ phase: 'split', children: ['T-002', 'T-003'] });
    expect(readTask(join(root, 'tasks', 'T-001-custo.md')).meta.status).toBe('split');
    const children = listTasks(join(root, 'tasks')).filter((t) => t.meta.parent === 'T-001');
    expect(children.map((c) => [c.meta.id, c.meta.areas, c.meta.status])).toEqual([
      ['T-002', ['back-end'], 'backlog'],
      ['T-003', ['front-end'], 'backlog'],
    ]);
    expect(readdirSync(join(repo, '.worktrees'))).toEqual([]);
  });
});

describe('switches', () => {
  const twoAreas = () => ({ structured: refinement({ areas: ['front-end', 'back-end'], complexity: 3 }) });

  it('waits for a paused specialist, and resumes with it without redoing the others', async () => {
    const hubs = new FakeHubs();
    hubs.get('team-front-end').state = 'paused';
    const t = task();
    const first = new FakeRunner({ 'tasks:refine': twoAreas });
    const paused = await runTask(t, deps(first, hubs));
    expect(paused).toEqual({ phase: 'implementing', paused: true, reason: 'Front-end pausado' });
    expect(first.keys()).toEqual(['tasks:refine', 'tech-lead:plan', 'back-end:implement']);

    hubs.get('team-front-end').state = 'online';
    const second = new FakeRunner();
    const outcome = await runTask(readTask(t.path), deps(second, hubs));
    expect(outcome.phase).toBe('done');
    expect(second.keys()[0]).toBe('front-end:implement'); // the back-end is not asked again
  });

  it('blocks when a needed specialist is off', async () => {
    const hubs = new FakeHubs();
    hubs.get('team-back-end').state = 'off';
    const outcome = await runTask(task(), deps(new FakeRunner({ 'tasks:refine': twoAreas }), hubs));
    expect(outcome).toEqual({ phase: 'blocked', reason: 'Back-end desligado' });
  });

  it('does not start while the Tech-lead is paused', async () => {
    const hubs = new FakeHubs();
    hubs.get('team').state = 'paused';
    const runner = new FakeRunner();
    expect(await runTask(task(), deps(runner, hubs))).toMatchObject({ phase: 'backlog', paused: true, reason: 'Tech-lead pausado' });
    expect(runner.calls).toHaveLength(0);
  });

  it('aborts a running specialist switched off in the hub', async () => {
    const hubs = new FakeHubs();
    const runner = new FakeRunner({
      'front-end:implement': (req) =>
        new Promise((resolve) => {
          hubs.get('team-front-end').state = 'off';
          req.signal.addEventListener('abort', () => resolve({ subtype: 'error_during_execution', sessionCostUsd: 0.3 }));
        }),
    });
    const outcome = await runTask(task(), deps(runner, hubs));
    expect(outcome).toEqual({ phase: 'blocked', reason: 'Front-end desligado durante a execucao' });
  });
});

describe('what the files say, not the tools', () => {
  const twoAreas = () => ({ structured: refinement({ areas: ['front-end', 'back-end'], complexity: 3 }), sessionCostUsd: 0.05 });
  const opts = { signal: new AbortController().signal, toolUseID: 't', requestId: 'r' } as Parameters<AgentRequest['canUseTool']>[2];

  it('blocks a specialist that changed another area by any means, keeping the worktree to inspect', async () => {
    const runner = new FakeRunner({
      'front-end:implement': async (req, n) => {
        // What a script or a test could do behind the tools' backs.
        writeFileSync(join(req.cwd, 'src/worker/index.ts'), 'export const api = 2;\n');
        return commitInArea(req, n);
      },
    });
    const outcome = await runTask(task(), deps(runner, new FakeHubs()));
    expect(outcome).toEqual({ phase: 'blocked', reason: 'Front-end alterou arquivos fora do permitido: src/worker/index.ts' });
    expect(runner.keys()).toEqual(['tasks:refine', 'front-end:implement']);
    expect(existsSync(join(repo, '.worktrees', 'T-001'))).toBe(true);
  });

  it('commits what a specialist left uncommitted in its name, so the next agent starts clean', async () => {
    const runner = new FakeRunner({
      'front-end:implement': (req) => {
        writeFileSync(join(req.cwd, 'src/web/Cost.tsx'), 'export const Cost = 1;\n');
        return { sessionId: 'front-end-session', sessionCostUsd: 1 };
      },
    });
    expect((await runTask(task(), deps(runner, new FakeHubs()))).phase).toBe('done');
    expect(await sh('git log --format=%s master..agent/T-001-mostrar-custo', repo)).toContain('chore: include uncommitted changes from front-end');
  });

  it('charges what streamed when the SDK dies on an abort without a result', async () => {
    const hubs = new FakeHubs();
    const runner = new FakeRunner({
      'front-end:implement': (req) =>
        new Promise<Partial<AgentResult>>((_resolve, reject) => {
          req.onMessage({ type: 'assistant', message: { id: 'm1', model: 'claude-sonnet-5-5', usage: { input_tokens: 100_000, output_tokens: 10_000 } } });
          hubs.get('team-front-end').state = 'off';
          req.signal.addEventListener('abort', () => reject(new Error('Operation aborted')));
        }),
    });
    const outcome = await runTask(task(), deps(runner, hubs));
    expect(outcome).toEqual({ phase: 'blocked', reason: 'Front-end desligado durante a execucao' });
    // sonnet: 100k × 2 + 10k × 10 = US$ 0.30, after the Tasks refinement's 0.05
    expect(readTask(join(root, 'tasks', 'T-001-custo.md')).meta.cost_usd).toBeCloseTo(0.35);
    expect(hubs.get('team-front-end').sends.at(-1)!.run).toMatchObject({ status: 'failed', addUsage: { costUsd: expect.closeTo(0.3) } });
  });

  it("records the cache hit rate in the specialist's run", async () => {
    const hubs = new FakeHubs();
    const runner = new FakeRunner({
      'front-end:implement': (req) => {
        req.onMessage({ type: 'assistant', message: { id: 'm1', model: 'claude-sonnet-5-5', usage: { input_tokens: 100, cache_creation_input_tokens: 100, cache_read_input_tokens: 800 } } });
        writeFileSync(join(req.cwd, 'src/web/Cost.tsx'), 'export const Cost = 1;\n');
        return { sessionId: 'front-end-session', sessionCostUsd: 1 };
      },
    });
    expect((await runTask(task(), deps(runner, hubs))).phase).toBe('done');
    const messages = hubs.get('team-front-end').sends.flatMap((s) => s.events.map((e) => e.message));
    expect(messages).toContain('Cache: 80.0% de acerto (800 lidos, 100 criados)');
  });

  it('hands a change refused in another area to its owner, whose own session resumes with the request', async () => {
    const runner = new FakeRunner({
      'tasks:refine': twoAreas,
      'front-end:implement': async (req, n) => {
        expect(await req.canUseTool('Edit', { file_path: join(req.cwd, 'src/worker/index.ts') }, opts)).toMatchObject({ behavior: 'deny' });
        return { ...(await commitInArea(req, n)), text: 'Preciso que src/worker/index.ts exporte o custo do dia.' };
      },
      'back-end:request': commitInArea,
    });
    expect((await runTask(task(), deps(runner, new FakeHubs()))).phase).toBe('done');
    expect(runner.keys()).toEqual([
      'tasks:refine',
      'tech-lead:plan',
      'back-end:implement',
      'front-end:implement',
      'back-end:request',
      'back-end:review',
      'front-end:review',
      'documentation:document',
    ]);
    const request = runner.find('back-end:request')[0];
    expect(request.resume).toBe('back-end-session');
    expect(request.prompt).toContain('`src/worker/index.ts`');
    expect(request.prompt).toContain('exporte o custo do dia');
  });

  it("sends a finding in another area's file to that file's owner", async () => {
    const crossArea = { summary: 'quebra', findings: [{ file: 'src/worker/index.ts', line: 1, severity: 4, title: 'rota nao devolve o custo', scenario: 'x' }] };
    const runner = new FakeRunner({
      'tasks:refine': twoAreas,
      'front-end:review': (_r, n) => ({ structured: n <= 2 ? crossArea : noFindings }),
    });
    expect((await runTask(task(), deps(runner, new FakeHubs()))).phase).toBe('done');
    const fixes = runner.calls.filter((c) => c.purpose === 'fix');
    expect(fixes.map((c) => c.role)).toEqual(['back-end']);
    expect(fixes[0].resume).toBe('back-end-session');
    expect(fixes[0].prompt).toContain('rota nao devolve o custo');
  });

  it('keeps the reviews already paid for when a reviewer is paused, and asks only the missing one', async () => {
    const hubs = new FakeHubs();
    const t = task();
    const first = new FakeRunner({
      'tasks:refine': twoAreas,
      'front-end:implement': async (req, n) => {
        const r = await commitInArea(req, n);
        hubs.get('team-front-end').state = 'paused'; // switched off right after it implemented
        return r;
      },
    });
    expect(await runTask(t, deps(first, hubs))).toEqual({ phase: 'reviewing', paused: true, reason: 'Front-end pausado' });
    expect(first.keys().at(-1)).toBe('back-end:review');

    hubs.get('team-front-end').state = 'online';
    const second = new FakeRunner();
    expect((await runTask(readTask(t.path), deps(second, hubs))).phase).toBe('done');
    expect(second.keys()).toEqual(['front-end:review', 'documentation:document']);
  });

  it('leaves a finished task alone when asked to run it again', async () => {
    const t = task({ status: 'done', pr: 'https://github.com/x/y/pull/1' });
    const runner = new FakeRunner();
    expect(await runTask(t, deps(runner, new FakeHubs()))).toEqual({ phase: 'done', pr: 'https://github.com/x/y/pull/1', doc: null });
    expect(runner.calls).toHaveLength(0);
    expect(readTask(t.path).meta.status).toBe('done');
  });

  it('files the task doc under an existing feature folder even when the sub-agent invents one', async () => {
    const runner = new FakeRunner({
      'documentation:document': () => ({ structured: { ...docRecord, slug: 'Show Today Cost', funcionalidade: 'Nova', type: 'docs' } }),
    });
    const outcome = await runTask(task(), deps(runner, new FakeHubs()));
    expect('doc' in outcome && outcome.doc).toBe(join(root, 'ws', 'geral', 'show-today-cost', 'index.md'));
    expect(existsSync(join(root, 'ws', 'Nova'))).toBe(false);
  });
});

/** A design kit that returns what each round is scripted to measure. */
class FakeKit implements DesignKit {
  calls = { prepare: 0, check: 0 };
  bundle: DesignBundle = {
    source: 'claude-design',
    frames: [{ name: 'desktop', width: 1440, height: 900, scale: 1, reference: '.design/reference/desktop.png' }],
    spec: '.design/spec.md',
    assets: ['.design/assets/logo.svg'],
    sourceDir: '.design/source',
  };
  constructor(
    private readonly mismatches: number[],
    private readonly prepareError?: string,
  ) {}
  async prepare({ worktree }: { worktree: string }) {
    this.calls.prepare++;
    if (this.prepareError) throw new Error(this.prepareError);
    // As the real kit does: the reference lands in the gitignored `.design/`.
    prepareDesignDir(worktree);
    writeFileSync(join(worktree, this.bundle.frames[0].reference), 'reference-png');
    return this.bundle;
  }
  async check() {
    const mismatch = this.mismatches[Math.min(this.calls.check++, this.mismatches.length - 1)];
    const ok = mismatch <= 0.005;
    const regions = ok ? [] : [{ x: 0, y: 0, width: 320, height: 64, pixels: 9000, share: 0.44 }];
    const images = { actual: '.design/check/desktop-actual.png', diff: '.design/check/desktop-diff.png', crops: [] };
    const size = { width: 1440, height: 900 };
    return { ok, maxMismatch: 0.005, frames: [{ name: 'desktop', ok, mismatch, reference: size, actual: size, regions, images, error: null }] };
  }
}

describe('a task with a design', () => {
  const withPreview = () => {
    const cfg = config();
    cfg.projects.demo.preview = { command: 'fake-preview {port}', readyTimeoutMs: 1000 };
    return cfg;
  };
  const designTask = () => task({ design: ['G:/designs/home.zip'] });

  it('gets its bundle first, puts the Front-end on Opus, fixes on the measured difference and reviews with the images', async () => {
    const kit = new FakeKit([0.08, 0.003]);
    const runner = new FakeRunner();
    const outcome = await runTask(designTask(), { ...deps(runner, new FakeHubs(), [true], withPreview()), design: kit });

    expect(outcome.phase).toBe('done');
    expect(runner.keys()).toEqual(['tasks:refine', 'front-end:implement', 'front-end:fix', 'front-end:review', 'documentation:document']);
    const [, implement, fix, review] = runner.calls;
    expect(implement.model).toBe('claude-opus-5-5'); // complexity 2 would be Sonnet; a design is not
    expect(implement.prompt).toContain('Design: implement it exactly, pixel for pixel');
    expect(implement.prompt).toContain('`.design/preview/desktop.html`');
    expect(fix.resume).toBe('front-end-session');
    expect(fix.prompt).toContain('desktop: reprovado · 8.00% diferente (limite 0.50%)');
    expect(review.prompt).toContain('Fidelity to the design');
    expect(kit.calls).toEqual({ prepare: 1, check: 2 });
    const doc = readFileSync('doc' in outcome ? outcome.doc! : '', 'utf8');
    expect(doc).toContain('design ok (desktop 0.30% (limite 0.50%))');
    expect(new StateStore(join(root, 'state')).load('T-001').history.map((h) => h.to)).toContain('designing');
  });

  it('has its own, larger cap and twice the turns: a screen takes more than a function', async () => {
    const pricey = async (req: AgentRequest, n: number) => ({ ...(await commitInArea(req, n)), sessionCostUsd: 12 }); // over budget.perTaskUsd (10)
    const runner = new FakeRunner({ 'front-end:implement': pricey });
    const outcome = await runTask(designTask(), { ...deps(runner, new FakeHubs(), [true], withPreview()), design: new FakeKit([0.003]) });
    expect(outcome.phase).toBe('done'); // within visual.perTaskUsd (30)
    expect(runner.find('front-end:implement')[0].maxTurns).toBe(rawConfig.maxTurns.implement * 2);

    rmSync(join(root, 'state', 'T-001.json'));
    const plain = new FakeRunner({ 'front-end:implement': pricey });
    writeTask({ ...readTask(join(root, 'tasks', 'T-001-custo.md')), meta: TaskMeta.parse({ id: 'T-001', title: 'Outra coisa', project: 'demo' }) });
    expect(await runTask(readTask(join(root, 'tasks', 'T-001-custo.md')), deps(plain, new FakeHubs()))).toEqual({
      phase: 'blocked',
      reason: 'teto da tarefa atingido (US$ 10)',
    });
  });

  it('gives a design more rounds while it keeps closing in', async () => {
    const kit = new FakeKit([0.1, 0.085, 0.07, 0.06, 0.004]);
    const runner = new FakeRunner();
    expect((await runTask(designTask(), { ...deps(runner, new FakeHubs(), [true], withPreview()), design: kit })).phase).toBe('done');
    expect(runner.find('front-end:fix')).toHaveLength(4); // beyond the 3 rounds a task without a design gets
  });

  it('blocks when a round does not bring the design any closer', async () => {
    const kit = new FakeKit([0.08, 0.079]);
    const outcome = await runTask(designTask(), { ...deps(new FakeRunner(), new FakeHubs(), [true], withPreview()), design: kit });
    expect(outcome).toEqual({ phase: 'blocked', reason: 'a ultima correcao nao melhorou testes, achados graves nem a fidelidade ao design' });
  });

  it('blocks before any specialist is paid when the project has no preview to check it on', async () => {
    const runner = new FakeRunner();
    const outcome = await runTask(designTask(), { ...deps(runner, new FakeHubs()), design: new FakeKit([0]) });
    expect(outcome).toEqual({ phase: 'blocked', reason: 'o projeto demo nao tem preview configurado para a checagem visual (preview.command)' });
    expect(runner.keys()).toEqual(['tasks:refine']);
  });

  it('blocks with the reason when the design cannot be read', async () => {
    const kit = new FakeKit([0], 'o token do Figma nao tem acesso a este arquivo');
    const outcome = await runTask(designTask(), { ...deps(new FakeRunner(), new FakeHubs(), [true], withPreview()), design: kit });
    expect(outcome).toEqual({ phase: 'blocked', reason: 'design: o token do Figma nao tem acesso a este arquivo' });
  });

  const opts = { signal: new AbortController().signal, toolUseID: 't', requestId: 'r' } as Parameters<AgentRequest['canUseTool']>[2];
  const edit = (req: AgentRequest, path: string) => req.canUseTool('Write', { file_path: join(req.cwd, path) }, opts);

  it('lets the Front-end write its harnesses, and nothing else in .design', async () => {
    const runner = new FakeRunner();
    await runTask(designTask(), { ...deps(runner, new FakeHubs(), [true], withPreview()), design: new FakeKit([0.003]) });
    const front = runner.find('front-end:implement')[0];
    expect(front.prompt.replace(/\s+/g, ' ')).toContain('`.design/preview/` is the only part of `.design/` you may write');
    for (const allowed of ['.design/preview/desktop.html', '.design/preview/desktop.tsx', 'src/web/App.tsx']) {
      expect(await edit(front, allowed)).toMatchObject({ behavior: 'allow' });
    }
    for (const denied of ['.design/reference/desktop.png', '.design/spec.md', '.design/source/index.html']) {
      expect(await edit(front, denied)).toMatchObject({ behavior: 'deny', message: expect.stringContaining('fora da area front-end') });
    }
  });

  it('keeps .design/preview closed to a task without a design', async () => {
    const runner = new FakeRunner();
    await runTask(task(), deps(runner, new FakeHubs()));
    expect(await edit(runner.find('front-end:implement')[0], '.design/preview/desktop.html')).toMatchObject({ behavior: 'deny' });
  });

  it('blocks when a reference changes: the target of the pixel check must not move', async () => {
    const kit = new FakeKit([0.003]);
    const snapshot = async (req: AgentRequest, n: number) => {
      // A test script "updating the snapshot": the audit cannot see it, `.design/` is gitignored.
      writeFileSync(join(req.cwd, '.design/reference/desktop.png'), 'my-own-screenshot');
      return commitInArea(req, n);
    };
    const runner = new FakeRunner({ 'front-end:implement': snapshot });
    const outcome = await runTask(designTask(), { ...deps(runner, new FakeHubs(), [true], withPreview()), design: kit });
    expect(outcome).toEqual({ phase: 'blocked', reason: 'referencia do design alterada ou sem hash: desktop; ninguem pode mexer em .design/reference' });
    expect(kit.calls.check).toBe(0);
  });

  it('pins the references of a task that went through the intake before they were pinned', async () => {
    const hubs = new FakeHubs();
    const t = designTask();
    const kit = new FakeKit([0.08, 0.003]);
    hubs.get('team-front-end').state = 'paused';
    const withRefine = { ...deps(new FakeRunner(), hubs, [true], withPreview()), design: kit };
    expect(await runTask(t, withRefine)).toMatchObject({ paused: true, reason: 'Front-end pausado' });

    // The state as an older version left it: the bundle, without hashes.
    const store = new StateStore(join(root, 'state'));
    const saved = store.load('T-001');
    store.save({ ...saved, design: { ...saved.design!, frames: saved.design!.frames.map((f) => ({ ...f, sha256: undefined })) } });

    hubs.get('team-front-end').state = 'online';
    let pinnedWhenWorkStarted: string | undefined;
    const runner = new FakeRunner({
      'front-end:implement': async (req, n) => {
        pinnedWhenWorkStarted = store.load('T-001').design?.frames[0].sha256;
        return commitInArea(req, n);
      },
    });
    expect((await runTask(readTask(t.path), { ...deps(runner, hubs, [true], withPreview()), design: kit })).phase).toBe('done');
    expect(pinnedWhenWorkStarted).toMatch(/^[0-9a-f]{64}$/);
  });

  it('keeps the rest of .design closed in the fix rounds too, whatever the path says', async () => {
    const runner = new FakeRunner();
    await runTask(designTask(), { ...deps(runner, new FakeHubs(), [true], withPreview()), design: new FakeKit([0.08, 0.003]) });
    const fix = runner.find('front-end:fix')[0];
    expect(await edit(fix, '.design/preview/desktop.html')).toMatchObject({ behavior: 'allow' });
    expect(await edit(fix, '.design/preview/../reference/desktop.png')).toMatchObject({ behavior: 'deny' });
  });

  it('blocks when a reference is deleted, and counts one never pinned as moved', async () => {
    const runner = new FakeRunner({
      'front-end:implement': async (req, n) => {
        rmSync(join(req.cwd, '.design/reference/desktop.png'));
        return commitInArea(req, n);
      },
    });
    const outcome = await runTask(designTask(), { ...deps(runner, new FakeHubs(), [true], withPreview()), design: new FakeKit([0.003]) });
    expect(outcome).toEqual({ phase: 'blocked', reason: 'referencia do design alterada ou sem hash: desktop; ninguem pode mexer em .design/reference' });

    const dir = mkdtempSync(join(tmpdir(), 'team-pin-'));
    try {
      const { bundle } = new FakeKit([0]);
      prepareDesignDir(dir);
      writeFileSync(join(dir, '.design/reference/desktop.png'), 'reference-png');
      expect(movedReferences(bundle, dir)).toEqual(['desktop']);
      const pinned = pinReferences(bundle, dir);
      expect(movedReferences(pinned, dir)).toEqual([]);
      writeFileSync(join(dir, '.design/reference/desktop.png'), 'my-own-screenshot');
      expect(movedReferences(pinned, dir)).toEqual(['desktop']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('a screen whose difference the Caique accepts', () => {
    const reason = 'a arvore depende de dados que a API ainda nao tem';
    const blockedOnDesign = async (kit: FakeKit) => {
      const t = designTask();
      const outcome = await runTask(t, { ...deps(new FakeRunner(), new FakeHubs(), [true], withPreview()), design: kit });
      expect(outcome).toEqual({ phase: 'blocked', reason: 'a ultima correcao nao melhorou testes, achados graves nem a fidelidade ao design' });
      return t;
    };
    const accept = () =>
      acceptDesignScreen({ store: new StateStore(join(root, 'state')), tasks: new FileTaskStore(join(root, 'tasks')), id: 'T-001', screen: 'desktop', reason });

    it('passes the check within what was accepted, and the task goes on to review and delivery', async () => {
      const kit = new FakeKit([0.0812, 0.0812]);
      const t = await blockedOnDesign(kit);
      const { accepted, note } = await accept();
      expect(accepted).toEqual({ maxMismatch: 0.082, reason });
      expect(note).toBe(`Caique aceitou desktop ate 8.20%: ${reason}`);
      expect(readTask(t.path).meta.status).toBe('in_progress');

      const runner = new FakeRunner();
      const outcome = await runTask(readTask(t.path), { ...deps(runner, new FakeHubs(), [true], withPreview()), design: kit });
      expect(outcome.phase).toBe('done');
      expect(runner.keys()).toEqual(['front-end:review', 'documentation:document']);
      const review = runner.find('front-end:review')[0].prompt;
      expect(review).toContain('desktop: aceito pelo Caique ate 8.20% · 8.12% diferente');
      expect(review).toContain(`motivo do aceite: ${reason}`);
    });

    it('fails a screen that gets worse than what was accepted', async () => {
      const kit = new FakeKit([0.08, 0.08, 0.2]);
      const t = await blockedOnDesign(kit);
      await accept();
      const outcome = await runTask(readTask(t.path), { ...deps(new FakeRunner(), new FakeHubs(), [true], withPreview()), design: kit });
      expect(outcome).toMatchObject({ phase: 'blocked' });
      expect(new StateStore(join(root, 'state')).load('T-001').lastVisual?.frames[0]).toMatchObject({ ok: false, mismatch: 0.2 });
    });

    it('accepts only a screen that failed the check of a blocked task', () => {
      const size = { width: 1440, height: 900 };
      const measured = (ok: boolean) => ({ ok, maxMismatch: 0.005, frames: [{ name: 'desktop', ok, mismatch: ok ? 0.001 : 0.08, reference: size, actual: size, regions: [], images: null, error: null }] });
      const blocked = { ...freshState('T-001'), phase: 'blocked' as const, design: new FakeKit([0]).bundle, lastVisual: measured(false) };
      expect(() => acceptScreen(freshState('T-001'), 'desktop', reason)).toThrow('T-001 nao esta bloqueada (esta em backlog)');
      expect(() => acceptScreen(blocked, 'mobile', reason)).toThrow('tela desconhecida: mobile (a tarefa tem desktop)');
      expect(() => acceptScreen({ ...blocked, lastVisual: measured(true) }, 'desktop', reason)).toThrow('desktop passou na ultima checagem');
      expect(acceptScreen(blocked, 'desktop', reason).state.design?.frames[0].accepted).toEqual({ maxMismatch: 0.08, reason });
    });
  });
});

describe('a task number used before', () => {
  const old = (over: Partial<TaskState>): TaskState => ({
    ...freshState('T-001'),
    phase: 'done',
    history: [{ from: 'delivering', to: 'done', reason: 'entregue', at: 1 }],
    ...over,
  });
  const waiting = { title: 'Mostrar custo', project: 'demo', status: 'backlog' };

  it("tells a task's own state from another task's", () => {
    expect(belongsTo(freshState('T-001'), waiting)).toBe(true);
    expect(belongsTo(old({ title: 'Mostrar custo', project: 'demo', phase: 'blocked' }), waiting)).toBe(true);
    expect(belongsTo(old({ title: 'Tarefa antiga', project: 'demo' }), waiting)).toBe(false);
    expect(belongsTo(old({ title: 'Mostrar custo', project: 'outro' }), waiting)).toBe(false);
    // Saved before titles were: a finished state cannot be a task still waiting in the backlog.
    expect(belongsTo(old({}), waiting)).toBe(false);
    expect(belongsTo(old({ phase: 'blocked' }), waiting)).toBe(true);
    expect(belongsTo(old({}), { ...waiting, status: 'done' })).toBe(true);
  });

  it('works a new task whose number a finished one had, keeping the old state aside', async () => {
    new StateStore(join(root, 'state')).save(old({}));
    const runner = new FakeRunner();
    const outcome = await runTask(task(), deps(runner, new FakeHubs()));
    expect(outcome.phase).toBe('done');
    expect(runner.keys()[0]).toBe('tasks:refine'); // worked, not taken as already delivered
    expect(readdirSync(join(root, 'state')).filter((f) => /^T-001\.replaced-\d+\.json$/.test(f))).toHaveLength(1);
    expect(new StateStore(join(root, 'state')).load('T-001')).toMatchObject({ title: 'Mostrar custo', project: 'demo', phase: 'done' });
  });

  it("does not take over the other task's worktree, and says what to do", async () => {
    const worktree = join(repo, '.worktrees', 'T-001');
    mkdirSync(worktree, { recursive: true });
    new StateStore(join(root, 'state')).save(old({ phase: 'blocked', title: 'Tarefa antiga', project: 'demo', worktree }));
    const t = task();
    const runner = new FakeRunner();
    const outcome = await runTask(t, deps(runner, new FakeHubs()));
    expect(outcome).toEqual({ phase: 'blocked', reason: expect.stringContaining('ainda e de outra tarefa com o numero T-001 ("Tarefa antiga")') });
    expect(runner.calls).toHaveLength(0);
    expect(readTask(t.path).meta.status).toBe('blocked');
    expect(new StateStore(join(root, 'state')).load('T-001').title).toBe('Tarefa antiga'); // nothing thrown away
  });
});

describe('the team on its own', () => {
  const add = (id: string, title: string, priority: number) =>
    writeTask({ path: join(root, 'tasks', `${id}.md`), meta: TaskMeta.parse({ id, title, project: 'demo', priority }), brief: title });

  it('works through the backlog by priority, past a blocked task, until it is empty', async () => {
    add('T-001', 'Mostrar custo', 3);
    add('T-002', 'Pergunta vaga', 1);
    add('T-003', 'Mostrar total', 2);
    const runner = new FakeRunner({
      'tasks:refine': (req) => ({ structured: req.prompt.includes('Pergunta vaga') ? refinement({ ready: false, question: 'Qual?' }) : refinement() }),
    });
    const result = await runQueue(deps(runner, new FakeHubs()));
    expect(result.ran.map((r) => [r.id, r.outcome.phase])).toEqual([
      ['T-002', 'blocked'],
      ['T-003', 'done'],
      ['T-001', 'done'],
    ]);
    expect(result.stopped).toBe('fila vazia');
  });

  it('stops at a pause, leaving the rest of the queue for later', async () => {
    add('T-001', 'Mostrar custo', 3);
    add('T-002', 'Mostrar total', 3);
    const hubs = new FakeHubs();
    hubs.get('team-front-end').state = 'paused';
    const result = await runQueue(deps(new FakeRunner(), hubs));
    expect(result.ran.map((r) => r.id)).toEqual(['T-001']);
    expect(result.stopped).toBe('T-001 pausada: Front-end pausado');
  });

  it("pauses on the day's cap instead of blocking, so the task resumes the next day", async () => {
    const t = task();
    const cfg = config({ budget: { perTaskUsd: 10, perDayUsd: 1, perRequestUsd: 2 } });
    const outcome = await runTask(t, deps(new FakeRunner(), new FakeHubs(), [true], cfg));
    expect(outcome).toMatchObject({ paused: true, reason: 'teto do dia atingido (US$ 1); retoma amanha' });
    expect(readTask(t.path).meta.status).toBe('in_progress');
  });

  it("still blocks on the task's own cap", async () => {
    const cfg = config({ budget: { perTaskUsd: 1, perDayUsd: 40, perRequestUsd: 2 } });
    expect(await runTask(task(), deps(new FakeRunner(), new FakeHubs(), [true], cfg))).toEqual({ phase: 'blocked', reason: 'teto da tarefa atingido (US$ 1)' });
  });

  it("shows every hand-off on the Tech-lead's timeline", async () => {
    const hubs = new FakeHubs();
    await runTask(task(), deps(new FakeRunner(), hubs));
    const messages = hubs.get('team').sends.flatMap((s) => s.events.map((e) => e.message));
    expect(messages.filter((m) => m.startsWith('Tech-lead →'))).toEqual([
      'Tech-lead → Tasks: refinar a demanda',
      'Tech-lead → Front-end: implementar',
      'Tech-lead → Front-end: revisar a propria area',
      'Tech-lead → Documentation: documentar',
    ]);
  });
});

describe('failures', () => {
  it('pauses at the first API refusal from outside the task, with the real reason', async () => {
    const runner = new FakeRunner({
      'tasks:refine': () => ({ text: 'Credit balance is too low', isError: true, errorKind: 'billing_error', turns: 1 }),
    });
    const outcome = await runTask(task(), deps(runner, new FakeHubs()));
    expect(outcome).toMatchObject({ phase: 'refining', paused: true, reason: expect.stringContaining('Tasks: a API recusou por falta de credito') });
    expect(runner.keys()).toEqual(['tasks:refine']);
  });

  it('waits out an API without credit where it stands, and carries on once it is back', async () => {
    const t = task();
    const broke = new FakeRunner({
      'front-end:implement': () => ({ text: 'Credit balance is too low', isError: true, errorKind: 'billing_error', turns: 1 }),
    });
    expect(await runTask(t, deps(broke, new FakeHubs()))).toEqual({
      phase: 'implementing',
      paused: true,
      reason: 'Front-end: a API recusou por falta de credito: adicione creditos no Console da Anthropic — "Credit balance is too low"',
    });

    const runner = new FakeRunner();
    expect((await runTask(readTask(t.path), deps(runner, new FakeHubs()))).phase).toBe('done');
    expect(runner.keys()[0]).toBe('front-end:implement'); // the step it stopped at, done again
  });

  it('blocks on an API error nobody knows: it would not pass on its own', async () => {
    const runner = new FakeRunner({ 'tasks:refine': () => ({ text: 'bad request', isError: true, errorKind: 'invalid_request', turns: 1 }) });
    expect(await runTask(task(), deps(runner, new FakeHubs()))).toEqual({ phase: 'blocked', reason: 'Tasks: erro da API (invalid_request) — "bad request"' });
  });

  it('resumes a blocked task where it stopped, on the Caique’s word, not from the start', async () => {
    const t = task();
    const broken = new FakeRunner({ 'front-end:implement': () => ({ text: 'bad request', isError: true, errorKind: 'invalid_request', turns: 1 }) });
    expect((await runTask(t, deps(broken, new FakeHubs()))).phase).toBe('blocked');

    const store = new StateStore(join(root, 'state'));
    const tasks = new FileTaskStore(join(root, 'tasks'));
    const { state, note } = await resumeTask({ store, tasks, id: 'T-001' });
    expect(state.phase).toBe('implementing');
    expect(note).toBe('Caique retomou a tarefa em implementing (estava bloqueada: Front-end: erro da API (invalid_request) — "bad request")');
    expect(readTask(t.path).meta.status).toBe('in_progress');

    const runner = new FakeRunner();
    expect((await runTask(readTask(t.path), deps(runner, new FakeHubs()))).phase).toBe('done');
    expect(runner.keys()[0]).toBe('front-end:implement');
    await expect(resumeTask({ store, tasks, id: 'T-001' })).rejects.toThrow('T-001 nao esta bloqueada (esta em done)');
  });

  it('stops when no specialist changed anything, before paying reviewers', async () => {
    const runner = new FakeRunner({ 'front-end:implement': () => ({ text: 'Nada a fazer.' }) });
    const outcome = await runTask(task(), deps(runner, new FakeHubs()));
    expect(outcome).toEqual({ phase: 'blocked', reason: 'nenhum especialista mudou nada' });
    expect(runner.keys()).toEqual(['tasks:refine', 'front-end:implement']);
  });

  it('blocks when a fix round changes nothing, keeping the worktree to inspect', async () => {
    const outcome = await runTask(task(), deps(new FakeRunner(), new FakeHubs(), [false]));
    expect(outcome).toEqual({ phase: 'blocked', reason: expect.stringContaining('nao melhorou') });
    expect(existsSync(join(repo, '.worktrees', 'T-001'))).toBe(true);
  });

  it('starts over with fresh sessions and loop count when a blocked task returns to the backlog', async () => {
    const t = task();
    await runTask(t, deps(new FakeRunner(), new FakeHubs(), [false]));
    writeTask({ ...readTask(t.path), meta: { ...readTask(t.path).meta, status: 'backlog' } });

    const hubs = new FakeHubs();
    const runner = new FakeRunner();
    expect((await runTask(readTask(t.path), deps(runner, hubs))).phase).toBe('done');
    expect(runner.find('front-end:implement')[0].resume).toBeUndefined();
    expect(hubs.get('team').runs()).toEqual(['T-001#2']);
  });
});

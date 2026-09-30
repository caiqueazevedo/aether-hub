import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRequest, AgentResult, AgentRunner, Role } from '../src/agents/runner.ts';
import { TeamConfig } from '../src/config.ts';
import { Budget } from '../src/infra/budget.ts';
import { exec } from '../src/infra/exec.ts';
import { commitsAhead, createWorktree, isClean, removeWorktree } from '../src/infra/git.ts';
import type { DesiredState, Hub, HubEvent, HubRun } from '../src/infra/hub.ts';
import { runTask } from '../src/pipeline/run-task.ts';
import { StateStore } from '../src/tasks/state-store.ts';
import { readTask, writeTask, type TaskFile } from '../src/tasks/task-file.ts';
import base from '../team.config.ts';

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
  mkdirSync(join(repo, '.claude'), { recursive: true });
  writeFileSync(join(repo, 'README.md'), '# repo\n');
  writeFileSync(join(repo, '.gitignore'), '.worktrees/\n');
  writeFileSync(join(repo, '.claude', 'quality.json'), JSON.stringify({ commands: { test: 'fake-test', lint: null } }));
  await sh('git init -q -b master', repo);
  await sh('git config user.email team@test && git config user.name team', repo);
  await sh('git add -A && git commit -q -m "chore: init"', repo);
  mkdirSync(join(root, 'tasks'));
  mkdirSync(join(root, 'state'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function config(overrides: Partial<TeamConfig> = {}) {
  return TeamConfig.parse({
    ...base,
    projects: { demo: { repo, base: 'master', setup: ['fake-setup'], verify: ['lint', 'test'] } },
    ...overrides,
  });
}

function task(complexity = 3): TaskFile {
  const t: TaskFile = {
    path: join(root, 'tasks', 'T-001-custo.md'),
    meta: { id: 'T-001', title: 'Mostrar custo', project: 'demo', complexity, priority: 3, status: 'backlog', branch: null, pr: null, cost_usd: 0, blocked_reason: null },
    brief: 'Mostrar o custo de hoje em `AgentView`.',
  };
  writeTask(t);
  return t;
}

class FakeHub implements Hub {
  sends: { run: HubRun; events: HubEvent[] }[] = [];
  constructor(public state: DesiredState = 'online') {}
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

type Script = (req: AgentRequest, call: number) => Promise<Partial<AgentResult>> | Partial<AgentResult>;

/** A scripted team: each role answers from its script; the dev really edits and commits in the worktree. */
class FakeRunner implements AgentRunner {
  calls: AgentRequest[] = [];
  private count: Record<string, number> = {};
  constructor(private readonly scripts: Partial<Record<Role, Script>>) {}
  async run(req: AgentRequest): Promise<AgentResult> {
    this.calls.push(req);
    const n = (this.count[req.role] = (this.count[req.role] ?? 0) + 1);
    const partial = await (this.scripts[req.role] ?? (() => ({})))(req, n);
    return { sessionId: `${req.role}-session`, subtype: 'success', text: `${req.role} ok`, structured: undefined, sessionCostUsd: 0.5, turns: 3, isError: false, errorKind: null, ...partial };
  }
}

const plan = { summary: 'Mostrar custo', steps: ['Editar AgentView'], acceptance_criteria: ['teste cobre o custo'], risks: [] };
const noFindings = { summary: 'ok', findings: [] };
const severe = { summary: 'bug', findings: [{ file: 'cost.ts', line: 1, severity: 4, title: 'custo errado', scenario: 'x' }] };

async function devCommits(req: AgentRequest, n: number) {
  // Unique content: a restarted task writes the same file names again.
  writeFileSync(join(req.cwd, `cost-${n}.ts`), `export const round = ${n}; // ${crypto.randomUUID()}\n`);
  await sh(`git add -A && git commit -q -m "feature: cost round ${n}"`, req.cwd);
  // The SDK reports a resumed session's cumulative cost.
  return { sessionId: 'dev-session', sessionCostUsd: 1.0 * n };
}

function deps(runner: AgentRunner, hub: Hub, testResults: boolean[] = [true], cfg = config()) {
  let i = 0;
  return {
    config: cfg,
    runner,
    hub,
    store: new StateStore(join(root, 'state')),
    budget: new Budget(join(root, 'state'), cfg.budget),
    tasksDir: join(root, 'tasks'),
    push: false,
    log: () => {},
    controlPollMs: 20,
    run: async (cmd: string) => {
      if (cmd === 'fake-test') {
        const passed = testResults[Math.min(i++, testResults.length - 1)];
        return { code: passed ? 0 : 1, stdout: passed ? '' : 'FAIL cost.test.ts', stderr: '', timedOut: false, durationMs: 1 };
      }
      return { code: 0, stdout: cmd.startsWith('graphify query') ? 'AgentView -> useAgent' : '', stderr: '', timedOut: false, durationMs: 1 };
    },
  };
}

describe('git helpers', () => {
  it('creates a worktree on its own branch, counts commits, and removes it keeping the branch', async () => {
    const wt = await createWorktree(repo, 'T-009', 'agent/T-009-x', 'master');
    expect(await isClean(wt)).toBe(true);
    writeFileSync(join(wt, 'a.txt'), 'a');
    expect(await isClean(wt)).toBe(false);
    await sh('git add -A && git commit -q -m "feature: a"', wt);
    expect(await commitsAhead(wt, 'master')).toBe(1);
    expect(await createWorktree(repo, 'T-009', 'agent/T-009-x', 'master')).toBe(wt); // reused on resume
    await removeWorktree(repo, wt);
    expect(existsSync(wt)).toBe(false);
    expect(await sh('git branch --list agent/T-009-x', repo)).toContain('agent/T-009-x');
  });
});

describe('runTask', () => {
  it('takes a task from backlog to a delivered branch', async () => {
    const hub = new FakeHub();
    const runner = new FakeRunner({ planner: () => ({ structured: plan }), dev: devCommits, reviewer: () => ({ structured: noFindings }) });
    const outcome = await runTask(task(), deps(runner, hub));

    expect(outcome).toEqual({ phase: 'done', pr: null });
    expect(runner.calls.map((c) => c.role)).toEqual(['planner', 'dev', 'reviewer']);
    expect(runner.calls[0].model).toBe('claude-opus-5-5');
    expect(runner.calls[1].prompt).toContain('AgentView -> useAgent'); // the graph dossier reached the developer
    expect(runner.calls[1].agents?.explorer.model).toBe('claude-sonnet-5-5');

    const file = readTask(join(root, 'tasks', 'T-001-custo.md'));
    expect(file.meta).toMatchObject({ status: 'done', branch: 'agent/T-001-mostrar-custo' });
    expect(file.meta.cost_usd).toBeCloseTo(2.0); // planner 0.5 + dev 1.0 + reviewer 0.5
    expect(await sh('git log --oneline master..agent/T-001-mostrar-custo', repo)).toContain('cost round 1');
    expect(existsSync(join(repo, '.worktrees', 'T-001'))).toBe(false);

    const state = JSON.parse(readFileSync(join(root, 'state', 'T-001.json'), 'utf8'));
    expect(state.history.map((h: { to: string }) => h.to)).toEqual(['preparing', 'context', 'planning', 'implementing', 'verifying', 'reviewing', 'deciding', 'delivering', 'done']);
    expect(hub.runs()).toEqual(['T-001#1', 'T-001#1:planner:0', 'T-001#1:dev:0', 'T-001#1:reviewer:0']);
  });

  it('sends red checks back to the developer, resuming the same session, and counts only new spend', async () => {
    const hub = new FakeHub();
    const runner = new FakeRunner({ planner: () => ({ structured: plan }), dev: devCommits, reviewer: () => ({ structured: noFindings }) });
    // First verification fails twice (the flaky retry), then passes.
    const outcome = await runTask(task(), deps(runner, hub, [false, false, true]));

    expect(outcome.phase).toBe('done');
    const devCalls = runner.calls.filter((c) => c.role === 'dev');
    expect(devCalls).toHaveLength(2);
    expect(devCalls[1].resume).toBe('dev-session');
    expect(devCalls[1].prompt).toContain('FAIL cost.test.ts');
    // dev: 1.0 then cumulative 2.0 → 1.0 new; + planner 0.5 + reviewer 0.5
    expect(readTask(join(root, 'tasks', 'T-001-custo.md')).meta.cost_usd).toBeCloseTo(3.0);
    expect(hub.runs()).toContain('T-001#1:dev:1');
  });

  it('sends a severe finding back for a fix and delivers once the review is clean', async () => {
    const runner = new FakeRunner({
      planner: () => ({ structured: plan }),
      dev: devCommits,
      reviewer: (_r, n) => ({ structured: n === 1 ? severe : noFindings }),
    });
    const outcome = await runTask(task(), deps(runner, new FakeHub()));
    expect(outcome.phase).toBe('done');
    expect(runner.calls.filter((c) => c.role === 'dev')[1].prompt).toContain('custo errado');
  });

  it('asks the Fable supervisor only in the grey zone, and follows its verdict', async () => {
    const moderate = { summary: 'quase', findings: [{ file: 'cost.ts', line: 2, severity: 3, title: 'sem teste de borda', scenario: 'custo zero' }] };
    const runner = new FakeRunner({
      planner: () => ({ structured: plan }),
      dev: devCommits,
      reviewer: (_r, n) => ({ structured: n === 1 ? moderate : noFindings }),
      supervisor: () => ({ structured: { decision: 'fix', reason: 'cubra o custo zero' } }),
    });
    const outcome = await runTask(task(), deps(runner, new FakeHub()));
    expect(outcome.phase).toBe('done');
    const sup = runner.calls.find((c) => c.role === 'supervisor')!;
    expect(sup.model).toBe('claude-fable-5-1');
    expect(sup.allowedTools).toEqual([]);
    expect(runner.calls.filter((c) => c.role === 'dev')[1].prompt).toContain('cubra o custo zero');
  });

  it('blocks when a fix round changes nothing, and keeps the worktree to inspect', async () => {
    const runner = new FakeRunner({ planner: () => ({ structured: plan }), dev: devCommits });
    const outcome = await runTask(task(), deps(runner, new FakeHub(), [false]));
    expect(outcome).toEqual({ phase: 'blocked', reason: expect.stringContaining('nao melhorou') });
    expect(readTask(join(root, 'tasks', 'T-001-custo.md')).meta).toMatchObject({ status: 'blocked', blocked_reason: expect.stringContaining('nao melhorou') });
    expect(existsSync(join(repo, '.worktrees', 'T-001'))).toBe(true);
  });

  it('skips the planner and uses Sonnet for a small task', async () => {
    const runner = new FakeRunner({ dev: devCommits, reviewer: () => ({ structured: noFindings }) });
    await runTask(task(1), deps(runner, new FakeHub()));
    expect(runner.calls.map((c) => [c.role, c.model])).toEqual([
      ['dev', 'claude-sonnet-5-5'],
      ['reviewer', 'claude-opus-5-5'],
    ]);
  });

  it('does not start while the hub has the team paused, and resumes later from the same phase', async () => {
    const hub = new FakeHub('paused');
    const runner = new FakeRunner({ planner: () => ({ structured: plan }), dev: devCommits, reviewer: () => ({ structured: noFindings }) });
    const t = task();
    expect(await runTask(t, deps(runner, hub))).toEqual({ phase: 'backlog', paused: true });
    expect(readTask(t.path).meta.status).toBe('in_progress');
    hub.state = 'online';
    expect((await runTask(readTask(t.path), deps(runner, hub))).phase).toBe('done');
  });

  it('aborts the running agent when the hub switches the team off', async () => {
    const hub = new FakeHub();
    const runner = new FakeRunner({
      planner: () => ({ structured: plan }),
      dev: (req) =>
        new Promise((resolve) => {
          hub.state = 'off';
          req.signal.addEventListener('abort', () => resolve({ subtype: 'error_during_execution', sessionCostUsd: 0.3 }));
        }),
    });
    const outcome = await runTask(task(), deps(runner, hub));
    expect(outcome).toEqual({ phase: 'blocked', reason: 'desligado pelo hub durante a execucao' });
    expect(readTask(join(root, 'tasks', 'T-001-custo.md')).meta.cost_usd).toBeCloseTo(0.8); // the aborted run still cost money
  });

  it('stops at the task budget and gives the agent only what is left', async () => {
    const runner = new FakeRunner({ planner: () => ({ structured: plan, sessionCostUsd: 9.5 }), dev: devCommits });
    const outcome = await runTask(task(), deps(runner, new FakeHub(), [true], config({ budget: { perTaskUsd: 10, perDayUsd: 40 } })));
    expect(runner.calls[1].maxBudgetUsd).toBeCloseTo(0.5);
    expect(outcome).toEqual({ phase: 'blocked', reason: expect.stringContaining('teto da tarefa') });
  });

  it('treats a "success" without the structured answer as a failure, with a clear reason', async () => {
    const runner = new FakeRunner({ planner: () => ({ structured: undefined }) });
    const outcome = await runTask(task(), deps(runner, new FakeHub()));
    expect(outcome).toEqual({ phase: 'blocked', reason: 'planner terminou sem a resposta estruturada' });
  });

  it('gives every role the permission check for its own role and worktree', async () => {
    const runner = new FakeRunner({ planner: () => ({ structured: plan }), dev: devCommits, reviewer: () => ({ structured: noFindings }) });
    await runTask(task(), deps(runner, new FakeHub()));
    const opts = { signal: new AbortController().signal, toolUseID: 't', requestId: 'r' } as Parameters<AgentRequest['canUseTool']>[2];
    const [planner, dev] = runner.calls;
    expect(planner.allowedTools).toEqual([]);
    expect(await planner.canUseTool('Bash', { command: 'git status' }, opts)).toMatchObject({ behavior: 'deny' });
    expect(await dev.canUseTool('Bash', { command: 'git status' }, opts)).toMatchObject({ behavior: 'allow' });
    expect(await dev.canUseTool('Read', { file_path: join(root, 'state', 'hub.json') }, opts)).toMatchObject({ behavior: 'deny' });
  });

  it('stops at the first API refusal with the real reason, without verifying or reviewing (the first real run)', async () => {
    const hub = new FakeHub();
    // What the SDK really returned when the account had no credit: "success", 1 turn, cost 0.
    const runner = new FakeRunner({
      dev: () => ({ subtype: 'success', text: 'Credit balance is too low', sessionCostUsd: 0, turns: 1, isError: true, errorKind: 'billing_error' }),
    });
    const outcome = await runTask(task(1), deps(runner, hub));
    expect(outcome).toEqual({ phase: 'blocked', reason: expect.stringContaining('falta de credito') });
    expect(outcome).toMatchObject({ reason: expect.stringContaining('Credit balance is too low') });
    expect(runner.calls.map((c) => c.role)).toEqual(['dev']);
    expect(hub.sends.find((s) => s.run.externalId === 'T-001#1:dev:0' && s.run.status)?.run.status).toBe('running');
    expect(hub.sends.filter((s) => s.run.externalId === 'T-001#1:dev:0').at(-1)?.run.status).toBe('failed');
  });

  it('stops when the developer changed nothing, before paying for a review', async () => {
    const runner = new FakeRunner({ dev: () => ({ text: 'Nada a fazer.' }), reviewer: () => ({ structured: noFindings }) });
    const outcome = await runTask(task(1), deps(runner, new FakeHub()));
    expect(outcome).toEqual({ phase: 'blocked', reason: 'o dev terminou sem nenhuma mudanca: Nada a fazer.' });
    expect(runner.calls.map((c) => c.role)).toEqual(['dev']);
  });

  it('refuses a plan without acceptance criteria', async () => {
    const runner = new FakeRunner({ planner: () => ({ structured: { ...plan, acceptance_criteria: [] } }) });
    const outcome = await runTask(task(), deps(runner, new FakeHub()));
    expect(outcome).toEqual({ phase: 'blocked', reason: expect.stringContaining('criterios de aceite') });
  });

  it('starts over with a fresh loop count when a blocked task goes back to the backlog', async () => {
    const t = task();
    const blocked = new FakeRunner({ planner: () => ({ structured: plan }), dev: devCommits });
    await runTask(t, deps(blocked, new FakeHub(), [false]));
    writeTask({ ...readTask(t.path), meta: { ...readTask(t.path).meta, status: 'backlog' } });

    const runner = new FakeRunner({ planner: () => ({ structured: plan }), dev: devCommits, reviewer: () => ({ structured: noFindings }) });
    const hub = new FakeHub();
    const again = await runTask(readTask(t.path), deps(runner, hub));
    expect(again).toMatchObject({ phase: 'done' });
    // The second attempt reports under its own runs, so the failed first one is not reopened or stretched.
    expect(hub.runs()).toEqual(['T-001#2', 'T-001#2:planner:0', 'T-001#2:dev:0', 'T-001#2:reviewer:0']);
    expect(hub.sends.filter((x) => x.run.externalId === 'T-001#2').at(-1)?.run.status).toBe('done');
  });
});

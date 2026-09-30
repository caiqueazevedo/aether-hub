import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TeamConfig } from '../config.ts';
import { compilePolicy, makeCanUseTool } from '../agents/permissions.ts';
import { DEV_PROMPT, EXPLORER, PLANNER_PROMPT, REVIEWER_PROMPT, SECRET_RULES, SUPERVISOR_PROMPT } from '../agents/roles.ts';
import type { AgentRequest, AgentResult, AgentRunner, Role } from '../agents/runner.ts';
import { EventBuffer, toEvents } from '../agents/stream-to-events.ts';
import type { Budget } from '../infra/budget.ts';
import { exec } from '../infra/exec.ts';
import { commitsAhead, createWorktree, diffAgainst, isClean, removeWorktree, slugify } from '../infra/git.ts';
import type { Hub, HubEvent, HubRun } from '../infra/hub.ts';
import type { Phase } from '../tasks/state-machine.ts';
import type { StateStore, TaskState } from '../tasks/state-store.ts';
import { updateTask, type TaskFile } from '../tasks/task-file.ts';
import { gatherContext } from './context.ts';
import { deliver } from './deliver.ts';
import { devPrompt, fixPrompt, SUPERVISOR_SCHEMA, SupervisorVerdict, supervisorPrompt } from './developer.ts';
import { gate, severeCount } from './gate.ts';
import { checkLoop } from './loop-control.ts';
import { PLAN_SCHEMA, planPrompt, planText, validatePlan } from './planner.ts';
import { formatFindings, REVIEW_SCHEMA, Review, reviewPrompt } from './reviewer.ts';
import { failureReport, verify, type VerifyResult } from './verifier.ts';

export interface RunDeps {
  config: TeamConfig;
  runner: AgentRunner;
  hub: Hub;
  store: StateStore;
  budget: Budget;
  tasksDir: string;
  push: boolean;
  log: (msg: string) => void;
  /** Runs setup and verification commands; replaced in tests. */
  run?: (command: string, cwd: string, timeoutMs: number) => ReturnType<typeof exec>;
  /** How often a running agent checks whether the hub switched the team off. */
  controlPollMs?: number;
}

export type RunOutcome = { phase: 'done'; pr: string | null } | { phase: 'blocked'; reason: string } | { phase: Phase; paused: true };

class Stop extends Error {
  constructor(
    readonly kind: 'blocked' | 'paused',
    message: string,
  ) {
    super(message);
  }
}

const defaultRun = (command: string, cwd: string, timeoutMs: number) => exec(command, { cwd, timeoutMs });

/**
 * Takes one task through the state machine. Every phase starts by persisting
 * its transition, so a crash or a pause resumes from the phase it stopped in.
 * Code decides every move; models are asked only inside a phase.
 */
export async function runTask(initial: TaskFile, deps: RunDeps): Promise<RunOutcome> {
  const { config, hub, store, budget, log } = deps;
  const run = deps.run ?? defaultRun;
  const project = config.projects[initial.meta.project];
  if (!project) throw new Error(`${initial.meta.id}: projeto desconhecido "${initial.meta.project}"`);

  let task = initial.meta.status === 'in_progress' ? initial : updateTask(initial, { status: 'in_progress', blocked_reason: null });
  let state = store.load(task.meta.id);
  const id = task.meta.id;
  if (state.phase === 'done') return { phase: 'done', pr: task.meta.pr };
  if (state.phase === 'blocked') {
    // The Caique put the task back in the backlog: start over in the same
    // worktree, with a fresh loop count — the old one is what blocked it.
    state = store.move(state, 'backlog', 'desbloqueada');
    state = { ...state, iteration: 0, snapshots: [], blockedReason: null, supervisorNote: null };
    store.save(state);
  }
  const branch = state.branch ?? `agent/${id}-${slugify(task.meta.title)}`;
  // Computed on use: the attempt number changes when the task leaves the backlog.
  const runId = () => `${id}#${state.attempt ?? 1}`;
  const taskRun = (): HubRun => ({
    externalId: runId(),
    title: `${id} · ${task.meta.title}${(state.attempt ?? 1) > 1 ? ` (tentativa ${state.attempt})` : ''}`,
  });
  const policy = compilePolicy(config.bash.allow, config.bash.deny);

  const report = (events: HubEvent[], extra: Partial<HubRun> = {}) => hub.send({ ...taskRun(), ...extra }, events);

  const move = async (to: Phase, reason: string, payload?: unknown) => {
    const from = state.phase;
    state = store.move(state, to, reason);
    log(`${id}: ${from} → ${to} (${reason})`);
    await report([{ type: to === 'blocked' ? 'error' : 'stage', message: `${from} → ${to}: ${reason}`, payload }], {
      status: to === 'done' ? 'done' : to === 'blocked' ? 'failed' : 'running',
    });
  };

  const save = (patch: Partial<TaskState>) => {
    state = { ...state, ...patch };
    store.save(state);
  };

  /** Pause and off are honoured between phases; budget too. */
  const checkpoint = async () => {
    const control = await hub.control();
    if (control.desiredState === 'off') throw new Stop('blocked', 'desligado pelo hub');
    if (control.desiredState === 'paused') throw new Stop('paused', 'pausado pelo hub');
    const exhausted = budget.exhausted(state.spentUsd);
    if (exhausted) throw new Stop('blocked', exhausted);
  };

  const runAgent = async (
    role: Role,
    request: Omit<AgentRequest, 'role' | 'signal' | 'onMessage' | 'maxBudgetUsd' | 'canUseTool' | 'cwd'>,
  ): Promise<AgentResult> => {
    const cwd = state.worktree!;
    const available = budget.available(state.spentUsd);
    if (available <= 0) throw new Stop('blocked', budget.exhausted(state.spentUsd) ?? 'sem orcamento');
    const agentRun: HubRun = { externalId: `${runId()}:${role}:${state.iteration}`, title: `[${role}] ${id} · ${task.meta.title}` };
    const buffer = new EventBuffer((events) => hub.send(agentRun, events));
    await hub.send({ ...agentRun, status: 'running', reopen: true }, [
      { type: 'stage', message: `${role} iniciado · ${request.model} · até US$ ${available.toFixed(2)}` },
    ]);

    const abort = new AbortController();
    let switchedOff = false;
    const poll = setInterval(async () => {
      if ((await hub.control()).desiredState === 'off') {
        switchedOff = true;
        abort.abort();
      }
    }, deps.controlPollMs ?? 15_000);

    const previousSessionCost = request.resume && state.devSession?.id === request.resume ? state.devSession.costUsd : 0;
    let result: AgentResult;
    try {
      result = await deps.runner.run({
        ...request,
        role,
        cwd,
        maxBudgetUsd: available,
        signal: abort.signal,
        canUseTool: makeCanUseTool({
          role,
          root: cwd,
          policy,
          log: ({ tool, input, verdict }) => {
            if (verdict.allow) return;
            const target = String(input.command ?? input.file_path ?? input.path ?? input.pattern ?? '');
            buffer.push({ type: 'log', level: 'warn', message: `Negado (${verdict.kind}): ${tool} ${target}`.slice(0, 300), payload: verdict });
          },
        }),
        onMessage: (m) => buffer.push(...toEvents(m, cwd)),
      });
    } finally {
      clearInterval(poll);
      await buffer.close();
    }

    // A resumed session reports its cumulative cost; only the difference is new spend.
    const cost = Math.max(0, result.sessionCostUsd - previousSessionCost);
    budget.record(cost);
    save({ spentUsd: state.spentUsd + cost });
    const ok = result.subtype === 'success' && !result.isError;
    await hub.send({ ...agentRun, status: ok ? 'done' : 'failed', addUsage: { costUsd: cost }, summary: result.text.slice(0, 300) || result.subtype }, []);
    if (switchedOff) throw new Stop('blocked', 'desligado pelo hub durante a execucao');
    // First API error ends the task: an agent that never worked must not be "verified" and reviewed.
    if (result.isError) throw new Stop('blocked', apiErrorReason(role, result));
    if (result.subtype === 'error_max_budget_usd') throw new Stop('blocked', budget.exhausted(state.spentUsd) ?? 'teto de gasto atingido');
    return result;
  };

  /** A role that answers in a schema must have answered; "success" without the object is a failure too. */
  const structured = (role: Role, result: AgentResult): unknown => {
    if (result.subtype !== 'success') throw new Stop('blocked', `${role} encerrou com ${result.subtype}`);
    if (result.structured === undefined || result.structured === null) throw new Stop('blocked', `${role} terminou sem a resposta estruturada`);
    return result.structured;
  };

  const lessons = () => {
    const file = join(deps.tasksDir, 'lessons.md');
    return existsSync(file) ? readFileSync(file, 'utf8').trim().slice(0, 3000) || null : null;
  };

  const loopOrBlock = async (verifyResult: VerifyResult, reason: string) => {
    const snapshots = [
      ...state.snapshots,
      {
        iteration: state.iteration,
        testsOk: verifyResult.ok,
        failingSteps: verifyResult.steps.filter((s) => !s.ok).length,
        severeFindings: severeCount(state.lastFindings),
      },
    ];
    save({ snapshots });
    const verdict = checkLoop(snapshots, state.iteration, config.maxIterations);
    if (!verdict.go) throw new Stop('blocked', verdict.reason);
    await move('fixing', reason);
  };

  try {
    while (state.phase !== 'done') {
      await checkpoint();
      switch (state.phase) {
        case 'backlog':
          save({ attempt: (state.attempt ?? 0) + 1 });
          await move('preparing', state.attempt > 1 ? `tentativa ${state.attempt}` : 'tarefa escolhida');
          break;

        case 'preparing': {
          const worktree = await createWorktree(project.repo, id, branch, project.base);
          save({ worktree, branch });
          for (const cmd of project.setup) {
            const r = await run(cmd, worktree, config.timeouts.setupMs);
            if (r.code !== 0) throw new Stop('blocked', `setup "${cmd}" falhou: ${(r.stderr || r.stdout).trim().slice(-300)}`);
          }
          await move('context', `worktree ${branch} pronta`);
          break;
        }

        case 'context': {
          const ctx = await gatherContext(state.worktree!, task.meta.title, task.brief, config.timeouts.graphMs, run);
          save({ context: ctx.dossier });
          const next = task.meta.complexity >= 3 ? 'planning' : 'implementing';
          await move(next, ctx.dossier ? 'dossie do grafo montado' : `sem grafo: ${ctx.notes.join('; ') || 'nada encontrado'}`, { graph: Boolean(ctx.dossier), notes: ctx.notes });
          break;
        }

        case 'planning': {
          const fable = task.meta.complexity >= 5;
          const result = await runAgent('planner', {
            model: fable ? config.models.fable : config.models.opus,
            effort: fable ? 'high' : 'medium',
            systemAppend: PLANNER_PROMPT,
            prompt: planPrompt({ title: task.meta.title, brief: task.brief, context: state.context }),
            allowedTools: [],
            disallowedTools: SECRET_RULES,
            outputSchema: PLAN_SCHEMA,
            maxTurns: config.maxTurns.planner,
          });
          const plan = validatePlan(structured('planner', result));
          save({ plan });
          await move('implementing', `plano com ${plan.steps.length} passos e ${plan.acceptance_criteria.length} criterios`, { plan });
          break;
        }

        case 'implementing': {
          const opus = task.meta.complexity >= 3;
          const result = await runAgent('dev', {
            model: opus ? config.models.opus : config.models.sonnet,
            effort: opus ? 'high' : 'medium',
            systemAppend: DEV_PROMPT,
            prompt: devPrompt({ taskId: id, title: task.meta.title, brief: task.brief, planText: planText(state.plan), context: state.context, lessons: lessons() }),
            allowedTools: [],
            disallowedTools: SECRET_RULES,
            agents: { explorer: { ...EXPLORER, model: config.models.sonnet } },
            maxTurns: config.maxTurns.dev,
          });
          save({ devSession: { id: result.sessionId, costUsd: result.sessionCostUsd } });
          // Green checks on untouched code prove nothing; stop before paying a reviewer for an empty diff.
          if ((await commitsAhead(state.worktree!, project.base)) === 0 && (await isClean(state.worktree!))) {
            throw new Stop('blocked', `o dev terminou sem nenhuma mudanca${result.text ? `: ${result.text.slice(0, 200)}` : ''}`);
          }
          await move('verifying', `dev encerrou com ${result.subtype} em ${result.turns} turnos`);
          break;
        }

        case 'verifying': {
          const result = await verify(state.worktree!, project.verify, config.timeouts.commandMs, run);
          save({ lastVerify: result });
          const summary = result.steps.map((s) => `${s.name} ${s.ok ? 'ok' : 'falhou'}`).join(', ') || 'nenhuma etapa configurada';
          if (result.ok) await move('reviewing', `verificacao verde (${summary})`, result);
          else await loopOrBlock(result, `verificacao vermelha (${summary})`);
          break;
        }

        case 'reviewing': {
          const diff = await diffAgainst(state.worktree!, project.base);
          const result = await runAgent('reviewer', {
            model: config.models.opus,
            effort: 'high',
            systemAppend: REVIEWER_PROMPT,
            prompt: reviewPrompt({
              title: task.meta.title,
              brief: task.brief,
              planText: planText(state.plan),
              diff,
              verifyText: state.lastVerify?.steps.map((s) => `- ${s.name}: ${s.ok ? 'passed' : 'failed'}`).join('\n') ?? '',
            }),
            allowedTools: [],
            disallowedTools: SECRET_RULES,
            outputSchema: REVIEW_SCHEMA,
            maxTurns: config.maxTurns.reviewer,
          });
          const review = Review.parse(structured('reviewer', result));
          save({ lastFindings: review.findings, reviewSummary: review.summary });
          await move('deciding', `${review.findings.length} achado(s)`, review);
          break;
        }

        case 'deciding': {
          const decision = gate(state.lastVerify!, state.lastFindings);
          if (decision.kind === 'deliver') {
            await move('delivering', decision.reason, { decision, engine: 'code' });
            break;
          }
          if (decision.kind === 'fix') {
            save({ supervisorNote: null });
            await loopOrBlock(state.lastVerify!, decision.reason);
            break;
          }
          const result = await runAgent('supervisor', {
            model: config.models.fable,
            effort: 'medium',
            systemAppend: SUPERVISOR_PROMPT,
            prompt: supervisorPrompt({
              title: task.meta.title,
              brief: task.brief,
              planText: planText(state.plan),
              findings: state.lastFindings,
              reviewSummary: state.reviewSummary ?? '',
            }),
            allowedTools: [],
            outputSchema: SUPERVISOR_SCHEMA,
            maxTurns: config.maxTurns.supervisor,
          });
          const verdict = SupervisorVerdict.parse(structured('supervisor', result));
          if (verdict.decision === 'deliver') {
            await move('delivering', `supervisor: ${verdict.reason}`, { decision: verdict, engine: 'fable' });
          } else {
            save({ supervisorNote: verdict.reason });
            await loopOrBlock(state.lastVerify!, `supervisor pediu correcao: ${verdict.reason}`);
          }
          break;
        }

        case 'fixing': {
          save({ iteration: state.iteration + 1 });
          const opus = task.meta.complexity >= 3;
          const result = await runAgent('dev', {
            model: opus ? config.models.opus : config.models.sonnet,
            effort: opus ? 'high' : 'medium',
            systemAppend: DEV_PROMPT,
            prompt: fixPrompt({
              iteration: state.iteration,
              failures: state.lastVerify && !state.lastVerify.ok ? failureReport(state.lastVerify) : null,
              findings: state.lastFindings,
              supervisorNote: state.supervisorNote,
            }),
            resume: state.devSession?.id,
            allowedTools: [],
            disallowedTools: SECRET_RULES,
            agents: { explorer: { ...EXPLORER, model: config.models.sonnet } },
            maxTurns: config.maxTurns.dev,
          });
          save({ devSession: { id: result.sessionId, costUsd: result.sessionCostUsd } });
          await move('verifying', `correcao ${state.iteration} encerrou com ${result.subtype}`);
          break;
        }

        case 'delivering': {
          const body = prBody(task, state);
          const result = await deliver({ worktree: state.worktree!, base: project.base, branch, taskId: id, title: task.meta.title, body, push: deps.push });
          if (!result.ok) throw new Stop('blocked', result.reason);
          task = updateTask(task, { status: 'done', branch, pr: result.pr, cost_usd: round(state.spentUsd) });
          await removeWorktree(project.repo, state.worktree!);
          save({ worktree: null });
          await move('done', result.pr ? `PR rascunho: ${result.pr}` : `branch ${branch} com ${result.commits} commit(s)`);
          return { phase: 'done', pr: result.pr };
        }

        default:
          throw new Error(`fase inesperada: ${state.phase}`);
      }
    }
    return { phase: 'done', pr: task.meta.pr };
  } catch (err) {
    if (err instanceof Stop && err.kind === 'paused') {
      log(`${id}: ${err.message} em ${state.phase}`);
      await report([{ type: 'state', message: `${err.message}; retoma em ${state.phase}` }]);
      return { phase: state.phase, paused: true };
    }
    const reason = err instanceof Stop ? err.message : `erro: ${(err as Error).message}`;
    if (state.phase !== 'blocked') await move('blocked', reason);
    updateTask(task, { status: 'blocked', blocked_reason: reason, cost_usd: round(state.spentUsd) });
    return { phase: 'blocked', reason };
  }
}

const round = (usd: number) => Math.round(usd * 10_000) / 10_000;

const API_ERRORS: Record<string, string> = {
  billing_error: 'a API recusou por falta de credito: adicione creditos no Console da Anthropic',
  authentication_failed: 'a chave de API foi recusada: confira a variavel da chave da equipe',
  rate_limit: 'limite de taxa da API atingido: rode de novo mais tarde',
  overloaded: 'API sobrecarregada: rode de novo mais tarde',
};

function apiErrorReason(role: Role, result: AgentResult): string {
  const known = result.errorKind ? API_ERRORS[result.errorKind] : undefined;
  const kind = known ?? `erro da API${result.errorKind ? ` (${result.errorKind})` : ''}`;
  return `${role}: ${kind}${result.text ? ` — "${result.text.slice(0, 200)}"` : ''}`;
}

function prBody(task: TaskFile, state: TaskState): string {
  const verifyLines = state.lastVerify?.steps.map((s) => `- \`${s.command}\`: ${s.ok ? 'ok' : 'falhou'}`).join('\n') ?? '';
  return `Entregue pela equipe autônoma. **Rascunho: revisar antes de mergear.**

## Tarefa ${task.meta.id}
${task.brief}

## Plano
${planText(state.plan)}

## Verificação
${verifyLines}${state.lastVerify?.flaky.length ? `\n\nInstáveis (passaram na segunda): ${state.lastVerify.flaky.join(', ')}` : ''}

## Revisão
${state.reviewSummary ?? ''}

${formatFindings(state.lastFindings)}

---
Rodadas de correção: ${state.iteration} · Custo: US$ ${state.spentUsd.toFixed(2)}`;
}

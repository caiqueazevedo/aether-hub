import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TeamConfig } from '../config.ts';
import { compilePolicy, makeCanUseTool, PROFILES, type Profile } from '../agents/permissions.ts';
import {
  DOCUMENTATION_PROMPT,
  EXPLORER,
  reviewerPrompt,
  SECRET_RULES,
  specialistPrompt,
  TASKS_PROMPT,
  TECH_LEAD_DECIDE_PROMPT,
  TECH_LEAD_PLAN_PROMPT,
  teamAgents,
} from '../agents/roles.ts';
import type { AgentRequest, AgentResult, AgentRunner, Role } from '../agents/runner.ts';
import { EventBuffer, toEvents } from '../agents/stream-to-events.ts';
import type { Budget } from '../infra/budget.ts';
import { exec } from '../infra/exec.ts';
import { commitsAhead, createWorktree, diffAgainst, isClean, removeWorktree, slugify } from '../infra/git.ts';
import type { HubDirectory, HubEvent, HubRun } from '../infra/hub.ts';
import { isTerminal, type Phase } from '../tasks/state-machine.ts';
import type { StateStore, TaskState } from '../tasks/state-store.ts';
import { updateTask, type TaskFile } from '../tasks/task-file.ts';
import { routeFailure, writableFor, type Area, type AreaMap } from './areas.ts';
import { gatherContext } from './context.ts';
import { deliver } from './deliver.ts';
import { devPrompt, fixPrompt, SUPERVISOR_SCHEMA, SupervisorVerdict, supervisorPrompt } from './developer.ts';
import { DOC_SCHEMA, DocRecord, docPrompt, featureFolders, renderTaskDoc, writeTaskDoc } from './document.ts';
import { gate, MODERATE, SEVERE, severeCount } from './gate.ts';
import { checkLoop } from './loop-control.ts';
import { PLAN_SCHEMA, planPrompt, planText, validatePlan } from './planner.ts';
import { alreadyRefined, describeAreas, judgeRefinement, REFINEMENT_SCHEMA, refinePrompt, writeChildren } from './refine.ts';
import { formatFindings, REVIEW_SCHEMA, Review, reviewPrompt, type AreaFinding } from './reviewer.ts';
import { failureReport, verify, type VerifyResult } from './verifier.ts';

export interface RunDeps {
  config: TeamConfig;
  runner: AgentRunner;
  /** The hub client of each team agent, by slug. */
  hubs: HubDirectory;
  store: StateStore;
  budget: Budget;
  tasksDir: string;
  push: boolean;
  log: (msg: string) => void;
  /** Runs setup and verification commands; replaced in tests. */
  run?: (command: string, cwd: string, timeoutMs: number) => ReturnType<typeof exec>;
  /** How often a running agent checks whether the hub switched it off. */
  controlPollMs?: number;
  now?: () => number;
}

export type RunOutcome =
  | { phase: 'done'; pr: string | null; doc: string | null }
  | { phase: 'blocked'; reason: string }
  | { phase: 'split'; children: string[] }
  | { phase: Phase; paused: true; reason: string };

class Stop extends Error {
  constructor(
    readonly kind: 'blocked' | 'paused',
    message: string,
  ) {
    super(message);
  }
}

const defaultRun = (command: string, cwd: string, timeoutMs: number) => exec(command, { cwd, timeoutMs });

type Run = Omit<AgentRequest, 'role' | 'purpose' | 'signal' | 'onMessage' | 'maxBudgetUsd' | 'canUseTool' | 'cwd' | 'resume'>;

/**
 * Takes one task through the Aetherius team. Every phase starts by persisting
 * its transition, so a crash or a pause resumes from where it stopped — down
 * to which specialist was next. Code decides every move and who gets the work;
 * models are asked only inside a phase.
 */
export async function runTask(initial: TaskFile, deps: RunDeps): Promise<RunOutcome> {
  const { config, store, budget, log } = deps;
  const run = deps.run ?? defaultRun;
  const now = deps.now ?? Date.now;
  const project = config.projects[initial.meta.project];
  if (!project) throw new Error(`${initial.meta.id}: projeto desconhecido "${initial.meta.project}"`);
  const map: AreaMap = { areas: project.areas, shared: project.shared };
  const agents = teamAgents(config.hub.agentSlug);
  const hubOf = (role: Role) => deps.hubs(agents[role].slug);
  const techHub = hubOf('tech-lead');

  let task = initial.meta.status === 'in_progress' ? initial : updateTask(initial, { status: 'in_progress', blocked_reason: null });
  let state = store.load(task.meta.id);
  const id = task.meta.id;
  if (state.phase === 'done') return { phase: 'done', pr: task.meta.pr, doc: null };
  if (state.phase === 'split') return { phase: 'split', children: [] };
  if (state.phase === 'blocked') {
    // The Caique put the task back in the backlog: start over in the same
    // worktree, with a fresh loop count — the old one is what blocked it.
    state = store.move(state, 'backlog', 'desbloqueada');
    state = { ...state, iteration: 0, snapshots: [], blockedReason: null, supervisorNote: null, implemented: [], pendingFix: [], sessions: {} };
    store.save(state);
  }
  const branch = state.branch ?? `agent/${id}-${slugify(task.meta.title)}`;
  const policy = compilePolicy(config.bash.allow, config.bash.deny);

  // Computed on use: the attempt number changes when the task leaves the backlog.
  const runId = () => `${id}#${state.attempt ?? 1}`;
  const taskRun = (): HubRun => ({
    externalId: runId(),
    title: `${id} · ${task.meta.title}${(state.attempt ?? 1) > 1 ? ` (tentativa ${state.attempt})` : ''}`,
  });
  const report = (events: HubEvent[], extra: Partial<HubRun> = {}) => techHub.send({ ...taskRun(), ...extra }, events);

  const move = async (to: Phase, reason: string, payload?: unknown) => {
    const from = state.phase;
    state = store.move(state, to, reason);
    log(`${id}: ${from} → ${to} (${reason})`);
    const status = to === 'blocked' ? 'failed' : to === 'done' || to === 'split' ? 'done' : 'running';
    await report([{ type: to === 'blocked' ? 'error' : 'stage', message: `${from} → ${to}: ${reason}`, payload }], { status });
  };

  const save = (patch: Partial<TaskState>) => {
    state = { ...state, ...patch };
    store.save(state);
  };

  /** Between phases: the Tech-lead's switch governs the whole team, and the budget. */
  const checkpoint = async () => {
    const control = await techHub.control();
    if (control.desiredState === 'off') throw new Stop('blocked', 'equipe desligada no Tech-lead');
    if (control.desiredState === 'paused') throw new Stop('paused', 'Tech-lead pausado');
    const exhausted = budget.exhausted(state.spentUsd);
    if (exhausted) throw new Stop('blocked', exhausted);
  };

  /** Before a specialist gets work: its own switch. Paused waits (resumable); off blocks. */
  const ensureAvailable = async (area: Area) => {
    const control = await hubOf(area).control();
    if (control.desiredState === 'off') throw new Stop('blocked', `${agents[area].name} desligado`);
    if (control.desiredState === 'paused') throw new Stop('paused', `${agents[area].name} pausado`);
  };

  const complexity = () => state.complexity ?? task.meta.complexity ?? 3;
  /** Specialists run on Opus from complexity 3 and on Sonnet below, in both implementing and reviewing. */
  const specialistModel = () =>
    complexity() >= 3 ? ({ model: config.models.opus, effort: 'high' } as const) : ({ model: config.models.sonnet, effort: 'medium' } as const);

  const runAgent = async (
    role: Role,
    purpose: string,
    request: Run,
    profile: Profile,
    resumeFrom?: { id: string; costUsd: number },
  ): Promise<AgentResult> => {
    const cwd = state.worktree!;
    const available = budget.available(state.spentUsd);
    if (available <= 0) throw new Stop('blocked', budget.exhausted(state.spentUsd) ?? 'sem orcamento');
    const hub = hubOf(role);
    const agentRun: HubRun = { externalId: `${runId()}:${purpose}:${state.iteration}`, title: `[${purpose}] ${id} · ${task.meta.title}` };
    const buffer = new EventBuffer((events) => hub.send(agentRun, events));
    await hub.send({ ...agentRun, status: 'running', reopen: true }, [
      { type: 'stage', message: `${agents[role].name} · ${purpose} · ${request.model} · até US$ ${available.toFixed(2)}` },
    ]);

    // A specialist obeys its own switch; the sub-agents follow the Tech-lead's.
    const watchedRole: Role = agents[role].controllable ? role : 'tech-lead';
    const watched = hubOf(watchedRole);
    const abort = new AbortController();
    let switchedOff = false;
    const poll = setInterval(async () => {
      if ((await watched.control()).desiredState === 'off') {
        switchedOff = true;
        abort.abort();
      }
    }, deps.controlPollMs ?? 15_000);

    let result: AgentResult;
    try {
      result = await deps.runner.run({
        ...request,
        role,
        purpose,
        cwd,
        resume: resumeFrom?.id,
        maxBudgetUsd: available,
        signal: abort.signal,
        canUseTool: makeCanUseTool({
          profile,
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
    const cost = Math.max(0, result.sessionCostUsd - (resumeFrom?.costUsd ?? 0));
    budget.record(cost);
    save({ spentUsd: state.spentUsd + cost });
    const ok = result.subtype === 'success' && !result.isError;
    await hub.send({ ...agentRun, status: ok ? 'done' : 'failed', addUsage: { costUsd: cost }, summary: result.text.slice(0, 300) || result.subtype }, []);
    if (switchedOff) throw new Stop('blocked', `${agents[watchedRole].name} desligado durante a execucao`);
    if (result.subtype === 'error_max_budget_usd') throw new Stop('blocked', budget.exhausted(state.spentUsd) ?? 'teto de gasto atingido');
    // First API error ends the task: an agent that never worked must not be "verified" and reviewed.
    if (result.isError) throw new Stop('blocked', apiErrorReason(agents[role].name, result));
    return result;
  };

  /** A role that answers in a schema must have answered; "success" without the object is a failure too. */
  const structured = (role: Role, result: AgentResult): unknown => {
    if (result.subtype !== 'success') throw new Stop('blocked', `${agents[role].name} encerrou com ${result.subtype}`);
    if (result.structured === undefined || result.structured === null) throw new Stop('blocked', `${agents[role].name} terminou sem a resposta estruturada`);
    return result.structured;
  };

  const lessons = () => {
    const file = join(deps.tasksDir, 'lessons.md');
    return existsSync(file) ? readFileSync(file, 'utf8').trim().slice(0, 3000) || null : null;
  };

  /** Ends a round: record where things stand, stop if nothing improved, else hand the named areas their fixes. */
  const loopOrBlock = async (verifyResult: VerifyResult, areas: Area[], reason: string) => {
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
    const targets = areas.length ? areas : state.implemented.slice(-1);
    save({ iteration: state.iteration + 1, pendingFix: targets });
    await move('fixing', `${reason} → ${targets.map((a) => agents[a].name).join(', ')}`);
  };

  const areasOf = (findings: AreaFinding[], minSeverity: number) =>
    state.implemented.filter((a) => findings.some((f) => f.area === a && f.severity >= minSeverity));

  try {
    while (!isTerminal(state.phase)) {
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
          await move('refining', `worktree ${branch} pronta`);
          break;
        }

        case 'refining': {
          if (alreadyRefined(task.meta)) {
            save({ areas: task.meta.areas, criteria: task.meta.criteria, complexity: task.meta.complexity });
            await move('context', `ja refinada: ${task.meta.areas.join(', ')} · complexidade ${task.meta.complexity}`);
            break;
          }
          const result = await runAgent(
            'tasks',
            'refine',
            {
              model: config.models.sonnet,
              effort: 'low',
              systemAppend: TASKS_PROMPT,
              prompt: refinePrompt({ title: task.meta.title, brief: task.brief, areaMap: describeAreas(map), complexity: task.meta.complexity }),
              allowedTools: [],
              disallowedTools: SECRET_RULES,
              outputSchema: REFINEMENT_SCHEMA,
              maxTurns: config.maxTurns.tasks,
            },
            PROFILES.readOnly('tasks'),
          );
          const verdict = judgeRefinement(structured('tasks', result), task.meta);
          if (verdict.kind === 'ask') throw new Stop('blocked', `Tasks pergunta: ${verdict.question}`);
          if (verdict.kind === 'split') {
            const children = writeChildren(task, verdict.items, deps.tasksDir);
            const ids = children.map((c) => c.meta.id);
            task = updateTask(task, { status: 'split', cost_usd: round(state.spentUsd) });
            await removeWorktree(project.repo, state.worktree!);
            save({ worktree: null });
            await move('split', `dividida em ${ids.join(', ')}`, { children: ids });
            return { phase: 'split', children: ids };
          }
          task = updateTask(task, { areas: verdict.areas, criteria: verdict.criteria, complexity: verdict.complexity });
          save({ areas: verdict.areas, criteria: verdict.criteria, complexity: verdict.complexity });
          await move('context', `${verdict.areas.join(', ')} · complexidade ${verdict.complexity} · ${verdict.criteria.length} criterios`, verdict);
          break;
        }

        case 'context': {
          const ctx = await gatherContext(state.worktree!, task.meta.title, task.brief, config.timeouts.graphMs, run);
          save({ context: ctx.dossier });
          const needsPlan = complexity() >= 3 || state.areas.length > 1;
          if (!needsPlan) save({ order: state.areas });
          const graph = ctx.dossier ? 'dossie do grafo montado' : `sem grafo: ${ctx.notes.join('; ') || 'nada encontrado'}`;
          await move(needsPlan ? 'planning' : 'implementing', needsPlan ? graph : `${graph}; direto para ${agents[state.areas[0]].name}`, {
            graph: Boolean(ctx.dossier),
            notes: ctx.notes,
          });
          break;
        }

        case 'planning': {
          const result = await runAgent(
            'tech-lead',
            'plan',
            {
              model: config.models.fable,
              effort: 'high',
              systemAppend: TECH_LEAD_PLAN_PROMPT,
              prompt: planPrompt({
                title: task.meta.title,
                brief: task.brief,
                criteria: state.criteria,
                areas: state.areas,
                areaMap: describeAreas(map),
                context: state.context,
              }),
              allowedTools: [],
              disallowedTools: SECRET_RULES,
              outputSchema: PLAN_SCHEMA,
              maxTurns: config.maxTurns.techLead,
            },
            PROFILES.readOnly('tech-lead'),
          );
          const plan = validatePlan(structured('tech-lead', result));
          save({ plan, order: plan.order, areas: [...new Set([...state.areas, ...plan.order])], criteria: plan.acceptance_criteria });
          await move('implementing', `plano: ${plan.order.map((a) => agents[a].name).join(' → ')}`, { plan });
          break;
        }

        case 'implementing': {
          const next = state.order.find((a) => !state.implemented.includes(a));
          if (next) {
            await ensureAvailable(next);
            const writable = writableFor(next, map);
            const result = await runAgent(
              next,
              'implement',
              {
                ...specialistModel(),
                systemAppend: specialistPrompt(next, writable),
                prompt: devPrompt({
                  taskId: id,
                  title: task.meta.title,
                  brief: task.brief,
                  criteria: state.criteria,
                  planText: planText(state.plan, next),
                  context: state.context,
                  lessons: lessons(),
                }),
                allowedTools: [],
                disallowedTools: SECRET_RULES,
                agents: { explorer: { ...EXPLORER, model: config.models.sonnet } },
                maxTurns: config.maxTurns.implement,
              },
              PROFILES.specialist(next, writable),
            );
            save({
              sessions: { ...state.sessions, [next]: { id: result.sessionId, costUsd: result.sessionCostUsd } },
              implemented: [...state.implemented, next],
            });
            await report([{ type: 'stage', message: `${agents[next].name} terminou (${result.subtype}, ${result.turns} turnos)` }]);
            break;
          }
          // Green checks on untouched code prove nothing; stop before paying reviewers for an empty diff.
          if ((await commitsAhead(state.worktree!, project.base)) === 0 && (await isClean(state.worktree!))) {
            throw new Stop('blocked', 'nenhum especialista mudou nada');
          }
          await move('verifying', `implementado por ${state.implemented.map((a) => agents[a].name).join(', ')}`);
          break;
        }

        case 'verifying': {
          const result = await verify(state.worktree!, project.verify, config.timeouts.commandMs, run);
          save({ lastVerify: result });
          const summary = result.steps.map((s) => `${s.name} ${s.ok ? 'ok' : 'falhou'}`).join(', ') || 'nenhuma etapa configurada';
          if (result.ok) await move('reviewing', `verificacao verde (${summary})`, result);
          else await loopOrBlock(result, routeFailure(failureReport(result), map, state.implemented), `verificacao vermelha (${summary})`);
          break;
        }

        case 'reviewing': {
          const diff = await diffAgainst(state.worktree!, project.base);
          const findings: AreaFinding[] = [];
          const summaries: string[] = [];
          for (const area of state.implemented) {
            await ensureAvailable(area);
            // A fresh session on purpose: the reviewer never saw the implementer's reasoning.
            const result = await runAgent(
              area,
              'review',
              {
                ...specialistModel(),
                systemAppend: reviewerPrompt(area),
                prompt: reviewPrompt({
                  title: task.meta.title,
                  brief: task.brief,
                  planText: planText(state.plan, area),
                  diff,
                  verifyText: state.lastVerify?.steps.map((s) => `- ${s.name}: ${s.ok ? 'passed' : 'failed'}`).join('\n') ?? '',
                  area,
                  globs: map.areas[area],
                }),
                allowedTools: [],
                disallowedTools: SECRET_RULES,
                outputSchema: REVIEW_SCHEMA,
                maxTurns: config.maxTurns.review,
              },
              PROFILES.readOnly(`${area} (revisao)`),
            );
            const review = Review.parse(structured(area, result));
            findings.push(...review.findings.map((f) => ({ ...f, area })));
            summaries.push(`**${agents[area].name}:** ${review.summary}`);
          }
          save({ lastFindings: findings, reviewSummary: summaries.join('\n\n') });
          await move('deciding', `${findings.length} achado(s)`, { findings });
          break;
        }

        case 'deciding': {
          const decision = gate(state.lastVerify!, state.lastFindings);
          if (decision.kind === 'deliver') {
            await move('documenting', decision.reason, { decision, engine: 'code' });
            break;
          }
          if (decision.kind === 'fix') {
            save({ supervisorNote: null });
            await loopOrBlock(state.lastVerify!, areasOf(state.lastFindings, SEVERE), decision.reason);
            break;
          }
          const result = await runAgent(
            'tech-lead',
            'decide',
            {
              model: config.models.fable,
              effort: 'medium',
              systemAppend: TECH_LEAD_DECIDE_PROMPT,
              prompt: supervisorPrompt({
                title: task.meta.title,
                brief: task.brief,
                planText: planText(state.plan),
                findings: state.lastFindings,
                reviewSummary: state.reviewSummary ?? '',
              }),
              allowedTools: [],
              outputSchema: SUPERVISOR_SCHEMA,
              maxTurns: config.maxTurns.techLead,
            },
            PROFILES.readOnly('tech-lead'),
          );
          const verdict = SupervisorVerdict.parse(structured('tech-lead', result));
          if (verdict.decision === 'deliver') {
            await move('documenting', `Tech-lead: ${verdict.reason}`, { decision: verdict, engine: 'fable' });
          } else {
            save({ supervisorNote: verdict.reason });
            await loopOrBlock(state.lastVerify!, areasOf(state.lastFindings, MODERATE), `Tech-lead pediu correcao: ${verdict.reason}`);
          }
          break;
        }

        case 'fixing': {
          const area = state.pendingFix[0];
          if (!area) {
            await move('verifying', `rodada ${state.iteration} de correcoes feita`);
            break;
          }
          await ensureAvailable(area);
          const writable = writableFor(area, map);
          const result = await runAgent(
            area,
            'fix',
            {
              ...specialistModel(),
              systemAppend: specialistPrompt(area, writable),
              prompt: fixPrompt({
                iteration: state.iteration,
                failures: state.lastVerify && !state.lastVerify.ok ? failureReport(state.lastVerify) : null,
                findings: state.lastFindings.filter((f) => f.area === area),
                supervisorNote: state.supervisorNote,
              }),
              allowedTools: [],
              disallowedTools: SECRET_RULES,
              agents: { explorer: { ...EXPLORER, model: config.models.sonnet } },
              maxTurns: config.maxTurns.implement,
            },
            PROFILES.specialist(area, writable),
            state.sessions[area],
          );
          save({
            sessions: { ...state.sessions, [area]: { id: result.sessionId, costUsd: result.sessionCostUsd } },
            pendingFix: state.pendingFix.slice(1),
          });
          await report([{ type: 'stage', message: `${agents[area].name} corrigiu (rodada ${state.iteration}, ${result.subtype})` }]);
          break;
        }

        case 'documenting': {
          const stat = await run(`git diff --stat ${project.base}...HEAD`, state.worktree!, 60_000);
          const result = await runAgent(
            'documentation',
            'document',
            {
              model: config.models.sonnet,
              effort: 'low',
              systemAppend: DOCUMENTATION_PROMPT,
              prompt: docPrompt({
                taskId: id,
                title: task.meta.title,
                brief: task.brief,
                criteria: state.criteria,
                planText: planText(state.plan),
                diffStat: stat.stdout.trim().slice(0, 4000),
                verifyText: state.lastVerify?.steps.map((s) => `- \`${s.command}\`: ${s.ok ? 'ok' : 'falhou'}`).join('\n') ?? '',
                reviewSummary: state.reviewSummary ?? '',
                folders: project.workspace ? featureFolders(project.workspace) : ['geral'],
                docsGlobs: project.docs,
              }),
              allowedTools: [],
              disallowedTools: SECRET_RULES,
              outputSchema: DOC_SCHEMA,
              maxTurns: config.maxTurns.documentation,
            },
            PROFILES.documentation(project.docs),
          );
          const docs = DocRecord.parse(structured('documentation', result));
          save({ docs });
          await move('delivering', `registro pronto: ${docs.funcionalidade}/${docs.slug}`);
          break;
        }

        case 'delivering': {
          const result = await deliver({
            worktree: state.worktree!,
            base: project.base,
            branch,
            taskId: id,
            title: task.meta.title,
            body: prBody(task, state),
            push: deps.push,
          });
          if (!result.ok) throw new Stop('blocked', result.reason);
          const gitLog = await run(`git log --format=%h ${project.base}..HEAD`, state.worktree!, 60_000);
          const commits = gitLog.stdout.trim().split(/\s+/).filter(Boolean).reverse();

          let docPath: string | null = null;
          if (project.workspace && state.docs) {
            const content = renderTaskDoc(state.docs, {
              taskId: id,
              title: task.meta.title,
              project: initial.meta.project,
              stack: project.stack,
              commits,
              pr: result.pr,
              costUsd: state.spentUsd,
              iterations: state.iteration,
              history: state.history,
              now: now(),
            });
            docPath = writeTaskDoc(project.workspace, state.docs, content);
          }

          task = updateTask(task, { status: 'done', branch, pr: result.pr, cost_usd: round(state.spentUsd) });
          await removeWorktree(project.repo, state.worktree!);
          save({ worktree: null });
          const where = result.pr ? `PR rascunho: ${result.pr}` : `branch ${branch} com ${result.commits} commit(s)`;
          await move('done', `${where}${docPath ? ' · task doc gravada' : ''}`, { doc: docPath });
          return { phase: 'done', pr: result.pr, doc: docPath };
        }

        default:
          throw new Error(`fase inesperada: ${state.phase}`);
      }
    }
    return { phase: 'done', pr: task.meta.pr, doc: null };
  } catch (err) {
    if (err instanceof Stop && err.kind === 'paused') {
      log(`${id}: ${err.message} em ${state.phase}`);
      await report([{ type: 'state', message: `${err.message}; retoma em ${state.phase}` }]);
      return { phase: state.phase, paused: true, reason: err.message };
    }
    const reason = err instanceof Stop ? err.message : `erro: ${(err as Error).message}`;
    if (!isTerminal(state.phase)) await move('blocked', reason);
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

function apiErrorReason(who: string, result: AgentResult): string {
  const known = result.errorKind ? API_ERRORS[result.errorKind] : undefined;
  const kind = known ?? `erro da API${result.errorKind ? ` (${result.errorKind})` : ''}`;
  return `${who}: ${kind}${result.text ? ` — "${result.text.slice(0, 200)}"` : ''}`;
}

/** The Documentation sub-agent's narrative, followed by the facts only the orchestrator knows for sure. */
function prBody(task: TaskFile, state: TaskState): string {
  const verifyLines = state.lastVerify?.steps.map((s) => `- \`${s.command}\`: ${s.ok ? 'ok' : 'falhou'}`).join('\n') ?? '';
  return `${state.docs?.pr_body.trim() ?? task.brief}

---
**Equipe Aetherius** · tarefa ${task.meta.id} · **rascunho: revisar antes de mergear**

**Verificação**
${verifyLines}${state.lastVerify?.flaky.length ? `\n\nInstáveis (passaram na segunda): ${state.lastVerify.flaky.join(', ')}` : ''}

**Revisão**
${state.reviewSummary ?? ''}

${formatFindings(state.lastFindings)}

Rodadas de correção: ${state.iteration} · Custo: US$ ${state.spentUsd.toFixed(2)}`;
}

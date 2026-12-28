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
import { UsageMeter } from '../agents/usage.ts';
import { DESIGN_DIR, movedReferences, pinReferences, type DesignBundle, type DesignSource } from '../design/bundle.ts';
import type { DesignKit } from '../design/kit.ts';
import { designBrief, visualFix, visualReview } from '../design/prompts.ts';
import { visualReport, withAccepted, worstMismatch, type VisualResult } from '../design/visual.ts';
import type { Budget } from '../infra/budget.ts';
import { exec } from '../infra/exec.ts';
import { commitAll, commitsAhead, createWorktree, diffAgainst, headOf, isClean, removeWorktree, slugify, touchedSince } from '../infra/git.ts';
import type { HubDirectory, HubEvent, HubRun } from '../infra/hub.ts';
import { isTerminal, type Phase } from '../tasks/state-machine.ts';
import { belongsTo, freshState, type StateStore, type TaskState } from '../tasks/state-store.ts';
import type { Task, TaskStore } from '../tasks/store.ts';
import { AREAS, fixerOf, matchesAny, requestsFrom, routeFailure, toRepoPath, writableFor, type Area, type AreaMap } from './areas.ts';
import { gatherContext } from './context.ts';
import { deliver } from './deliver.ts';
import { devPrompt, fixPrompt, requestPrompt, SUPERVISOR_SCHEMA, SupervisorVerdict, supervisorPrompt } from './developer.ts';
import { docPrompt, docSchema, featureFolders, normalizeDoc, renderTaskDoc, writeTaskDoc } from './document.ts';
import { gate, MODERATE, SEVERE, severeCount } from './gate.ts';
import { checkLoop } from './loop-control.ts';
import { PLAN_SCHEMA, planPrompt, planText, validatePlan } from './planner.ts';
import { alreadyRefined, createChildren, describeAreas, judgeRefinement, REFINEMENT_SCHEMA, refinePrompt, withDesign } from './refine.ts';
import { formatFindings, REVIEW_SCHEMA, Review, reviewPrompt, type AreaFinding } from './reviewer.ts';
import { failureReport, verify, type VerifyResult } from './verifier.ts';

export interface RunDeps {
  config: TeamConfig;
  runner: AgentRunner;
  /** The hub client of each team agent, by slug. */
  hubs: HubDirectory;
  store: StateStore;
  budget: Budget;
  /** The backlog: the hub's board, or the files without a hub. */
  tasks: TaskStore;
  /** Where `lessons.md` lives. */
  tasksDir: string;
  push: boolean;
  log: (msg: string) => void;
  /** Runs setup and verification commands; replaced in tests. */
  run?: (command: string, cwd: string, timeoutMs: number) => ReturnType<typeof exec>;
  /**
   * Environment for the commands that run the agents' code (checks, preview
   * server): the CLI passes sandboxEnv, so a test an agent wrote cannot use
   * the Caique's logins either. Unset, the host's.
   */
  commandEnv?: NodeJS.ProcessEnv;
  /** Builds the design bundle and runs the visual check; needed only by tasks with a design. */
  design?: DesignKit;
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

type Run = Omit<AgentRequest, 'role' | 'purpose' | 'signal' | 'onMessage' | 'maxBudgetUsd' | 'canUseTool' | 'cwd' | 'resume'>;

/**
 * Takes one task through the Aetherius team. Every phase starts by persisting
 * its transition, so a crash or a pause resumes from where it stopped — down
 * to which specialist was next. Code decides every move and who gets the work;
 * models are asked only inside a phase.
 */
export async function runTask(initial: Task, deps: RunDeps): Promise<RunOutcome> {
  const { config, store, budget, log } = deps;
  const run = deps.run ?? ((command: string, cwd: string, timeoutMs: number) => exec(command, { cwd, timeoutMs, env: deps.commandEnv }));
  const now = deps.now ?? Date.now;
  const project = config.projects[initial.meta.project];
  if (!project) throw new Error(`${initial.meta.id}: projeto desconhecido "${initial.meta.project}"`);
  const map: AreaMap = { areas: project.areas, shared: project.shared };
  const agents = teamAgents(config.hub.agentSlug);
  const hubOf = (role: Role) => deps.hubs(agents[role].slug);
  const techHub = hubOf('tech-lead');

  const id = initial.meta.id;
  let state = store.load(id);
  if (!belongsTo(state, initial.meta)) {
    // The id was used before by another task. Its worktree may still hold that
    // task's work: taking it over would put this one on the other's branch.
    if (state.worktree && existsSync(state.worktree)) {
      const reason = `a worktree ${state.worktree} ainda e de outra tarefa com o numero ${id} ("${state.title ?? 'sem titulo'}"): entregue ou remova essa worktree e volte esta tarefa para o backlog`;
      await deps.tasks.update(initial, { status: 'blocked', blocked_reason: reason });
      log(`${id}: ${reason}`);
      return { phase: 'blocked', reason };
    }
    const archived = store.archive(id);
    log(`${id}: o estado salvo era de outra tarefa ("${state.title ?? 'sem titulo'}", ${state.phase}); guardado em ${archived}`);
    state = freshState(id);
  }
  if (state.title === null) {
    state = { ...state, title: initial.meta.title, project: initial.meta.project };
    store.save(state);
  }
  // Finished work is left alone: marking it in progress would make it the next task forever.
  if (state.phase === 'done' || initial.meta.status === 'done') return { phase: 'done', pr: initial.meta.pr, doc: null };
  if (state.phase === 'split' || initial.meta.status === 'split') return { phase: 'split', children: [] };
  let task = initial.meta.status === 'in_progress' ? initial : await deps.tasks.update(initial, { status: 'in_progress', blocked_reason: null });
  if (state.phase === 'blocked') {
    // The Caique put the task back in the backlog: start over in the same
    // worktree, with a fresh loop count — the old one is what blocked it.
    state = store.move(state, 'backlog', 'desbloqueada');
    state = {
      ...state,
      iteration: 0,
      snapshots: [],
      blockedReason: null,
      supervisorNote: null,
      implemented: [],
      pendingFix: [],
      sessions: {},
      requests: [],
      requestRounds: 0,
      reviewRound: null,
      // The design may have changed while the task was blocked: the bundle is built again.
      design: null,
      lastVisual: null,
    };
    store.save(state);
  }
  const branch = state.branch ?? `agent/${id}-${slugify(task.meta.title)}`;
  const hasDesign = task.meta.design.length > 0;
  // A design takes more, smaller rounds than a function: its own cap, and more turns for the Front-end.
  const taskCap = hasDesign ? config.visual.perTaskUsd : config.budget.perTaskUsd;
  const turnsFor = (area: Area) => (area === 'front-end' && hasDesign ? config.maxTurns.implement * 2 : config.maxTurns.implement);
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

  /** The task's own cap blocks it; the day's cap pauses it, and the next run resumes where it stopped. */
  const budgetStop = (fallback: string) => {
    const hit = budget.limitHit(state.spentUsd, taskCap);
    return new Stop(hit?.kind === 'day' ? 'paused' : 'blocked', hit?.reason ?? fallback);
  };

  /** Between phases: the Tech-lead's switch governs the whole team, and the budget. */
  const checkpoint = async () => {
    const control = await techHub.control();
    if (control.desiredState === 'off') throw new Stop('blocked', 'equipe desligada no Tech-lead');
    if (control.desiredState === 'paused') throw new Stop('paused', 'Tech-lead pausado');
    if (budget.limitHit(state.spentUsd, taskCap)) throw budgetStop('sem orcamento');
  };

  /** Before a specialist gets work: its own switch. Paused waits (resumable); off blocks. */
  const ensureAvailable = async (area: Area) => {
    const control = await hubOf(area).control();
    if (control.desiredState === 'off') throw new Stop('blocked', `${agents[area].name} desligado`);
    if (control.desiredState === 'paused') throw new Stop('paused', `${agents[area].name} pausado`);
  };

  const complexity = () => state.complexity ?? task.meta.complexity ?? 3;
  /**
   * Specialists run on Opus from complexity 3 and on Sonnet below, in every
   * mode. The Front-end with a design is always on Opus: fidelity rests on
   * vision and on attention to detail.
   */
  const specialistModel = (area: Area) =>
    complexity() >= 3 || (area === 'front-end' && state.design)
      ? ({ model: config.models.opus, effort: 'high' } as const)
      : ({ model: config.models.sonnet, effort: 'medium' } as const);

  /** The Front-end on a design task also writes its harnesses; the references, the spec and the source stay read-only. */
  const writableOf = (area: Area) => (area === 'front-end' && state.design ? [...writableFor(area, map), `${DESIGN_DIR}/preview/**`] : writableFor(area, map));

  const designReport = () => (state.lastVisual && state.design ? visualReport(state.lastVisual, state.design.frames) : null);

  /** Code, not a model: serve the project, screenshot each harness, compare with its reference. */
  const checkDesign = async (): Promise<VisualResult> => {
    if (!deps.design) throw new Stop('blocked', 'a tarefa tem design, mas a equipe rodou sem o kit de design');
    const moved = movedReferences(state.design!, state.worktree!);
    if (moved.length) throw new Stop('blocked', `referencia do design alterada ou sem hash: ${moved.join(', ')}; ninguem pode mexer em ${DESIGN_DIR}/reference`);
    let visual: VisualResult;
    try {
      const measured = await deps.design.check({ worktree: state.worktree!, bundle: state.design!, taskId: id, round: state.iteration, preview: project.preview });
      visual = withAccepted(measured, state.design!.frames);
    } catch (err) {
      throw new Stop('blocked', `a checagem visual falhou: ${(err as Error).message}`);
    }
    save({ lastVisual: visual });
    await report([{ type: 'stage', message: `design: ${visualSummary(visual)}`, payload: visual }]);
    return visual;
  };

  const charge = (usd: number) => {
    budget.record(usd);
    save({ spentUsd: state.spentUsd + usd });
  };

  /**
   * One agent run, reported on its own hub agent. Afterwards the worktree is
   * audited: whatever the tools, the files are the truth, and a script or a
   * test can write where Edit may not. Returns the writes the agent was
   * refused in other areas' files, which become requests to their owners.
   */
  const runAgent = async (
    role: Role,
    purpose: string,
    request: Run,
    profile: Profile,
    resumeFrom?: { id: string; costUsd: number },
  ): Promise<AgentResult & { deniedWrites: string[] }> => {
    const cwd = state.worktree!;
    const available = budget.available(state.spentUsd, taskCap);
    if (available <= 0) throw budgetStop('sem orcamento');
    // Every agent starts from a clean tree, so the audit sees only what this one did.
    if (!(await isClean(cwd))) await commitAll(cwd, 'chore: include uncommitted changes');
    const before = await headOf(cwd);
    const hub = hubOf(role);
    // The Tech-lead's timeline shows every hand-off: who got the work, and to do what.
    if (role !== 'tech-lead') await report([{ type: 'stage', message: `Tech-lead → ${agents[role].name}: ${PURPOSES[purpose] ?? purpose}` }]);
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

    const meter = new UsageMeter(config.prices);
    const deniedWrites: string[] = [];
    let result: AgentResult | null = null;
    let failure: unknown = null;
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
            const file = input.file_path ?? input.notebook_path;
            if (verdict.reason.startsWith('fora da area') && typeof file === 'string') deniedWrites.push(toRepoPath(file, cwd));
            const target = String(input.command ?? input.file_path ?? input.path ?? input.pattern ?? '');
            buffer.push({ type: 'log', level: 'warn', message: `Negado (${verdict.kind}): ${tool} ${target}`.slice(0, 300), payload: verdict });
          },
        }),
        onMessage: (m) => {
          meter.push(m);
          buffer.push(...toEvents(m, cwd));
        },
      });
    } catch (err) {
      failure = err;
    } finally {
      clearInterval(poll);
      await buffer.close();
    }

    if (!result) {
      // Aborted from the hub (the SDK process dies without a result) or crashed:
      // no cost was reported, so what streamed is what the budget is charged.
      const cost = meter.estimateUsd();
      charge(cost);
      const why = switchedOff ? 'desligado no hub' : String((failure as Error)?.message ?? failure);
      await hub.send({ ...agentRun, status: 'failed', addUsage: { costUsd: cost }, summary: why.slice(0, 300) }, []);
      if (switchedOff) throw new Stop('blocked', `${agents[watchedRole].name} desligado durante a execucao`);
      throw failure;
    }

    // A resumed session reports its cumulative cost; only the difference is new spend.
    const cost = Math.max(0, result.sessionCostUsd - (resumeFrom?.costUsd ?? 0));
    charge(cost);
    const ok = result.subtype === 'success' && !result.isError;
    const cache = meter.cacheStats();
    const cacheLine = `Cache: ${(cache.hitRate * 100).toFixed(1)}% de acerto (${cache.readTokens} lidos, ${cache.createdTokens} criados)`;
    await hub.send(
      { ...agentRun, status: ok ? 'done' : 'failed', addUsage: { costUsd: cost }, summary: result.text.slice(0, 300) || result.subtype },
      [{ type: 'log', level: 'info', message: cacheLine, payload: cache }],
    );
    if (switchedOff) throw new Stop('blocked', `${agents[watchedRole].name} desligado durante a execucao`);
    if (result.subtype === 'error_max_budget_usd') throw budgetStop('teto de gasto atingido');
    // An agent that never worked must not be "verified" and reviewed. Trouble outside the task (no credit, a rate
    // limit, an overload, a refused key) is waited out where it stands; an error nobody knows blocks.
    if (result.isError) {
      const outside = result.errorKind !== null && result.errorKind in API_ERRORS;
      throw new Stop(outside ? 'paused' : 'blocked', apiErrorReason(agents[role].name, result));
    }

    const touched = await touchedSince(cwd, before);
    const outside = touched.filter((p) => !matchesAny(p, profile.writable));
    if (outside.length) {
      const more = outside.length > 5 ? ` (+${outside.length - 5})` : '';
      throw new Stop('blocked', `${agents[role].name} alterou arquivos fora do permitido: ${outside.slice(0, 5).join(', ')}${more}`);
    }
    if (touched.length && !(await isClean(cwd))) await commitAll(cwd, `chore: include uncommitted changes from ${role}`);
    return { ...result, deniedWrites };
  };

  /** The worktree goes when a task ends; failing to remove it must not undo a finished task. */
  const dropWorktree = async () => {
    try {
      await removeWorktree(project.repo, state.worktree!);
      save({ worktree: null });
    } catch (err) {
      log(`${id}: a worktree ${state.worktree} ficou: ${(err as Error).message}`);
    }
  };

  /** Refused writes become requests to the owning area; paths nobody owns are only reported. */
  const collectRequests = async (from: Area, result: { deniedWrites: string[]; text: string }) => {
    const { requests, unowned } = requestsFrom(from, result.deniedWrites, result.text.slice(0, 1500), map);
    if (unowned.length) await report([{ type: 'log', level: 'warn', message: `${agents[from].name} quis mudar ${unowned.join(', ')}, que nenhuma area possui` }]);
    return requests;
  };

  /**
   * Hands an area the changes other specialists were refused in its files. Its
   * own session resumes when it has one. Capped: two areas asking each other
   * back and forth is a plan problem, not something another round fixes.
   */
  const serveRequests = async (area: Area) => {
    if (state.requestRounds >= MAX_REQUEST_ROUNDS) throw new Stop('blocked', `pedidos entre areas nao convergiram em ${MAX_REQUEST_ROUNDS} rodadas`);
    const mine = state.requests.filter((r) => r.to === area);
    await ensureAvailable(area);
    const writable = writableOf(area);
    const result = await runAgent(
      area,
      'request',
      {
        ...specialistModel(area),
        systemAppend: specialistPrompt(area, writable),
        prompt: requestPrompt(mine),
        allowedTools: [],
        disallowedTools: SECRET_RULES,
        agents: { explorer: { ...EXPLORER, model: config.models.sonnet } },
        maxTurns: turnsFor(area),
      },
      PROFILES.specialist(area, writable),
      state.sessions[area],
    );
    const follow = await collectRequests(area, result);
    save({
      sessions: { ...state.sessions, [area]: { id: result.sessionId, costUsd: result.sessionCostUsd } },
      implemented: state.implemented.includes(area) ? state.implemented : [...state.implemented, area],
      requests: [...state.requests.filter((r) => r.to !== area), ...follow],
      requestRounds: state.requestRounds + 1,
    });
    await report([{ type: 'stage', message: `${agents[area].name} atendeu ${[...new Set(mine.map((r) => agents[r.from].name))].join(', ')}` }]);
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
        visualMismatch: worstMismatch(state.lastVisual),
      },
    ];
    save({ snapshots });
    // Closing in on a design takes more, smaller rounds than fixing a test.
    const limit = state.design ? Math.max(config.maxIterations, config.visual.maxRounds) : config.maxIterations;
    const verdict = checkLoop(snapshots, state.iteration, limit);
    if (!verdict.go) throw new Stop('blocked', verdict.reason);
    const targets = areas.length ? areas : state.implemented.slice(-1);
    save({ iteration: state.iteration + 1, pendingFix: targets });
    await move('fixing', `${reason} → ${targets.map((a) => agents[a].name).join(', ')}`);
  };

  /** Who fixes findings of at least `minSeverity`: the owner of each finding's file, in the team's working order. */
  const fixersOf = (findings: AreaFinding[], minSeverity: number): Area[] => {
    const targets = new Set(findings.filter((f) => f.severity >= minSeverity).map((f) => fixerOf(f, map, state.worktree!)));
    return [...new Set([...state.implemented, ...AREAS])].filter((a) => targets.has(a));
  };

  try {
    // A task that came through the intake before the references were pinned: pinned now, before anyone works on it again.
    if (state.design?.frames.some((f) => !f.sha256) && state.worktree && existsSync(state.worktree)) {
      save({ design: pinReferences(state.design, state.worktree) });
      await report([{ type: 'log', level: 'warn', message: `referencias do design fixadas na retomada, como estavam no disco: confira que ${DESIGN_DIR}/reference nao mudou desde o intake` }]);
    }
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
            const areas = withDesign(task.meta.areas, hasDesign);
            save({ areas, criteria: task.meta.criteria, complexity: task.meta.complexity });
            await move(hasDesign ? 'designing' : 'context', `ja refinada: ${areas.join(', ')} · complexidade ${task.meta.complexity}`);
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
            const children = await createChildren(deps.tasks, task, verdict.items);
            const ids = children.map((c) => c.meta.id);
            task = await deps.tasks.update(task, { status: 'split', cost_usd: round(state.spentUsd) });
            await move('split', `dividida em ${ids.join(', ')}`, { children: ids });
            await dropWorktree();
            return { phase: 'split', children: ids };
          }
          task = await deps.tasks.update(task, { areas: verdict.areas, criteria: verdict.criteria, complexity: verdict.complexity });
          save({ areas: verdict.areas, criteria: verdict.criteria, complexity: verdict.complexity });
          await move(
            hasDesign ? 'designing' : 'context',
            `${verdict.areas.join(', ')} · complexidade ${verdict.complexity} · ${verdict.criteria.length} criterios`,
            verdict,
          );
          break;
        }

        case 'designing': {
          if (!deps.design) throw new Stop('blocked', 'a tarefa tem design, mas a equipe rodou sem o kit de design');
          // Before anyone is paid: without a preview the design could never be checked.
          if (!project.preview) throw new Stop('blocked', `o projeto ${initial.meta.project} nao tem preview configurado para a checagem visual (preview.command)`);
          let bundle: DesignBundle;
          try {
            bundle = pinReferences(await deps.design.prepare({ refs: task.meta.design, viewports: task.meta.design_viewports, worktree: state.worktree! }), state.worktree!);
          } catch (err) {
            throw new Stop('blocked', `design: ${(err as Error).message}`);
          }
          save({ design: bundle });
          const screens = bundle.frames.map((f) => `${f.name} ${f.width}×${f.height}`).join(', ');
          await move('context', `design ${SOURCES[bundle.source]}: ${screens}${bundle.assets.length ? ` · ${bundle.assets.length} asset(s)` : ''}`, { design: bundle });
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
                brief: `${task.brief}${state.design ? `\n\n${designNote(state.design)}` : ''}`,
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
            const writable = writableOf(next);
            const result = await runAgent(
              next,
              'implement',
              {
                ...specialistModel(next),
                systemAppend: specialistPrompt(next, writable),
                prompt: devPrompt({
                  taskId: id,
                  title: task.meta.title,
                  brief: task.brief,
                  criteria: state.criteria,
                  planText: planText(state.plan, next),
                  context: state.context,
                  lessons: lessons(),
                  requests: state.requests.filter((r) => r.to === next),
                  design: next === 'front-end' && state.design ? designBrief(state.design) : undefined,
                }),
                allowedTools: [],
                disallowedTools: SECRET_RULES,
                agents: { explorer: { ...EXPLORER, model: config.models.sonnet } },
                maxTurns: turnsFor(next),
              },
              PROFILES.specialist(next, writable),
            );
            const requests = await collectRequests(next, result);
            save({
              sessions: { ...state.sessions, [next]: { id: result.sessionId, costUsd: result.sessionCostUsd } },
              implemented: [...state.implemented, next],
              // Requests to this area went into its prompt; what it could not do itself goes to the owners.
              requests: [...state.requests.filter((r) => r.to !== next), ...requests],
            });
            await report([{ type: 'stage', message: `${agents[next].name} terminou (${result.subtype}, ${result.turns} turnos)` }]);
            break;
          }
          if (state.requests.length) {
            await serveRequests(state.requests[0].to);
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
          // Measured again every round, or not at all: a stale figure would pass as progress.
          save({ lastVerify: result, lastVisual: null });
          const summary = result.steps.map((s) => `${s.name} ${s.ok ? 'ok' : 'falhou'}`).join(', ') || 'nenhuma etapa configurada';
          if (!result.ok) {
            await loopOrBlock(result, routeFailure(failureReport(result), map, state.implemented), `verificacao vermelha (${summary})`);
            break;
          }
          if (state.design && state.implemented.includes('front-end')) {
            const visual = await checkDesign();
            if (!visual.ok) {
              await loopOrBlock(result, ['front-end'], `design reprovado (${visualSummary(visual)})`);
              break;
            }
            await move('reviewing', `verificacao verde (${summary}); design ok (${visualSummary(visual)})`, { verify: result, visual });
            break;
          }
          await move('reviewing', `verificacao verde (${summary})`, result);
          break;
        }

        case 'reviewing': {
          const diff = await diffAgainst(state.worktree!, project.base);
          const reviews = state.reviewRound?.iteration === state.iteration ? state.reviewRound : { iteration: state.iteration, done: {} };
          for (const area of state.implemented) {
            if (reviews.done[area]) continue;
            await ensureAvailable(area);
            // A fresh session on purpose: the reviewer never saw the implementer's reasoning.
            const result = await runAgent(
              area,
              'review',
              {
                ...specialistModel(area),
                systemAppend: reviewerPrompt(area),
                prompt: reviewPrompt({
                  title: task.meta.title,
                  brief: task.brief,
                  planText: planText(state.plan, area),
                  diff,
                  verifyText: state.lastVerify?.steps.map((s) => `- ${s.name}: ${s.ok ? 'passed' : 'failed'}`).join('\n') ?? '',
                  area,
                  globs: map.areas[area],
                  visual: area === 'front-end' && designReport() ? visualReview(designReport()!) : undefined,
                }),
                allowedTools: [],
                disallowedTools: SECRET_RULES,
                outputSchema: REVIEW_SCHEMA,
                maxTurns: config.maxTurns.review,
              },
              PROFILES.readOnly(`${area} (revisao)`),
            );
            const review = Review.parse(structured(area, result));
            // Saved per area: a pause or a crash before the last review does not buy the earlier ones again.
            reviews.done[area] = { summary: review.summary, findings: review.findings };
            save({ reviewRound: { iteration: reviews.iteration, done: { ...reviews.done } } });
          }
          const findings: AreaFinding[] = state.implemented.flatMap((a) => (reviews.done[a]?.findings ?? []).map((f) => ({ ...f, area: a })));
          const summaries = state.implemented.map((a) => `**${agents[a].name}:** ${reviews.done[a]?.summary ?? ''}`);
          save({ lastFindings: findings, reviewSummary: summaries.join('\n\n'), reviewRound: null });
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
            await loopOrBlock(state.lastVerify!, fixersOf(state.lastFindings, SEVERE), decision.reason);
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
            await loopOrBlock(state.lastVerify!, fixersOf(state.lastFindings, MODERATE), `Tech-lead pediu correcao: ${verdict.reason}`);
          }
          break;
        }

        case 'fixing': {
          const area = state.pendingFix[0];
          if (!area) {
            if (state.requests.length) {
              await serveRequests(state.requests[0].to);
              break;
            }
            await move('verifying', `rodada ${state.iteration} de correcoes feita`);
            break;
          }
          await ensureAvailable(area);
          const writable = writableOf(area);
          const result = await runAgent(
            area,
            'fix',
            {
              ...specialistModel(area),
              systemAppend: specialistPrompt(area, writable),
              prompt: fixPrompt({
                iteration: state.iteration,
                failures: state.lastVerify && !state.lastVerify.ok ? failureReport(state.lastVerify) : null,
                findings: state.lastFindings.filter((f) => fixerOf(f, map, state.worktree!) === area),
                supervisorNote: state.supervisorNote,
                visual: area === 'front-end' && state.lastVisual && !state.lastVisual.ok ? visualFix(designReport()!) : null,
              }),
              allowedTools: [],
              disallowedTools: SECRET_RULES,
              agents: { explorer: { ...EXPLORER, model: config.models.sonnet } },
              maxTurns: turnsFor(area),
            },
            PROFILES.specialist(area, writable),
            state.sessions[area],
          );
          const requests = await collectRequests(area, result);
          save({
            sessions: { ...state.sessions, [area]: { id: result.sessionId, costUsd: result.sessionCostUsd } },
            pendingFix: state.pendingFix.slice(1),
            // A finding in its file can bring in an area that had not worked on the task; it is reviewed from now on.
            implemented: state.implemented.includes(area) ? state.implemented : [...state.implemented, area],
            requests: [...state.requests, ...requests],
          });
          await report([{ type: 'stage', message: `${agents[area].name} corrigiu (rodada ${state.iteration}, ${result.subtype})` }]);
          break;
        }

        case 'documenting': {
          const stat = await run(`git diff --stat ${project.base}...HEAD`, state.worktree!, 60_000);
          const folders = project.workspace ? featureFolders(project.workspace) : ['geral'];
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
                verifyText: `${state.lastVerify?.steps.map((s) => `- \`${s.command}\`: ${s.ok ? 'ok' : 'falhou'}`).join('\n') ?? ''}${
                  state.lastVisual ? `\n- design (${SOURCES[state.design!.source]}): ${visualSummary(state.lastVisual)}` : ''
                }`,
                reviewSummary: state.reviewSummary ?? '',
                folders,
                docsGlobs: project.docs,
              }),
              allowedTools: [],
              disallowedTools: SECRET_RULES,
              outputSchema: docSchema(folders),
              maxTurns: config.maxTurns.documentation,
            },
            PROFILES.documentation(project.docs),
          );
          const docs = normalizeDoc(structured('documentation', result), { folders, title: task.meta.title });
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

          // The delivery exists from here on (maybe a PR): nothing after it may turn the task back into a retry.
          let docPath: string | null = null;
          if (project.workspace && state.docs) {
            try {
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
            } catch (err) {
              log(`${id}: task doc nao gravada: ${(err as Error).message}`);
              await report([{ type: 'log', level: 'warn', message: `task doc nao gravada: ${(err as Error).message}`.slice(0, 300) }]);
            }
          }

          task = await deps.tasks.update(task, { status: 'done', branch, pr: result.pr, cost_usd: round(state.spentUsd) });
          const where = result.pr ? `PR rascunho: ${result.pr}` : `branch ${branch} com ${result.commits} commit(s)`;
          await move('done', `${where}${docPath ? ' · task doc gravada' : ''}`, { doc: docPath });
          await dropWorktree();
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
    try {
      await deps.tasks.update(task, { status: 'blocked', blocked_reason: reason, cost_usd: round(state.spentUsd) });
    } catch (e) {
      // The local state already says blocked; the next run reads it and does not resume blindly.
      log(`${id}: nao consegui marcar a tarefa como bloqueada no backlog: ${(e as Error).message}`);
    }
    return { phase: 'blocked', reason };
  }
}

const round = (usd: number) => Math.round(usd * 10_000) / 10_000;

/** Rounds of cross-area requests one attempt may take before it is a plan problem. */
const MAX_REQUEST_ROUNDS = 4;

const SOURCES: Record<DesignSource, string> = { figma: 'do Figma', 'claude-design': 'do Claude Design', images: 'em imagens' };

const pct = (share: number) => `${(share * 100).toFixed(2)}%`;

function visualSummary(visual: VisualResult): string {
  const mark = (f: VisualResult['frames'][number]) => (!f.ok ? ' ✗' : f.accepted ? ` aceita ate ${pct(f.accepted.maxMismatch)}` : '');
  return `${visual.frames.map((f) => `${f.name} ${pct(f.mismatch)}${mark(f)}`).join(', ')} (limite ${pct(visual.maxMismatch)})`;
}

/** For the Tech-lead's plan: a design is on the table, and what the Front-end will need from the others. */
function designNote(bundle: DesignBundle): string {
  const screens = bundle.frames.map((f) => `${f.name} ${f.width}×${f.height}`).join(', ');
  return `The task comes with a design (${bundle.source}: ${screens}) that the front-end specialist implements pixel perfect. Plan the data and contracts the screens need; leave their look to the design.`;
}

const PURPOSES: Record<string, string> = {
  refine: 'refinar a demanda',
  implement: 'implementar',
  review: 'revisar a propria area',
  fix: 'corrigir',
  request: 'atender o pedido de outra area',
  document: 'documentar',
};

/** The API refusals that come from outside the task and pass on their own, or once the Caique acts. */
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
function prBody(task: Task, state: TaskState): string {
  const verifyLines = state.lastVerify?.steps.map((s) => `- \`${s.command}\`: ${s.ok ? 'ok' : 'falhou'}`).join('\n') ?? '';
  return `${state.docs?.pr_body.trim() ?? task.brief}

---
**Equipe Aetherius** · tarefa ${task.meta.id} · **rascunho: revisar antes de mergear**

**Verificação**
${verifyLines}${state.lastVerify?.flaky.length ? `\n\nInstáveis (passaram na segunda): ${state.lastVerify.flaky.join(', ')}` : ''}${
    state.lastVisual && state.design ? `\n\n**Fidelidade ao design** (${SOURCES[state.design.source]})\n${visualSummary(state.lastVisual)}` : ''
  }

**Revisão**
${state.reviewSummary ?? ''}

${formatFindings(state.lastFindings)}

Rodadas de correção: ${state.iteration} · Custo: US$ ${state.spentUsd.toFixed(2)}`;
}

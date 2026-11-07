#!/usr/bin/env -S npx tsx
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { sandboxEnv, SdkRunner } from './agents/runner.ts';
import { browserAvailable } from './design/browser.ts';
import { designKit } from './design/kit.ts';
import { loadConfig, type TeamConfig } from './config.ts';
import { Budget, localDay } from './infra/budget.ts';
import { checkApi } from './infra/api-check.ts';
import { exec } from './infra/exec.ts';
import { hubDirectory, HttpTeamHub, NullHub, type HubDirectory, type TeamHub } from './infra/hub.ts';
import { teamAgents } from './agents/roles.ts';
import { acceptDesignScreen } from './pipeline/accept-design.ts';
import { resumeTask } from './pipeline/resume-task.ts';
import { runIntake } from './pipeline/intake.ts';
import { refineRequest } from './pipeline/request.ts';
import { watch } from './pipeline/watch.ts';
import { runQueue } from './pipeline/queue.ts';
import { runTask, type RunDeps, type RunOutcome } from './pipeline/run-task.ts';
import { StateStore } from './tasks/state-store.ts';
import { FileTaskStore, HubTaskStore, type TaskStore } from './tasks/store.ts';
import { listTasks, nextTask } from './tasks/task-file.ts';

const ROOT = resolve(import.meta.dirname, '..');
const TASKS = join(ROOT, 'tasks');
const STATE = join(ROOT, 'state');
const HUB_FILE = join(STATE, 'hub.json');
/** Stands in for the user's config dirs in everything that runs the agents' code (see sandboxEnv). */
const SANDBOX = join(STATE, 'agent-sandbox');

const log = (msg: string) => console.log(`[${new Date().toLocaleTimeString('pt-BR')}] ${msg}`);

/**
 * One hub token per team agent, by slug. Reads the phase-1 file too, where the
 * single `{ token }` was the orchestrator's — now the Tech-lead's.
 */
function hubTokens(config: TeamConfig): Record<string, string> {
  if (!existsSync(HUB_FILE)) return {};
  const raw = JSON.parse(readFileSync(HUB_FILE, 'utf8')) as { token?: string; agents?: Record<string, string> };
  return raw.agents ?? (raw.token ? { [config.hub.agentSlug]: raw.token } : {});
}

function makeHubs(config: TeamConfig, disabled: boolean): HubDirectory {
  if (disabled) return () => new NullHub();
  const tokens = hubTokens(config);
  const missing = Object.values(teamAgents(config.hub.agentSlug)).filter((a) => !tokens[a.slug]);
  if (missing.length) log(`sem token no hub para ${missing.map((a) => a.name).join(', ')}: rode \`pnpm run team hub-connect\`. Esses nao reportam.`);
  return hubDirectory(config.hub.url, tokens, (m) => log(m));
}

/** The team's backlog channel, as the Tech-lead: the one agent that owns the board. */
function teamHub(config: TeamConfig): TeamHub {
  const token = hubTokens(config)[config.hub.agentSlug];
  if (!token) throw new Error('sem token do Tech-lead no hub: rode `pnpm run team hub-connect`, ou use --no-hub para o backlog em arquivos');
  return new HttpTeamHub(config.hub.url, token, (m) => log(m));
}

/** The hub's board; the phase-1 files with --no-hub. */
function makeTasks(config: TeamConfig, noHub: boolean): TaskStore {
  return noHub ? new FileTaskStore(TASKS) : new HubTaskStore(teamHub(config));
}

function apiKeyOf(config: TeamConfig): string {
  const apiKey = process.env[config.apiKeyEnv];
  if (!apiKey) throw new Error(`defina ${config.apiKeyEnv} com a chave de API da equipe`);
  return apiKey;
}

const sdkRunner = (config: TeamConfig) => new SdkRunner(apiKeyOf(config), SANDBOX);

/**
 * What a task run needs, the same for `run` and `watch`: the sandbox for the
 * commands that run the agents' code, and the design kit — which downloads
 * what the owner uploaded with a request when there is a hub.
 */
function runDeps(config: TeamConfig, opts: { noHub: boolean; push: boolean }): { deps: RunDeps; team: TeamHub | null } {
  const team = opts.noHub ? null : teamHub(config);
  const deps: RunDeps = {
    config,
    runner: sdkRunner(config),
    hubs: makeHubs(config, opts.noHub),
    store: new StateStore(STATE),
    budget: new Budget(STATE, config.budget),
    tasks: team ? new HubTaskStore(team) : new FileTaskStore(TASKS),
    tasksDir: TASKS,
    push: opts.push,
    log,
    commandEnv: sandboxEnv(SANDBOX),
    design: designKit({
      env: sandboxEnv(SANDBOX),
      figmaToken: process.env[config.figma.tokenEnv] ?? null,
      figmaTokenEnv: config.figma.tokenEnv,
      cacheDir: join(STATE, 'design-cache'),
      evidenceDir: join(STATE, 'visual'),
      browser: config.visual.browser,
      maxMismatch: config.visual.maxMismatch,
      resolve: team ? (ref) => team.downloadDesign(ref, join(STATE, 'design-uploads')) : undefined,
    }),
  };
  return { deps, team };
}

async function cmdRun(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      push: { type: 'boolean', default: false },
      task: { type: 'string' },
      all: { type: 'boolean', default: false },
      'no-hub': { type: 'boolean', default: false },
    },
  });
  const config = await loadConfig(join(ROOT, 'team.config.ts'));
  const { deps } = runDeps(config, { noHub: values['no-hub'], push: values.push });

  if (values.all) {
    const { ran, stopped } = await runQueue(deps);
    for (const { id, outcome } of ran) log(`${id}: ${describeOutcome(outcome)}`);
    log(`fila parou: ${stopped} · ${ran.length} tarefa(s) nesta rodada`);
    if (ran.some((r) => r.outcome.phase === 'blocked')) process.exitCode = 2;
    return;
  }

  const tasks = await deps.tasks.list();
  const task = values.task ? tasks.find((t) => t.meta.id === values.task) : nextTask(tasks);
  if (!task) {
    log(values.task ? `tarefa ${values.task} nao encontrada` : 'nada no backlog');
    return;
  }
  log(`${task.meta.id}: ${task.meta.title} (${task.meta.project}, complexidade ${task.meta.complexity ?? 'a definir pelo Tasks'})`);
  const outcome = await runTask(task, deps);
  log(`resultado: ${describeOutcome(outcome)}`);
  if (outcome.phase === 'blocked') process.exitCode = 2;
}

/**
 * The team as a service: it hears about new requests over the hub's socket,
 * details them with the Tech-lead, and works the board on its own. Ctrl+C once
 * stops taking new work (what is running finishes); twice exits now, and the
 * next watch resumes from the saved state.
 */
async function cmdWatch(args: string[]) {
  const { values } = parseArgs({ args, options: { push: { type: 'boolean', default: false } } });
  const config = await loadConfig(join(ROOT, 'team.config.ts'));
  // The same run dependencies as `run`: a watched task gets the sandbox and the design kit too.
  const { deps, team: hub } = runDeps(config, { noHub: false, push: values.push });
  const team = hub!;
  const { runner, hubs, budget, tasks } = deps;

  const stop = new AbortController();
  process.on('SIGINT', () => {
    if (stop.signal.aborted) process.exit(130);
    log('parando: termino o que esta rodando e saio (Ctrl+C de novo sai agora)');
    stop.abort();
  });

  log(`equipe de plantao em ${config.hub.url} · teto do dia US$ ${config.budget.perDayUsd} · por pedido US$ ${config.budget.perRequestUsd}`);
  await watch({
    team,
    refine: (request) => refineRequest(request, { config, runner, hubs, team, tasks, budget, stateDir: STATE, log }),
    queue: () => runQueue(deps),
    log,
    signal: stop.signal,
  });
  log('equipe fora de plantao');
}

function describeOutcome(outcome: RunOutcome): string {
  if ('paused' in outcome) return `pausada em ${outcome.phase}: ${outcome.reason}`;
  if (outcome.phase === 'blocked') return `bloqueada: ${outcome.reason}`;
  if (outcome.phase === 'split') return `dividida em ${outcome.children.join(', ')}`;
  return `entregue${outcome.pr ? `: ${outcome.pr}` : ''}${outcome.doc ? ` · task doc ${outcome.doc}` : ''}`;
}

async function cmdIntake(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { project: { type: 'string' }, 'no-hub': { type: 'boolean', default: false } } });
  const [file] = positionals;
  if (!file || !values.project) throw new Error('uso: intake <lista.md> --project <projeto>');
  const config = await loadConfig(join(ROOT, 'team.config.ts'));
  const result = await runIntake(
    { file, text: readFileSync(file, 'utf8'), project: values.project },
    { config, runner: sdkRunner(config), hubs: makeHubs(config, values['no-hub']), budget: new Budget(STATE, config.budget), tasks: makeTasks(config, values['no-hub']) },
  );
  for (const t of result.created) {
    const who = t.meta.areas.length ? ` → ${t.meta.areas.join(', ')} · complexidade ${t.meta.complexity}` : '';
    log(`${t.meta.id} [${t.meta.status}] ${t.meta.title}${who}${t.meta.blocked_reason ? ` — ${t.meta.blocked_reason}` : ''}`);
  }
  for (const d of result.duplicates) log(`ja no backlog como ${d.id}: ${d.title}`);
  log(`Tech-lead: ${result.summary} (US$ ${result.costUsd.toFixed(2)})`);
  if (result.questions.length) log(`responda as perguntas no brief de cada tarefa e volte ela para o backlog no quadro`);
}

async function cmdTaskAdd(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      project: { type: 'string' },
      title: { type: 'string' },
      // No default: an unset complexity is the Tasks sub-agent's call, a set one is the Caique's.
      complexity: { type: 'string' },
      priority: { type: 'string', default: '3' },
      brief: { type: 'string' },
      'brief-file': { type: 'string' },
      // Repeatable: one Figma frame link per screen, or one Claude Design export / PNG folder.
      design: { type: 'string', multiple: true },
      viewport: { type: 'string', multiple: true },
      'no-hub': { type: 'boolean', default: false },
    },
  });
  if (!values.project || !values.title) {
    throw new Error('uso: task add --project <p> --title "<titulo>" [--brief "..." | --brief-file f] [--design <link|arquivo|pasta>]… [--viewport 1440x900]… [--complexity 1-5] [--priority 1-5]');
  }
  const config = await loadConfig(join(ROOT, 'team.config.ts'));
  const brief = values['brief-file'] ? readFileSync(values['brief-file'], 'utf8') : (values.brief ?? '');
  const task = await makeTasks(config, values['no-hub']).create({
    title: values.title,
    project: values.project,
    complexity: values.complexity ? Number(values.complexity) : null,
    priority: Number(values.priority),
    brief: brief.trim() || '_Escreva aqui o que precisa ser feito e como saber que ficou pronto._',
    design: values.design ?? [],
    design_viewports: values.viewport ?? [],
  });
  log(`criada ${task.meta.id}: ${task.meta.title}`);
}

/** The Caique resuming a blocked task where it stopped, once what blocked it is solved. */
async function cmdTaskResume(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { 'no-hub': { type: 'boolean', default: false } } });
  const [id] = positionals;
  if (!id) throw new Error('uso: task resume <T-id>');
  const config = await loadConfig(join(ROOT, 'team.config.ts'));
  const noHub = values['no-hub'];
  const { state, note } = await resumeTask({ store: new StateStore(STATE), tasks: makeTasks(config, noHub), id });
  const lead = teamAgents(config.hub.agentSlug)['tech-lead'].slug;
  await makeHubs(config, noHub)(lead).send({ externalId: `${id}#${state.attempt ?? 1}`, title: `${id} · ${state.title ?? id}` }, [
    { type: 'state', message: note },
  ]);
  log(`${id}: ${note}. A fila pega a tarefa na proxima passada.`);
}

/** The Caique accepting a screen's known difference: the blocked task goes back to the check with it. */
async function cmdDesignAccept(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { reason: { type: 'string' }, 'no-hub': { type: 'boolean', default: false } },
  });
  const [id, screen] = positionals;
  const reason = values.reason?.trim();
  if (!id || !screen || !reason) throw new Error('uso: design accept <T-id> <tela> --reason "<motivo>"');
  const config = await loadConfig(join(ROOT, 'team.config.ts'));
  const noHub = values['no-hub'];
  const { state, note } = await acceptDesignScreen({ store: new StateStore(STATE), tasks: makeTasks(config, noHub), id, screen, reason });
  // On the task's timeline in the Tech-lead, where the block was reported.
  const lead = teamAgents(config.hub.agentSlug)['tech-lead'].slug;
  await makeHubs(config, noHub)(lead).send({ externalId: `${id}#${state.attempt ?? 1}`, title: `${id} · ${state.title ?? id}` }, [
    { type: 'state', message: `${note}; volta para a checagem` },
  ]);
  log(`${id}: ${note}. A tarefa volta para a checagem na proxima passada da fila.`);
}

async function cmdStatus(args: string[]) {
  const { values } = parseArgs({ args, options: { 'no-hub': { type: 'boolean', default: false } } });
  const config = await loadConfig(join(ROOT, 'team.config.ts'));
  const store = new StateStore(STATE);
  const budget = new Budget(STATE, config.budget);
  console.log(`Gasto hoje (${localDay()}): US$ ${budget.spentToday().toFixed(2)} de ${config.budget.perDayUsd}`);
  for (const t of await makeTasks(config, values['no-hub']).list()) {
    const s = store.load(t.meta.id);
    const extra = s.phase === 'blocked' ? ` — ${s.blockedReason}` : s.worktree ? ` — ${s.worktree}` : '';
    console.log(`${t.meta.id} [${t.meta.status}/${s.phase}] ${t.meta.title} · US$ ${s.spentUsd.toFixed(2)} · voltas ${s.iteration}${extra}`);
  }
}

/**
 * Moves the phase-1 files to the hub's board, keeping their ids so the state
 * in state/<id>.json still matches. A task already on the board is skipped.
 */
async function cmdBacklogImport() {
  const config = await loadConfig(join(ROOT, 'team.config.ts'));
  const hub = new HubTaskStore(teamHub(config));
  const onBoard = new Set((await hub.list()).map((t) => t.meta.id));
  for (const file of listTasks(TASKS)) {
    if (onBoard.has(file.meta.id)) {
      log(`${file.meta.id} ja esta no quadro`);
      continue;
    }
    await hub.create({ ...file.meta, brief: file.brief });
    log(`${file.meta.id} [${file.meta.status}] ${file.meta.title} → quadro`);
  }
  log(`pronto. Os arquivos em ${TASKS} podem ser apagados; o lessons.md fica.`);
}

async function cmdDoctor() {
  const config = await loadConfig(join(ROOT, 'team.config.ts'));
  const checks: [string, boolean, string][] = [];
  const apiKey = process.env[config.apiKeyEnv];
  checks.push([`chave (${config.apiKeyEnv})`, Boolean(apiKey), 'defina a variavel de ambiente e abra um terminal novo']);
  if (apiKey) {
    // A real one-line request (well under US$ 0.0001): the only check that also catches an account without credit.
    const api = await checkApi(apiKey, config.models.sonnet);
    checks.push(['API aceita a chave e ha credito', api.ok, api.ok ? '' : `${api.reason} — veja Billing no Console`]);
  }
  const tokens = hubTokens(config);
  const team = Object.values(teamAgents(config.hub.agentSlug));
  const missing = team.filter((a) => !tokens[a.slug]);
  checks.push(['tokens do hub (6 agentes)', missing.length === 0, `faltam ${missing.map((a) => a.name).join(', ')}: rode \`pnpm run team hub-connect\``]);
  const techToken = tokens[config.hub.agentSlug];
  if (techToken) {
    const reach = await fetch(`${config.hub.url}/ingest/control`, { headers: { Authorization: `Bearer ${techToken}` } }).then((r) => r.ok).catch(() => false);
    checks.push([`hub em ${config.hub.url}`, reach, 'suba o hub (Plantão)']);
    if (reach) {
      const backlog = await fetch(`${config.hub.url}/ingest/team/requests?status=new`, { headers: { Authorization: `Bearer ${techToken}` } }).then((r) => r.status).catch(() => 0);
      checks.push(['backlog do hub', backlog === 200, backlog === 403 ? `o Tech-lead precisa estar no segmento "${config.hub.segment}" do hub` : `respondeu ${backlog}; o hub tem a migracao 0005?`]);
      const hubs = hubDirectory(config.hub.url, tokens, () => {});
      for (const agent of team.filter((a) => a.controllable && tokens[a.slug])) {
        const { desiredState } = await hubs(agent.slug).control();
        checks.push([`${agent.name} ligado`, desiredState === 'online', `esta ${desiredState} no hub`]);
      }
    }
  }
  const tool = async (cmd: string) => (await exec(cmd, { cwd: ROOT, timeoutMs: 30_000 })).code === 0;
  checks.push(['graphify', await tool('graphify --help'), 'instale o graphify (pip)']);
  checks.push([`navegador da checagem visual (${config.visual.browser})`, await browserAvailable(config.visual.browser), 'instale o Edge ou o Chrome']);
  // Optional: only Figma links need it; Claude Design exports and PNG folders do not.
  if (process.env[config.figma.tokenEnv]) checks.push([`token do Figma (${config.figma.tokenEnv})`, true, '']);
  else console.log(`info ${config.figma.tokenEnv} nao definido: tarefas com link do Figma vao bloquear (Claude Design e PNG funcionam sem ele)`);
  checks.push(['gh autenticado', await tool('gh auth status'), 'rode gh auth login (so necessario com --push)']);
  for (const [name, p] of Object.entries(config.projects)) {
    checks.push([`projeto ${name}: repo`, existsSync(join(p.repo, '.git')), `${p.repo} nao e um repo git`]);
    checks.push([`projeto ${name}: quality.json`, existsSync(join(p.repo, '.claude', 'quality.json')), 'crie .claude/quality.json no repo']);
  }
  for (const [name, ok, fix] of checks) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` — ${fix}`}`);
  if (checks.some(([, ok]) => !ok)) process.exitCode = 1;
}

/**
 * Puts the six Aetherius agents in the hub. Idempotent: an agent with a token
 * is only brought up to date (name, description, segment) — which is how the
 * phase-1 `team` becomes the Tech-lead without losing its history — and the
 * missing ones are registered. Needs the hub's API reachable and AGENT_HUB_ADMIN_TOKEN (the hub's local ADMIN_TOKEN).
 */
async function cmdHubConnect() {
  const config = await loadConfig(join(ROOT, 'team.config.ts'));
  const tokens = hubTokens(config);
  const admin = process.env.AGENT_HUB_ADMIN_TOKEN;
  if (!admin) throw new Error('defina AGENT_HUB_ADMIN_TOKEN com o ADMIN_TOKEN do .dev.vars do hub e rode de novo');
  const json = { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${admin}` };
  for (const agent of Object.values(teamAgents(config.hub.agentSlug))) {
    if (tokens[agent.slug]) {
      const res = await fetch(`${config.hub.url}/api/agents/${agent.slug}`, {
        method: 'PATCH',
        headers: json,
        body: JSON.stringify({ name: agent.name, description: agent.description, segment: config.hub.segment ?? null }),
      });
      if (!res.ok) throw new Error(`atualizar ${agent.name} falhou: ${res.status} ${await res.text()}`);
      log(`${agent.name} (${agent.slug}) atualizado`);
      continue;
    }
    const res = await fetch(`${config.hub.url}/api/agents`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({
        slug: agent.slug,
        name: agent.name,
        kind: 'runtime',
        project: 'agent-team',
        description: agent.description,
        segment: config.hub.segment,
        controllable: agent.controllable,
      }),
    });
    if (res.status === 409) throw new Error(`${agent.slug} ja existe no hub e o token so e mostrado uma vez; apague o agente no hub e rode de novo`);
    if (!res.ok) throw new Error(`registrar ${agent.name} falhou: ${res.status} ${await res.text()}`);
    tokens[agent.slug] = ((await res.json()) as { token: string }).token;
    // Saved after each one: a failure halfway keeps the tokens already issued.
    writeFileSync(HUB_FILE, JSON.stringify({ agents: tokens }, null, 2));
    log(`${agent.name} (${agent.slug}) registrado`);
  }
  writeFileSync(HUB_FILE, JSON.stringify({ agents: tokens }, null, 2));
  log(`tokens em ${HUB_FILE} (fora do git)`);
}

const [command, ...rest] = process.argv.slice(2);
const commands: Record<string, (a: string[]) => Promise<void>> = {
  run: cmdRun,
  watch: cmdWatch,
  'task': async (a) => {
    if (a[0] === 'add') return cmdTaskAdd(a.slice(1));
    if (a[0] === 'resume') return cmdTaskResume(a.slice(1));
    throw new Error('uso: task add … | task resume <T-id>');
  },
  intake: cmdIntake,
  design: async (a) => {
    if (a[0] !== 'accept') throw new Error('uso: design accept <T-id> <tela> --reason "<motivo>"');
    await cmdDesignAccept(a.slice(1));
  },
  status: cmdStatus,
  backlog: async (a) => {
    if (a[0] !== 'import') throw new Error('uso: backlog import');
    await cmdBacklogImport();
  },
  doctor: cmdDoctor,
  'hub-connect': cmdHubConnect,
};

const handler = command ? commands[command] : undefined;
if (!handler) {
  console.log('uso: team <watch [--push] | run [--all] [--push] [--task T-001] [--no-hub] | intake <lista.md> --project <p> | task add … | task resume <T-id> | design accept <T-id> <tela> --reason "…" | status | backlog import | doctor | hub-connect>');
  process.exitCode = 1;
} else {
  handler(rest).catch((err: Error) => {
    console.error(`erro: ${err.message}`);
    process.exitCode = 1;
  });
}

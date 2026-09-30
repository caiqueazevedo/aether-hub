#!/usr/bin/env -S npx tsx
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { SdkRunner } from './agents/runner.ts';
import { loadConfig, type TeamConfig } from './config.ts';
import { Budget, localDay } from './infra/budget.ts';
import { checkApi } from './infra/api-check.ts';
import { exec } from './infra/exec.ts';
import { slugify } from './infra/git.ts';
import { HttpHub, NullHub, type Hub } from './infra/hub.ts';
import { runTask } from './pipeline/run-task.ts';
import { StateStore } from './tasks/state-store.ts';
import { listTasks, nextTask, nextTaskId, TaskMeta, writeTask } from './tasks/task-file.ts';

const ROOT = resolve(import.meta.dirname, '..');
const TASKS = join(ROOT, 'tasks');
const STATE = join(ROOT, 'state');
const HUB_FILE = join(STATE, 'hub.json');

const log = (msg: string) => console.log(`[${new Date().toLocaleTimeString('pt-BR')}] ${msg}`);

function hubToken(): string | null {
  if (process.env.AGENT_TEAM_HUB_TOKEN) return process.env.AGENT_TEAM_HUB_TOKEN;
  if (existsSync(HUB_FILE)) return (JSON.parse(readFileSync(HUB_FILE, 'utf8')) as { token: string }).token;
  return null;
}

function makeHub(config: TeamConfig, disabled: boolean): Hub {
  if (disabled) return new NullHub();
  const token = hubToken();
  if (!token) {
    log('sem token do hub: rode `pnpm run team hub-connect` (ou use --no-hub). Seguindo sem reportar.');
    return new NullHub();
  }
  return new HttpHub(config.hub.url, token, (m) => log(m));
}

async function cmdRun(args: string[]) {
  const { values } = parseArgs({ args, options: { push: { type: 'boolean', default: false }, task: { type: 'string' }, 'no-hub': { type: 'boolean', default: false } } });
  const config = await loadConfig(join(ROOT, 'team.config.ts'));
  const apiKey = process.env[config.apiKeyEnv];
  if (!apiKey) throw new Error(`defina ${config.apiKeyEnv} com a chave de API da equipe`);

  const tasks = listTasks(TASKS);
  const task = values.task ? tasks.find((t) => t.meta.id === values.task) : nextTask(tasks);
  if (!task) {
    log(values.task ? `tarefa ${values.task} nao encontrada` : 'nada no backlog');
    return;
  }
  log(`${task.meta.id}: ${task.meta.title} (${task.meta.project}, complexidade ${task.meta.complexity})`);
  const outcome = await runTask(task, {
    config,
    runner: new SdkRunner(apiKey),
    hub: makeHub(config, values['no-hub']),
    store: new StateStore(STATE),
    budget: new Budget(STATE, config.budget),
    tasksDir: TASKS,
    push: values.push,
    log,
  });
  log(`resultado: ${JSON.stringify(outcome)}`);
  if (outcome.phase === 'blocked') process.exitCode = 2;
}

async function cmdTaskAdd(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      project: { type: 'string' },
      title: { type: 'string' },
      complexity: { type: 'string', default: '3' },
      priority: { type: 'string', default: '3' },
      brief: { type: 'string' },
      'brief-file': { type: 'string' },
    },
  });
  if (!values.project || !values.title) throw new Error('uso: task add --project <p> --title "<titulo>" [--brief "..." | --brief-file f] [--complexity 1-5] [--priority 1-5]');
  const brief = values['brief-file'] ? readFileSync(values['brief-file'], 'utf8') : (values.brief ?? '');
  const id = nextTaskId(listTasks(TASKS));
  const meta = TaskMeta.parse({ id, title: values.title, project: values.project, complexity: Number(values.complexity), priority: Number(values.priority) });
  const path = join(TASKS, `${id}-${slugify(values.title)}.md`);
  writeTask({ path, meta, brief: brief.trim() || '_Escreva aqui o que precisa ser feito e como saber que ficou pronto._' });
  log(`criada ${path}`);
}

async function cmdStatus() {
  const config = await loadConfig(join(ROOT, 'team.config.ts'));
  const store = new StateStore(STATE);
  const budget = new Budget(STATE, config.budget);
  console.log(`Gasto hoje (${localDay()}): US$ ${budget.spentToday().toFixed(2)} de ${config.budget.perDayUsd}`);
  for (const t of listTasks(TASKS)) {
    const s = store.load(t.meta.id);
    const extra = s.phase === 'blocked' ? ` — ${s.blockedReason}` : s.worktree ? ` — ${s.worktree}` : '';
    console.log(`${t.meta.id} [${t.meta.status}/${s.phase}] ${t.meta.title} · US$ ${s.spentUsd.toFixed(2)} · voltas ${s.iteration}${extra}`);
  }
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
  const token = hubToken();
  checks.push(['token do hub', Boolean(token), 'rode `pnpm run team hub-connect`']);
  if (token) {
    const control = await new HttpHub(config.hub.url, token, () => {}).control();
    const reach = await fetch(`${config.hub.url}/ingest/control`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.ok).catch(() => false);
    checks.push([`hub em ${config.hub.url}`, reach, 'suba o hub (pnpm dev em G:/agent-hub)']);
    checks.push([`estado do agente ${config.hub.agentSlug}`, control.desiredState === 'online', `esta ${control.desiredState}`]);
  }
  const tool = async (cmd: string) => (await exec(cmd, { cwd: ROOT, timeoutMs: 30_000 })).code === 0;
  checks.push(['graphify', await tool('graphify --help'), 'instale o graphify (pip)']);
  checks.push(['gh autenticado', await tool('gh auth status'), 'rode gh auth login (so necessario com --push)']);
  for (const [name, p] of Object.entries(config.projects)) {
    checks.push([`projeto ${name}: repo`, existsSync(join(p.repo, '.git')), `${p.repo} nao e um repo git`]);
    checks.push([`projeto ${name}: quality.json`, existsSync(join(p.repo, '.claude', 'quality.json')), 'crie .claude/quality.json no repo']);
  }
  for (const [name, ok, fix] of checks) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` — ${fix}`}`);
  if (checks.some(([, ok]) => !ok)) process.exitCode = 1;
}

/** Registers the orchestrator as a controllable runtime agent. Needs the hub's API reachable (local dev skips Access). */
async function cmdHubConnect() {
  const config = await loadConfig(join(ROOT, 'team.config.ts'));
  const res = await fetch(`${config.hub.url}/api/agents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      slug: config.hub.agentSlug,
      name: 'Equipe autônoma',
      kind: 'runtime',
      project: 'agent-team',
      description: 'Orquestrador: planner, dev, reviewer e supervisor levando tarefas do backlog até um PR rascunho.',
      segment: config.hub.segment,
    }),
  });
  if (res.status === 409) throw new Error(`o agente ${config.hub.agentSlug} ja existe e o token so e mostrado uma vez; apague-o no hub ou mude hub.agentSlug`);
  if (!res.ok) throw new Error(`registro falhou: ${res.status} ${await res.text()}`);
  const { token } = (await res.json()) as { token: string };
  writeFileSync(HUB_FILE, JSON.stringify({ token }));
  log(`agente ${config.hub.agentSlug} registrado; token salvo em ${HUB_FILE} (fora do git)`);
}

const [command, ...rest] = process.argv.slice(2);
const commands: Record<string, (a: string[]) => Promise<void>> = {
  run: cmdRun,
  'task': async (a) => {
    if (a[0] !== 'add') throw new Error('uso: task add …');
    await cmdTaskAdd(a.slice(1));
  },
  status: cmdStatus,
  doctor: cmdDoctor,
  'hub-connect': cmdHubConnect,
};

const handler = command ? commands[command] : undefined;
if (!handler) {
  console.log('uso: team <run [--push] [--task T-001] [--no-hub] | task add … | status | doctor | hub-connect>');
  process.exitCode = 1;
} else {
  handler(rest).catch((err: Error) => {
    console.error(`erro: ${err.message}`);
    process.exitCode = 1;
  });
}

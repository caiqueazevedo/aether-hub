import { basename, join } from 'node:path';
import { z } from 'zod';
import { compilePolicy, makeCanUseTool, PROFILES } from '../agents/permissions.ts';
import { SECRET_RULES, TECH_LEAD_INTAKE_PROMPT, teamAgents } from '../agents/roles.ts';
import type { AgentRunner } from '../agents/runner.ts';
import { EventBuffer, toEvents } from '../agents/stream-to-events.ts';
import type { TeamConfig } from '../config.ts';
import type { Budget } from '../infra/budget.ts';
import { slugify } from '../infra/git.ts';
import type { HubDirectory, HubRun } from '../infra/hub.ts';
import { listTasks, nextTaskId, TaskMeta, writeTask, type TaskFile } from '../tasks/task-file.ts';
import { AREAS, type Area, type AreaMap } from './areas.ts';
import { describeAreas } from './refine.ts';

const oneToFive = (n: number) => Math.min(5, Math.max(1, Math.round(n)));

export const IntakeItem = z.object({
  title: z.string().trim().min(3).max(120),
  brief: z.string().trim().min(1),
  areas: z.array(z.string()).transform((list) => [...new Set(list)].filter((a): a is Area => (AREAS as readonly string[]).includes(a))),
  complexity: z.number().transform(oneToFive),
  acceptance_criteria: z.array(z.string().trim().min(1)),
  priority: z.number().transform(oneToFive),
  question: z.string().trim(),
  design: z.array(z.string().trim().min(1)).default([]),
});

export type IntakeItem = z.infer<typeof IntakeItem>;

export const Intake = z.object({ summary: z.string(), tasks: z.array(IntakeItem) });

export const INTAKE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'tasks'],
  properties: {
    summary: { type: 'string', description: 'Portuguese (pt-BR): how you read and split the list, in at most three sentences.' },
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'brief', 'areas', 'complexity', 'acceptance_criteria', 'priority', 'question', 'design'],
        properties: {
          design: {
            type: 'array',
            items: { type: 'string' },
            description: 'Design references for this item, copied verbatim from the list: Figma frame links, a Claude Design export (.zip/.html) or a folder of PNGs. Empty if none.',
          },
          title: { type: 'string', description: 'Portuguese (pt-BR), imperative, at most 80 characters.' },
          brief: { type: 'string', description: 'Portuguese (pt-BR): what to do, with every detail the list gives (links, names, numbers), and how to know it is done.' },
          areas: { type: 'array', items: { type: 'string', enum: [...AREAS] }, description: 'Specialists the task needs; empty only when you cannot tell.' },
          complexity: { type: 'integer', minimum: 1, maximum: 5 },
          acceptance_criteria: { type: 'array', items: { type: 'string' }, description: 'Each verifiable by a test or a command.' },
          priority: { type: 'integer', minimum: 1, maximum: 5, description: '1 runs first.' },
          question: { type: 'string', description: 'Empty when the item is clear; otherwise the one question the owner must answer first.' },
        },
      },
    },
  },
} as const;

export function intakePrompt(input: { project: string; list: string; areaMap: string; existing: string[] }): string {
  return `# Work list for the project ${input.project}

${input.list.trim()}

## Areas of this project (who owns which paths)
${input.areaMap}

## Already in the backlog (do not repeat these)
${input.existing.length ? input.existing.map((t) => `- ${t}`).join('\n') : '- (empty)'}

Read the list, look at the repository where you need to judge areas and size, and
answer with the tasks in the required format.`;
}

export interface IntakeResult {
  created: TaskFile[];
  /** Items whose title is already a task, by the id of that task. */
  duplicates: { title: string; id: string }[];
  /** Created blocked, with the tech lead's question as the reason. */
  questions: TaskFile[];
}

/**
 * Writes the tech lead's reading of a list as backlog tasks. Code decides the
 * ids, the duplicates and the status: a clear item arrives refined (the Tasks
 * sub-agent is skipped); a vague one waits, blocked, for the Caique's answer.
 */
export function writeIntake(items: IntakeItem[], input: { project: string; source: string; tasksDir: string }): IntakeResult {
  const existing = listTasks(input.tasksDir);
  const byTitle = new Map(existing.map((t) => [slugify(t.meta.title, 120), t.meta.id]));
  const created: TaskFile[] = [];
  const duplicates: IntakeResult['duplicates'] = [];
  for (const item of items) {
    const key = slugify(item.title, 120);
    const dup = byTitle.get(key);
    if (dup) {
      duplicates.push({ title: item.title, id: dup });
      continue;
    }
    const id = nextTaskId([...existing, ...created]);
    const question = item.question || (item.areas.length ? '' : 'quais areas essa tarefa envolve?');
    const meta = TaskMeta.parse({
      id,
      title: item.title,
      project: input.project,
      priority: item.priority,
      source: input.source,
      design: item.design,
      ...(question
        ? { status: 'blocked', blocked_reason: `Tech-lead pergunta: ${question}` }
        : { complexity: item.complexity, areas: item.areas, criteria: item.acceptance_criteria }),
    });
    const task: TaskFile = { path: join(input.tasksDir, `${id}-${slugify(item.title)}.md`), meta, brief: item.brief };
    writeTask(task);
    created.push(task);
    byTitle.set(key, id);
  }
  return { created, duplicates, questions: created.filter((t) => t.meta.status === 'blocked') };
}

export interface IntakeDeps {
  config: TeamConfig;
  runner: AgentRunner;
  hubs: HubDirectory;
  budget: Budget;
  tasksDir: string;
  now?: () => number;
}

/**
 * The tech lead reads a list once and delegates: one Fable call per list, not
 * per task. It may read the project's repository (read-only) to judge areas
 * and size; everything it answers goes through writeIntake.
 */
export async function runIntake(
  input: { file: string; text: string; project: string },
  deps: IntakeDeps,
): Promise<IntakeResult & { costUsd: number; summary: string }> {
  const { config, budget } = deps;
  const project = config.projects[input.project];
  if (!project) throw new Error(`projeto desconhecido "${input.project}"`);
  const agents = teamAgents(config.hub.agentSlug);
  const hub = deps.hubs(agents['tech-lead'].slug);
  const { desiredState } = await hub.control();
  if (desiredState !== 'online') throw new Error(`o Tech-lead esta ${desiredState === 'off' ? 'desligado' : 'pausado'} no hub`);
  const available = budget.available(0);
  if (available <= 0) throw new Error(budget.exhausted(0) ?? 'sem orcamento');

  const source = basename(input.file);
  const run: HubRun = { externalId: `intake:${source}:${(deps.now ?? Date.now)()}`, title: `[intake] ${source}` };
  const buffer = new EventBuffer((events) => hub.send(run, events));
  await hub.send({ ...run, status: 'running' }, [{ type: 'stage', message: `Tech-lead lendo a lista ${source} (${input.project})` }]);
  const map: AreaMap = { areas: project.areas, shared: project.shared };
  let result;
  try {
    result = await deps.runner.run({
      role: 'tech-lead',
      purpose: 'intake',
      model: config.models.fable,
      effort: 'medium',
      systemAppend: TECH_LEAD_INTAKE_PROMPT,
      prompt: intakePrompt({
        project: input.project,
        list: input.text,
        areaMap: describeAreas(map),
        existing: listTasks(deps.tasksDir).map((t) => `${t.meta.id} ${t.meta.title} (${t.meta.status})`),
      }),
      cwd: project.repo,
      allowedTools: [],
      disallowedTools: SECRET_RULES,
      outputSchema: INTAKE_SCHEMA,
      maxBudgetUsd: available,
      maxTurns: config.maxTurns.techLead,
      signal: new AbortController().signal,
      canUseTool: makeCanUseTool({
        profile: PROFILES.readOnly('tech-lead'),
        root: project.repo,
        policy: compilePolicy(config.bash.allow, config.bash.deny),
        log: () => {},
      }),
      onMessage: (m) => buffer.push(...toEvents(m, project.repo)),
    });
  } finally {
    await buffer.close();
  }

  budget.record(result.sessionCostUsd);
  const cost = { costUsd: result.sessionCostUsd };
  if (result.isError || result.subtype !== 'success' || result.structured == null) {
    const why = `${result.errorKind ?? result.subtype}${result.text ? `: ${result.text.slice(0, 200)}` : ''}`;
    await hub.send({ ...run, status: 'failed', addUsage: cost, summary: why.slice(0, 300) }, []);
    throw new Error(`o Tech-lead nao leu a lista (${why})`);
  }
  const intake = Intake.parse(result.structured);
  const written = writeIntake(intake.tasks, { project: input.project, source, tasksDir: deps.tasksDir });

  const perArea = AREAS.map((a) => [agents[a].name, written.created.filter((t) => t.meta.areas.includes(a)).length] as const).filter(([, n]) => n > 0);
  const line = [
    `leu ${source}: ${written.created.length} tarefa(s)${perArea.length ? ` (${perArea.map(([name, n]) => `${name} ${n}`).join(', ')})` : ''}`,
    written.questions.length ? `${written.questions.length} com pergunta` : '',
    written.duplicates.length ? `${written.duplicates.length} ja no backlog` : '',
  ]
    .filter(Boolean)
    .join('; ');
  await hub.send({ ...run, status: 'done', addUsage: cost, summary: line }, [
    { type: 'stage', message: `Tech-lead ${line}`, payload: { summary: intake.summary, created: written.created.map((t) => t.meta.id), duplicates: written.duplicates } },
  ]);
  return { ...written, costUsd: result.sessionCostUsd, summary: intake.summary };
}

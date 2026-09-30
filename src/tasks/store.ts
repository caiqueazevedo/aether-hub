import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { slugify } from '../infra/git.ts';
import type { TeamHub } from '../infra/hub.ts';
import { AREAS, type Area } from '../pipeline/areas.ts';
import { listTasks, nextTaskId, readTask, TaskMeta, TaskStatus, writeTask } from './task-file.ts';

/** A backlog task, wherever it is kept. */
export interface Task {
  meta: TaskMeta;
  brief: string;
}

/** What a writer gives; the store picks the id unless one is given (the import of the old files keeps theirs). */
export type NewTask = { brief: string } & Partial<TaskMeta> & Pick<TaskMeta, 'title' | 'project'>;

/**
 * The backlog. The hub is the real one; the files are for tests and for
 * working without a hub. Everything that reads or moves tasks goes through
 * here, so the pipeline does not care which one it has.
 */
export interface TaskStore {
  list(): Promise<Task[]>;
  create(task: NewTask): Promise<Task>;
  update(task: Task, patch: Partial<TaskMeta>): Promise<Task>;
}

/** The phase-1 backlog: one markdown file per task, editable by hand. */
export class FileTaskStore implements TaskStore {
  constructor(readonly dir: string) {}

  async list(): Promise<Task[]> {
    return listTasks(this.dir);
  }

  async create(input: NewTask): Promise<Task> {
    const { brief, ...fields } = input;
    const meta = TaskMeta.parse({ ...fields, id: fields.id ?? nextTaskId(listTasks(this.dir)) });
    const task = { path: join(this.dir, `${meta.id}-${slugify(meta.title)}.md`), meta, brief };
    writeTask(task);
    return task;
  }

  async update(task: Task, patch: Partial<TaskMeta>): Promise<Task> {
    const file = readdirSync(this.dir).find((f) => f.startsWith(`${task.meta.id}-`) || f === `${task.meta.id}.md`);
    if (!file) throw new Error(`${task.meta.id}: arquivo da tarefa nao encontrado em ${this.dir}`);
    const current = readTask(join(this.dir, file));
    const next = { ...current, meta: TaskMeta.parse({ ...current.meta, ...patch }) };
    writeTask(next);
    return next;
  }
}

/** A task as the hub sends it (camelCase, its own columns). */
export interface BoardTask {
  id: string;
  requestId: string | null;
  project: string;
  title: string;
  brief: string;
  complexity: number | null;
  areas: string[];
  criteria: string[];
  parent: string | null;
  source: string | null;
  priority: number;
  status: string;
  branch: string | null;
  pr: string | null;
  costUsd: number;
  blockedReason: string | null;
  /** Absent on a hub before migration 0006. */
  design?: string[];
  designViewports?: string[];
}

export function fromBoard(t: BoardTask): Task {
  return {
    meta: TaskMeta.parse({
      id: t.id,
      title: t.title,
      project: t.project,
      complexity: t.complexity,
      // An area this orchestrator does not know is dropped, not fatal: the Tasks sub-agent fills the gap.
      areas: t.areas.filter((a): a is Area => (AREAS as readonly string[]).includes(a)),
      criteria: t.criteria,
      parent: t.parent,
      source: t.source,
      priority: t.priority,
      status: TaskStatus.catch('backlog').parse(t.status),
      branch: t.branch,
      pr: t.pr,
      cost_usd: t.costUsd,
      blocked_reason: t.blockedReason,
      design: t.design ?? [],
      design_viewports: t.designViewports ?? [],
    }),
    brief: t.brief,
  };
}

const PATCH_KEYS: Partial<Record<keyof TaskMeta, string>> = {
  complexity: 'complexity',
  areas: 'areas',
  criteria: 'criteria',
  priority: 'priority',
  status: 'status',
  branch: 'branch',
  pr: 'pr',
  cost_usd: 'costUsd',
  blocked_reason: 'blockedReason',
  design: 'design',
  design_viewports: 'designViewports',
};

export function toBoardPatch(patch: Partial<TaskMeta>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    const wire = PATCH_KEYS[key as keyof TaskMeta];
    if (wire) out[wire] = value;
  }
  return out;
}

/**
 * The backlog in the hub. Unlike reporting, this does not fail open: a task
 * whose status cannot be written must not run, or two runs could take it.
 */
export class HubTaskStore implements TaskStore {
  constructor(private readonly hub: TeamHub) {}

  async list(): Promise<Task[]> {
    return (await this.hub.tasks()).map(fromBoard);
  }

  async create(input: NewTask): Promise<Task> {
    const { brief, ...m } = input;
    const created = await this.hub.createTask({
      ...(m.id ? { id: m.id } : {}),
      project: m.project,
      title: m.title,
      brief,
      complexity: m.complexity ?? null,
      areas: m.areas ?? [],
      criteria: m.criteria ?? [],
      parent: m.parent ?? null,
      source: m.source ?? null,
      priority: m.priority ?? 3,
      status: m.status ?? 'backlog',
      branch: m.branch ?? null,
      pr: m.pr ?? null,
      costUsd: m.cost_usd ?? 0,
      blockedReason: m.blocked_reason ?? null,
      design: m.design ?? [],
      designViewports: m.design_viewports ?? [],
    });
    return fromBoard(created);
  }

  async update(task: Task, patch: Partial<TaskMeta>): Promise<Task> {
    const body = toBoardPatch(patch);
    if (!Object.keys(body).length) return task;
    return fromBoard(await this.hub.patchTask(task.meta.id, body));
  }
}

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { AREAS } from '../pipeline/areas.ts';

// The backlog is plain markdown files: frontmatter the orchestrator reads and
// updates, and a brief the Caique writes. Editable by hand, reviewable in git.

/** `split`: the Tasks sub-agent broke it into child tasks; the children carry the work. */
export const TaskStatus = z.enum(['backlog', 'in_progress', 'done', 'blocked', 'split']);

export const TaskMeta = z.object({
  id: z.string().regex(/^T-\d{3,}$/),
  title: z.string().min(3),
  project: z.string().min(1),
  /**
   * 1–2: the specialist runs on Sonnet and no plan is made (single area);
   * 3+: Opus, and the Tech-lead plans. Null lets the Tasks sub-agent decide.
   */
  complexity: z.number().int().min(1).max(5).nullable().default(null),
  /** Filled by the Tasks sub-agent: which specialists the task needs. */
  areas: z.array(z.enum(AREAS)).default([]),
  /** Filled by the Tasks sub-agent when the brief did not say how to know it is done. */
  criteria: z.array(z.string()).default([]),
  /** Set on tasks the Tasks sub-agent split off a larger demand. */
  parent: z.string().nullable().default(null),
  /** The list file the Tech-lead read this task from (intake). */
  source: z.string().nullable().default(null),
  /**
   * The design to implement, pixel perfect: Figma frame links (one per
   * screen), or the .zip/.html a Claude Design export gives, or a folder of
   * PNGs. The Front-end takes it; the visual check holds it to it.
   */
  design: z.array(z.string().min(1)).default([]),
  /** For an HTML design (Claude Design): the widths to render it at, as `1440x900`. */
  design_viewports: z.array(z.string().regex(/^\d{2,5}x\d{2,5}$/)).default([]),
  /** Lower runs first. */
  priority: z.number().int().min(1).max(5).default(3),
  status: TaskStatus.default('backlog'),
  branch: z.string().nullable().default(null),
  pr: z.string().nullable().default(null),
  cost_usd: z.number().default(0),
  blocked_reason: z.string().nullable().default(null),
});

export type TaskMeta = z.infer<typeof TaskMeta>;

export interface TaskFile {
  path: string;
  meta: TaskMeta;
  brief: string;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export function parseTask(path: string, text: string): TaskFile {
  const m = FRONTMATTER.exec(text);
  if (!m) throw new Error(`${path}: sem frontmatter`);
  const meta = TaskMeta.parse(parse(m[1]));
  return { path, meta, brief: m[2].trim() };
}

export function serializeTask(task: TaskFile): string {
  return `---\n${stringify(task.meta).trimEnd()}\n---\n\n${task.brief}\n`;
}

export function readTask(path: string): TaskFile {
  return parseTask(path, readFileSync(path, 'utf8'));
}

export function writeTask(task: TaskFile): void {
  writeFileSync(task.path, serializeTask(task));
}

export function updateTask(task: TaskFile, patch: Partial<TaskMeta>): TaskFile {
  const next = { ...task, meta: TaskMeta.parse({ ...task.meta, ...patch }) };
  writeTask(next);
  return next;
}

export function listTasks(dir: string): TaskFile[] {
  return readdirSync(dir)
    .filter((f) => /^T-\d+.*\.md$/.test(f))
    .map((f) => readTask(join(dir, f)));
}

/** Next task to run: a task already in progress resumes first, then backlog by priority and id. */
export function nextTask(tasks: TaskFile[]): TaskFile | null {
  const resumable = tasks.find((t) => t.meta.status === 'in_progress');
  if (resumable) return resumable;
  const queue = tasks.filter((t) => t.meta.status === 'backlog');
  queue.sort((a, b) => a.meta.priority - b.meta.priority || a.meta.id.localeCompare(b.meta.id));
  return queue[0] ?? null;
}

export function nextTaskId(tasks: TaskFile[]): string {
  const max = tasks.reduce((n, t) => Math.max(n, Number(t.meta.id.slice(2))), 0);
  return `T-${String(max + 1).padStart(3, '0')}`;
}

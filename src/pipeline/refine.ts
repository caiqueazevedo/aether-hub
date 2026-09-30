import { join } from 'node:path';
import { z } from 'zod';
import { slugify } from '../infra/git.ts';
import { listTasks, nextTaskId, TaskMeta, writeTask, type TaskFile } from '../tasks/task-file.ts';
import { AREAS, type Area, type AreaMap } from './areas.ts';

const SplitItem = z.object({
  title: z.string().min(3),
  brief: z.string().min(1),
  areas: z.array(z.enum(AREAS)).min(1),
  complexity: z.number().int().min(1).max(5),
  acceptance_criteria: z.array(z.string()),
});

export const Refinement = z.object({
  ready: z.boolean(),
  /** What to ask the Caique when the demand cannot be worked on as written. */
  question: z.string(),
  acceptance_criteria: z.array(z.string()),
  areas: z.array(z.enum(AREAS)),
  complexity: z.number().int().min(1).max(5),
  split: z.array(SplitItem),
});

export type Refinement = z.infer<typeof Refinement>;

export const REFINEMENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ready', 'question', 'acceptance_criteria', 'areas', 'complexity', 'split'],
  properties: {
    ready: { type: 'boolean', description: 'False only when the team cannot start without an answer from the owner.' },
    question: { type: 'string', description: 'The one question for the owner when not ready; empty string otherwise.' },
    acceptance_criteria: { type: 'array', items: { type: 'string' }, description: 'How to know it is done; each verifiable by a test or command.' },
    areas: { type: 'array', items: { type: 'string', enum: [...AREAS] }, description: 'Specialists the task needs.' },
    complexity: { type: 'integer', minimum: 1, maximum: 5 },
    split: {
      type: 'array',
      description: 'Only when the demand holds independent deliveries that deserve separate pull requests; otherwise empty.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'brief', 'areas', 'complexity', 'acceptance_criteria'],
        properties: {
          title: { type: 'string' },
          brief: { type: 'string' },
          areas: { type: 'array', items: { type: 'string', enum: [...AREAS] } },
          complexity: { type: 'integer', minimum: 1, maximum: 5 },
          acceptance_criteria: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
} as const;

export type RefineVerdict =
  | { kind: 'ask'; question: string }
  | { kind: 'split'; items: z.infer<typeof SplitItem>[] }
  | { kind: 'go'; areas: Area[]; criteria: string[]; complexity: number };

/**
 * What the code does with the Tasks sub-agent's answer. The Caique's own
 * choices win: a complexity or criteria he wrote are kept.
 */
export function judgeRefinement(raw: unknown, meta: Pick<TaskMeta, 'complexity' | 'criteria' | 'areas' | 'design'>): RefineVerdict {
  const r = Refinement.parse(raw);
  if (!r.ready) return { kind: 'ask', question: r.question.trim() || 'a demanda precisa de mais detalhes' };
  // A design is one deliverable, checked screen by screen against its references: never split, always the Front-end's.
  const design = meta.design.length > 0;
  if (r.split.length >= 2 && !design) return { kind: 'split', items: r.split };
  const areas = withDesign(meta.areas.length ? meta.areas : [...new Set(r.areas)], design);
  if (!areas.length) return { kind: 'ask', question: 'nao ficou claro qual especialista faz esta tarefa (front-end, back-end ou cloud)' };
  const criteria = meta.criteria.length ? meta.criteria : r.acceptance_criteria.filter((c) => c.trim());
  return { kind: 'go', areas, criteria, complexity: meta.complexity ?? r.complexity };
}

/** A task already refined (by the Caique, or as a split child) skips the sub-agent. */
/** With a design the Front-end is always in, and first among the areas that consume what others produce. */
export function withDesign(areas: Area[], design: boolean): Area[] {
  return design && !areas.includes('front-end') ? [...areas, 'front-end'] : areas;
}

export function alreadyRefined(meta: TaskMeta): boolean {
  return meta.areas.length > 0 && meta.criteria.length > 0 && meta.complexity !== null;
}

/** Writes the child tasks of a split demand, after the current last id, keeping the parent's priority. */
export function writeChildren(parent: TaskFile, items: z.infer<typeof SplitItem>[], tasksDir: string): TaskFile[] {
  // A retry after a crash between writing the children and closing the parent must not write them twice.
  const existing = listTasks(tasksDir).filter((t) => t.meta.parent === parent.meta.id);
  if (existing.length) return existing;
  const children: TaskFile[] = [];
  for (const item of items) {
    const id = nextTaskId([...listTasks(tasksDir), ...children]);
    const child: TaskFile = {
      path: join(tasksDir, `${id}-${slugify(item.title)}.md`),
      meta: TaskMeta.parse({
        id,
        title: item.title,
        project: parent.meta.project,
        complexity: item.complexity,
        areas: [...new Set(item.areas)],
        criteria: item.acceptance_criteria,
        parent: parent.meta.id,
        priority: parent.meta.priority,
      }),
      brief: `${item.brief.trim()}\n\n_Parte de ${parent.meta.id}: ${parent.meta.title}._`,
    };
    writeTask(child);
    children.push(child);
  }
  return children;
}

export function describeAreas(map: AreaMap): string {
  return AREAS.map((a) => `- ${a}: ${map.areas[a].join(', ') || '(no paths)'}`).join('\n') + `\n- shared (any specialist): ${map.shared.join(', ')}`;
}

export function refinePrompt(input: { title: string; brief: string; areaMap: string; complexity: number | null }): string {
  return `# Demand: ${input.title}

${input.brief}

## Who owns what in this repository
${input.areaMap}
${input.complexity ? `\nThe owner already rated the complexity ${input.complexity}; keep it.\n` : ''}
Read what you need (Glob, Grep, Read) to understand the demand, then return the refinement in the required format.`;
}

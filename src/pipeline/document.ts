import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { z } from 'zod';
import { slugify } from '../infra/git.ts';
import type { Transition } from '../tasks/state-store.ts';

/** The types the workspace site accepts; anything else fails its build (platform/src/content/config.ts). */
export const DOC_TYPES = ['feature', 'bugfix', 'hotfix', 'refactor', 'enhancement', 'task', 'release', 'audit'] as const;

export const DocRecord = z.object({
  /** English kebab-case, the task folder name. */
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/),
  /** One of the project's existing feature folders in the workspace, or `geral`. */
  funcionalidade: z.string().min(1),
  type: z.enum(DOC_TYPES),
  problem: z.string().min(1),
  solution: z.string().min(1),
  technical: z.string().min(1),
  pr_body: z.string().min(1),
});

export type DocRecord = z.infer<typeof DocRecord>;

const RawDoc = DocRecord.extend({ slug: z.string(), funcionalidade: z.string(), type: z.string() });

/**
 * The sub-agent's record, made safe by code rather than rejected after the
 * whole task was paid for: a slug the site can route, a feature folder that
 * already exists (a new one would show up in the published workspace), and a
 * type the site's schema accepts.
 */
export function normalizeDoc(raw: unknown, input: { folders: string[]; title: string }): DocRecord {
  const r = RawDoc.parse(raw);
  const funcionalidade = r.funcionalidade.trim();
  return DocRecord.parse({
    ...r,
    slug: slugify(r.slug, 60) || slugify(input.title, 60) || 'task',
    funcionalidade: input.folders.includes(funcionalidade) ? funcionalidade : 'geral',
    type: (DOC_TYPES as readonly string[]).includes(r.type) ? r.type : 'task',
  });
}

export function docSchema(folders: string[]) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['slug', 'funcionalidade', 'type', 'problem', 'solution', 'technical', 'pr_body'],
    properties: {
      slug: { type: 'string', description: 'English kebab-case, at most 60 characters, e.g. show-today-cost-in-agent-header.' },
      funcionalidade: { type: 'string', enum: folders },
      type: { type: 'string', enum: [...DOC_TYPES] },
      problem: { type: 'string', description: 'Portuguese (pt-BR): what had to be solved and why.' },
      solution: { type: 'string', description: 'Portuguese (pt-BR): the approach, at a high level.' },
      technical: { type: 'string', description: 'Portuguese (pt-BR): decisions, files touched, gotchas, trade-offs.' },
      pr_body: { type: 'string', description: 'Portuguese (pt-BR) markdown for the pull request.' },
    },
  };
}

/** The project's existing feature folders in the workspace: what the sub-agent may pick from. */
export function featureFolders(workspace: string): string[] {
  if (!existsSync(workspace)) return ['geral'];
  const dirs = readdirSync(workspace).filter((d) => statSync(join(workspace, d)).isDirectory());
  return dirs.includes('geral') ? dirs : ['geral', ...dirs];
}

const saoPaulo = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
const stamp = (ts: number) => saoPaulo.format(ts);
const day = (ts: number) => stamp(ts).slice(0, 10);

export interface TaskDocFacts {
  taskId: string;
  title: string;
  project: string;
  stack: string | null;
  commits: string[];
  pr: string | null;
  costUsd: number;
  iterations: number;
  history: Transition[];
  now: number;
}

/**
 * The task doc in the owner's template. The sub-agent writes the prose;
 * everything that is a fact — dates, commits, PR, cost, the timeline — comes
 * from the orchestrator's own records, never from the model.
 */
export function renderTaskDoc(doc: DocRecord, facts: TaskDocFacts): string {
  const started = facts.history[0]?.at ?? facts.now;
  const frontmatter = stringify({
    title: facts.title,
    type: doc.type,
    status: 'done',
    start_date: day(started),
    end_date: day(facts.now),
    project: facts.project,
    funcionalidade: doc.funcionalidade,
    // The site takes a string or no key at all; null fails its build.
    ...(facts.stack ? { stack: facts.stack } : {}),
    coverage: null,
    refs: { task: facts.taskId, commits: facts.commits, pr: facts.pr },
  }).trimEnd();
  const timeline = facts.history.map((h) => `- **${stamp(h.at)}** — ${h.from} → ${h.to}: ${h.reason.replace(/\s+/g, ' ').slice(0, 200)}`);
  timeline.push(`- **${stamp(facts.now)}** — Entregue pela equipe Aetherius · ${facts.iterations} rodada(s) de correção · US$ ${facts.costUsd.toFixed(2)}`);
  return `---\n${frontmatter}\n---\n\n## Problema\n\n${doc.problem.trim()}\n\n## Solução\n\n${doc.solution.trim()}\n\n## Descrição Técnica\n\n${doc.technical.trim()}\n\n## Timeline\n\n${timeline.join('\n')}\n`;
}

/**
 * Writes the doc under <workspace>/<funcionalidade>/<slug>/index.md, creating
 * the feature folder's own index the way the owner's /plan does, and never
 * overwriting an existing task doc (a suffix is added instead).
 */
export function writeTaskDoc(workspace: string, doc: DocRecord, content: string): string {
  const feature = join(workspace, doc.funcionalidade);
  if (!existsSync(feature)) {
    mkdirSync(feature, { recursive: true });
    const name = doc.funcionalidade.charAt(0).toUpperCase() + doc.funcionalidade.slice(1);
    writeFileSync(join(feature, 'index.md'), `---\ntitle: ${name}\ndescription: Tasks de ${doc.funcionalidade}\n---\n\n# ${doc.funcionalidade}\n\n_Tasks aparecem como sub-páginas._\n`);
  }
  let dir = join(feature, doc.slug);
  for (let n = 2; existsSync(dir); n++) dir = join(feature, `${doc.slug}-${n}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'index.md');
  writeFileSync(file, content);
  return file;
}

export function docPrompt(input: {
  taskId: string;
  title: string;
  brief: string;
  criteria: string[];
  planText: string;
  diffStat: string;
  verifyText: string;
  reviewSummary: string;
  folders: string[];
  docsGlobs: string[];
}): string {
  return `# Document task ${input.taskId}: ${input.title}

## Brief
${input.brief}

## Acceptance criteria
${input.criteria.map((c) => `- ${c}`).join('\n')}

## Plan
${input.planText}

## What changed (git diff --stat against the base)
\`\`\`
${input.diffStat}
\`\`\`

## Checks
${input.verifyText}

## Review
${input.reviewSummary}

## Your two jobs
1. Repository docs: if this change alters behaviour that users or developers rely on,
   update the docs you own (${input.docsGlobs.join(', ')}) in this worktree and commit
   ("docs: ..."). If nothing needs documenting, change nothing.
2. Return the task record in the required format, in Brazilian Portuguese, concise and
   factual. For "funcionalidade" pick one of: ${input.folders.join(', ')}.`;
}

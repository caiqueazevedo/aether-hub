import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

const Project = z.object({
  /** Absolute path of the repository the team works on. */
  repo: z.string().min(1),
  /** Branch every task starts from. The team never writes to it. */
  base: z.string().min(1),
  /** Commands run once in a fresh worktree, in order (install dependencies…). */
  setup: z.array(z.string()).default([]),
  /** Which quality.json steps gate a task. Build is usually too slow to run on every loop. */
  verify: z.array(z.enum(['lint', 'typecheck', 'test', 'e2e', 'build'])).default(['lint', 'typecheck', 'test']),
  /**
   * Who owns which paths (globs, repo-relative). A specialist edits only its
   * area and `shared`; failing checks are routed by these same globs.
   */
  areas: z.object({
    'front-end': z.array(z.string()).default([]),
    'back-end': z.array(z.string()).default([]),
    cloud: z.array(z.string()).default([]),
  }),
  shared: z.array(z.string()).default(['package.json', 'pnpm-lock.yaml']),
  /** The Documentation sub-agent's repo docs; only it edits these. */
  docs: z.array(z.string()).default(['README.md', 'docs/**', '*.md']),
  /** This project's folder in the ai-workspace, where task docs are written (…/content/projetos/<projeto>). */
  workspace: z.string().nullable().default(null),
  /** Stack label for the task doc frontmatter (node-ts, react, apex-lwc…). */
  stack: z.string().nullable().default(null),
  /**
   * The dev server the visual check renders the Front-end's harnesses on:
   * `{port}` is replaced by a free port. Without it, tasks with a design block.
   */
  preview: z
    .object({
      command: z.string().min(1),
      readyTimeoutMs: z.number().int().positive().default(120_000),
    })
    .nullable()
    .default(null),
});

export const TeamConfig = z.object({
  hub: z.object({
    url: z.string().url(),
    /** Slug of the hub agent the orchestrator reports as. */
    agentSlug: z.string().default('team'),
    /** Hub segment the agent is registered in (hub-connect); moving it later is done in the hub. */
    segment: z.string().optional(),
  }),
  /** Env var holding the team's own Anthropic API key; passed to the SDK as ANTHROPIC_API_KEY. */
  apiKeyEnv: z.string().default('AGENT_TEAM_ANTHROPIC_API_KEY'),
  budget: z.object({
    perTaskUsd: z.number().positive(),
    perDayUsd: z.number().positive(),
    /** Detailing one request (Tasks and Tech-lead talking), across the owner's answers. */
    perRequestUsd: z.number().positive().default(2),
  }),
  maxIterations: z.number().int().min(1).max(10).default(3),
  /** Tasks→Tech-lead exchanges before the request goes to the owner with what is still open. */
  refineRounds: z.number().int().min(1).max(6).default(3),
  maxTurns: z.object({
    /** Planning a task, and again for a grey-zone decision. */
    techLead: z.number().int().positive(),
    /** A specialist implementing or fixing its area. */
    implement: z.number().int().positive(),
    /** A specialist reviewing its area in a fresh session. */
    review: z.number().int().positive(),
    tasks: z.number().int().positive(),
    documentation: z.number().int().positive(),
  }),
  models: z.object({
    fable: z.string(),
    opus: z.string(),
    sonnet: z.string(),
  }),
  /** USD per million tokens by model id: prices a run the SDK could not report, such as one aborted from the hub. */
  prices: z
    .record(
      z.string(),
      z.object({
        input: z.number(),
        output: z.number(),
        /** Cache read and write as multiples of input; omitted, the model's documented rate applies. */
        cacheRead: z.number().optional(),
        cacheWrite: z.number().optional(),
      }),
    )
    .default({
      'claude-fable-5-1': { input: 10, output: 50, cacheRead: 0.025, cacheWrite: 1.25 },
      'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.05, cacheWrite: 1.25 },
      'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 1.25 },
    }),
  projects: z.record(z.string(), Project),
  /**
   * Fidelity to a design. The share of differing pixels a screen may keep, by
   * where the design came from: a Claude Design export is drawn by the same
   * engine as the implementation; Figma draws text its own way.
   */
  visual: z
    .object({
      maxMismatch: z.object({ figma: z.number(), 'claude-design': z.number(), images: z.number() }),
      /** Fix rounds a task with a design may take (it converges in more, smaller steps). */
      maxRounds: z.number().int().min(1).max(10),
      /** Installed browser channel: msedge or chrome. */
      browser: z.string(),
      /** The cap of a task with a design, which replaces budget.perTaskUsd for it: a screen takes more rounds than a function. */
      perTaskUsd: z.number().positive(),
    })
    .default({ maxMismatch: { figma: 0.02, 'claude-design': 0.005, images: 0.02 }, maxRounds: 5, browser: 'msedge', perTaskUsd: 30 }),
  figma: z.object({ tokenEnv: z.string() }).default({ tokenEnv: 'AGENT_TEAM_FIGMA_TOKEN' }),
  /**
   * Documentation the owner links in a request, which the orchestrator reads
   * for the agents (they have no internet): these domains only, code samples
   * left out, each page capped.
   */
  webDocs: z
    .object({ domains: z.array(z.string()), maxChars: z.number().int().positive() })
    .default({ domains: ['platform.claude.com', 'docs.claude.com', 'docs.anthropic.com', 'code.claude.com'], maxChars: 80_000 }),
  bash: z.object({
    /** A command segment must match one of these to run (regex source, anchored by the author). */
    allow: z.array(z.string()),
    /** Anything matching one of these is refused, wherever it appears. */
    deny: z.array(z.string()),
  }),
  timeouts: z.object({
    setupMs: z.number().int().positive(),
    commandMs: z.number().int().positive(),
    graphMs: z.number().int().positive(),
  }),
});

export type TeamConfig = z.infer<typeof TeamConfig>;
export type ProjectConfig = z.infer<typeof Project>;

export function defineConfig(config: z.input<typeof TeamConfig>) {
  return config;
}

export async function loadConfig(path = resolve('team.config.ts')): Promise<TeamConfig> {
  if (!existsSync(path)) throw new Error(`Configuracao nao encontrada: ${path}`);
  const mod = (await import(pathToFileURL(path).href)) as { default: unknown };
  return TeamConfig.parse(mod.default);
}

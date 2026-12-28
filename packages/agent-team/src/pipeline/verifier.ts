import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { exec, tail } from '../infra/exec.ts';

export type StepName = 'lint' | 'typecheck' | 'test' | 'e2e' | 'build';

export interface StepResult {
  name: StepName;
  command: string;
  ok: boolean;
  code: number;
  timedOut: boolean;
  durationMs: number;
  /** Last lines of output, only for failures — what the developer is shown. */
  output: string;
}

export interface VerifyResult {
  ok: boolean;
  steps: StepResult[];
  /** Steps that failed once and passed on the retry. */
  flaky: StepName[];
  /** Steps asked for but not configured in quality.json (null): reported, never counted as passing work. */
  skipped: StepName[];
}

export interface QualityManifest {
  commands: Partial<Record<StepName, string | null>>;
}

export function readQuality(worktree: string): QualityManifest {
  const file = join(worktree, '.claude', 'quality.json');
  if (!existsSync(file)) throw new Error(`${file} nao existe: o repo precisa do manifesto de qualidade para ser portao`);
  return JSON.parse(readFileSync(file, 'utf8')) as QualityManifest;
}

type Run = (command: string, cwd: string, timeoutMs: number) => ReturnType<typeof exec>;
const defaultRun: Run = (command, cwd, timeoutMs) => exec(command, { cwd, timeoutMs });

async function runStep(name: StepName, command: string, cwd: string, timeoutMs: number, run: Run): Promise<StepResult> {
  const r = await run(command, cwd, timeoutMs);
  const ok = r.code === 0 && !r.timedOut;
  return {
    name,
    command,
    ok,
    code: r.code,
    timedOut: r.timedOut,
    durationMs: r.durationMs,
    output: ok ? '' : tail(`${r.stdout}\n${r.stderr}${r.timedOut ? `\n[tempo esgotado apos ${timeoutMs} ms]` : ''}`),
  };
}

/**
 * Process 10: the project's own commands, no model involved. Every step runs
 * (the developer sees all failures at once); a failing step is retried once,
 * and one that passes on the retry is recorded as flaky instead of sending the
 * task back for a fix that is not needed.
 */
export async function verify(worktree: string, steps: StepName[], timeoutMs: number, run: Run = defaultRun): Promise<VerifyResult> {
  const manifest = readQuality(worktree);
  const results: StepResult[] = [];
  const flaky: StepName[] = [];
  const skipped: StepName[] = [];

  for (const name of steps) {
    const command = manifest.commands[name];
    if (!command) {
      skipped.push(name);
      continue;
    }
    let result = await runStep(name, command, worktree, timeoutMs, run);
    if (!result.ok && !result.timedOut) {
      const retry = await runStep(name, command, worktree, timeoutMs, run);
      if (retry.ok) flaky.push(name);
      result = retry;
    }
    results.push(result);
  }
  return { ok: results.length > 0 && results.every((r) => r.ok), steps: results, flaky, skipped };
}

/** The failure report handed to the developer: which steps failed and their last lines. */
export function failureReport(result: VerifyResult): string {
  return result.steps
    .filter((s) => !s.ok)
    .map((s) => `### ${s.name} (\`${s.command}\`, saida ${s.code}${s.timedOut ? ', tempo esgotado' : ''})\n\`\`\`\n${s.output}\n\`\`\``)
    .join('\n\n');
}

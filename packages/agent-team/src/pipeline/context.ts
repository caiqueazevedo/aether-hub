import { exec } from '../infra/exec.ts';

export interface ContextResult {
  /** Text for the dossier, or null when no graph could be consulted. */
  dossier: string | null;
  notes: string[];
}

type Run = (command: string, cwd: string, timeoutMs: number) => ReturnType<typeof exec>;
const defaultRun: Run = (command, cwd, timeoutMs) => exec(command, { cwd, timeoutMs });

/** Tokens the dossier may take; the raw graph answer stays in the event, not in the prompt. */
const QUERY_BUDGET = 1500;
const MAX_SYMBOLS = 5;
const MAX_DOSSIER_CHARS = 12_000;

/** `code` spans in the brief are the symbols worth an impact query. */
export function symbolsIn(brief: string): string[] {
  const found = [...brief.matchAll(/`([A-Za-z_$][\w$.]{2,60})`/g)].map((m) => m[1]);
  return [...new Set(found)].slice(0, MAX_SYMBOLS);
}

const quote = (s: string) => `"${s.replace(/["\r\n]/g, ' ').slice(0, 400)}"`;

/**
 * Process 4. Rebuilds the code graph in the worktree (AST only, no model, no
 * network), then asks it about the task. Whatever fails here is noted and the
 * task continues without a graph — it costs more tokens, not correctness.
 */
export async function gatherContext(worktree: string, title: string, brief: string, timeoutMs: number, run: Run = defaultRun): Promise<ContextResult> {
  const notes: string[] = [];
  const update = await run('graphify update .', worktree, timeoutMs);
  if (update.code !== 0) {
    notes.push(`graphify update falhou (${update.code}): ${(update.stderr || update.stdout).trim().slice(0, 300)}`);
    return { dossier: null, notes };
  }

  const sections: string[] = [];
  const q = await run(`graphify query ${quote(`${title}. ${brief}`)} --budget ${QUERY_BUDGET}`, worktree, timeoutMs);
  if (q.code === 0 && q.stdout.trim()) sections.push(`### Related to the task\n${q.stdout.trim()}`);
  else notes.push(`graphify query sem resultado (${q.code})`);

  for (const symbol of symbolsIn(brief)) {
    const a = await run(`graphify affected ${quote(symbol)} --depth 2`, worktree, timeoutMs);
    if (a.code === 0 && a.stdout.trim()) sections.push(`### Impacted by \`${symbol}\`\n${a.stdout.trim()}`);
  }

  if (!sections.length) return { dossier: null, notes };
  const text = sections.join('\n\n');
  return { dossier: text.length > MAX_DOSSIER_CHARS ? `${text.slice(0, MAX_DOSSIER_CHARS)}\n… (truncado)` : text, notes };
}

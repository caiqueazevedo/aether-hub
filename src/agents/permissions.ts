import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk';

export type BashVerdict = { allow: true } | { allow: false; reason: string; kind: 'deny' | 'ask' };

export interface BashPolicy {
  allow: RegExp[];
  deny: RegExp[];
}

export function compilePolicy(allow: string[], deny: string[]): BashPolicy {
  return { allow: allow.map((s) => new RegExp(s)), deny: deny.map((s) => new RegExp(s)) };
}

/** Constructs that hide a second command inside the first; never allowed. */
const SMUGGLING = /\$\(|`|<\(|>\(/;

/** Splits on the shell's command separators so each segment is judged alone. */
export function splitCommand(command: string): string[] {
  return command
    .split(/&&|\|\||;|\||\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Decides whether a Bash command may run. The deny list wins over everything
 * and is checked against the whole command, so `ls && git push` is refused
 * even though `ls` alone is fine. Every segment must then match the allow
 * list. Anything else is `ask`: in phase 1 that is a refusal the agent sees,
 * recorded so it can become a question for the Caique in phase 3.
 */
export function judgeBash(command: string, policy: BashPolicy): BashVerdict {
  if (SMUGGLING.test(command)) return { allow: false, kind: 'deny', reason: 'substituicao de comando nao e permitida' };
  const denied = policy.deny.find((re) => re.test(command));
  if (denied) return { allow: false, kind: 'deny', reason: `bloqueado pela regra ${denied.source}` };
  // Redirecting output is how a harmless command overwrites a file outside the plan.
  if (/(^|[^0-9&])>>?(?!&)/.test(command.replace(/2>&1/g, ''))) {
    return { allow: false, kind: 'ask', reason: 'redirecionamento para arquivo; use Write/Edit' };
  }
  const segments = splitCommand(command);
  const outside = segments.find((seg) => !policy.allow.some((re) => re.test(seg)));
  if (outside) return { allow: false, kind: 'ask', reason: `comando fora da allowlist: ${outside}` };
  return { allow: true };
}

export interface PermissionLog {
  (entry: { tool: string; input: Record<string, unknown>; verdict: BashVerdict }): void;
}

/**
 * The SDK consults this for every tool call not already in `allowedTools`.
 * Only Bash is ever let through here; any other tool reaching it was left out
 * of the role on purpose.
 */
export function makeCanUseTool(policy: BashPolicy, log: PermissionLog): CanUseTool {
  return async (toolName, input) => {
    if (toolName !== 'Bash') {
      const verdict: BashVerdict = { allow: false, kind: 'deny', reason: `${toolName} nao faz parte deste papel` };
      log({ tool: toolName, input, verdict });
      return { behavior: 'deny', message: verdict.reason };
    }
    const command = typeof input.command === 'string' ? input.command : '';
    const verdict = judgeBash(command, policy);
    log({ tool: toolName, input, verdict });
    return verdict.allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: `Negado: ${verdict.reason}` };
  };
}

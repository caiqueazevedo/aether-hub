import { readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk';
import { matchesAny, toRepoPath } from '../pipeline/areas.ts';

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
/**
 * Variable expansion: `echo $ANTHROPIC_API_KEY` would print the team's key into
 * the transcript, and `cat $HOME/...` reaches outside the worktree.
 */
const ENV_EXPANSION = /\$\{?[A-Za-z_]|%[A-Za-z_][A-Za-z0-9_]*%/;
/** A path that starts outside the worktree: absolute (POSIX, UNC, drive), home, or climbing out. */
const OUTSIDE_PATH = /(^|[\s'"=(])(\/|\\\\|~|[A-Za-z]:[\\/])|(^|[\s'"=(\\/])\.\.([\\/]|$|\s)/;

/** Splits on the shell's command separators so each segment is judged alone. */
export function splitCommand(command: string): string[] {
  return command
    .split(/&&|\|\||;|\||\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The worktree's package.json scripts, read on every call: package.json is shared, so a specialist may edit it. */
export function readScripts(root: string): Record<string, string> {
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
    return pkg.scripts ?? {};
  } catch {
    return {};
  }
}

/** Hooks pnpm runs on install: a `postinstall` is as much a command as the one typed. */
const INSTALL_HOOKS = ['preinstall', 'install', 'postinstall', 'preprepare', 'prepare', 'postprepare'];

/**
 * What a pnpm segment really runs: the bodies of the scripts it names (with
 * their pre/post hooks), the install hooks, and whatever those call in turn.
 * `pnpm run deploy` reads as harmless; its body is `wrangler deploy`.
 */
export function scriptBodies(segment: string, scripts: Record<string, string>, depth = 0): string[] {
  if (depth > 3) return [];
  const m = /^pnpm\s+(?:run\s+)?([\w:.-]+)/.exec(segment.trim());
  if (!m) return [];
  const names = ['install', 'i', 'add'].includes(m[1]) ? INSTALL_HOOKS : [`pre${m[1]}`, m[1], `post${m[1]}`];
  const bodies = names.map((n) => scripts[n]).filter((b): b is string => typeof b === 'string');
  return bodies.flatMap((b) => [b, ...splitCommand(b).flatMap((s) => scriptBodies(s, scripts, depth + 1))]);
}

/**
 * Decides whether a Bash command may run. The deny list wins over everything
 * and is checked against the whole command, so `ls && git push` is refused
 * even though `ls` alone is fine. Every segment must then match the allow
 * list. Anything else is `ask`: in phase 1 that is a refusal the agent sees,
 * recorded so it can become a question for the Caique in phase 3.
 *
 * The allow list says which programs may run, not where they may look; paths
 * are held to the worktree separately, so an allowed `cat` cannot read the
 * shell history or ~/.ssh.
 */
export function judgeBash(command: string, policy: BashPolicy, scripts: Record<string, string> = {}): BashVerdict {
  if (SMUGGLING.test(command)) return { allow: false, kind: 'deny', reason: 'substituicao de comando nao e permitida' };
  if (ENV_EXPANSION.test(command)) return { allow: false, kind: 'deny', reason: 'expansao de variavel de ambiente nao e permitida' };
  // A commit message is prose ("docs: explain the deploy"), not a path or a command; the rest of the line still counts.
  const withoutMessages = command.replace(/(-m|--message)\s+("[^"]*"|'[^']*')/g, '$1 MSG');
  if (OUTSIDE_PATH.test(withoutMessages)) return { allow: false, kind: 'deny', reason: 'caminho fora da worktree (absoluto, ~ ou ..)' };
  const denied = policy.deny.find((re) => re.test(withoutMessages));
  if (denied) return { allow: false, kind: 'deny', reason: `bloqueado pela regra ${denied.source}` };
  for (const body of splitCommand(withoutMessages).flatMap((s) => scriptBodies(s, scripts))) {
    const hit = policy.deny.find((re) => re.test(body));
    if (hit || SMUGGLING.test(body) || ENV_EXPANSION.test(body)) {
      return { allow: false, kind: 'deny', reason: `o script do package.json roda algo proibido: ${body.slice(0, 120)}` };
    }
  }
  // Redirecting output is how a harmless command overwrites a file outside the plan.
  if (/(^|[^0-9&])>>?(?!&)/.test(command.replace(/2>&1/g, ''))) {
    return { allow: false, kind: 'ask', reason: 'redirecionamento para arquivo; use Write/Edit' };
  }
  const segments = splitCommand(command);
  const outside = segments.find((seg) => !policy.allow.some((re) => re.test(seg)));
  if (outside) return { allow: false, kind: 'ask', reason: `comando fora da allowlist: ${outside}` };
  return { allow: true };
}

const READ_TOOLS = ['Read', 'Grep', 'Glob', 'LS'];
const WRITE_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
const FILE_TOOLS = new Set([...READ_TOOLS, ...WRITE_TOOLS]);
const WRITES = new Set(WRITE_TOOLS);

/**
 * What one run may do: which tools at all, and which paths it may write.
 * Everything not listed is refused, including the PowerShell tool Claude Code
 * offers on Windows (it would bypass the Bash policy), web access, and tools
 * this code does not know about.
 */
export interface Profile {
  name: string;
  tools: ReadonlySet<string>;
  /** Repo-relative globs a write must match; empty for read-only profiles. */
  writable: string[];
}

export const PROFILES = {
  /** Tasks, Tech-lead and every review: look, never touch. */
  readOnly: (name: string): Profile => ({ name, tools: new Set(READ_TOOLS), writable: [] }),
  /** A specialist implementing or fixing: its area and the shared paths. */
  specialist: (name: string, writable: string[]): Profile => ({
    name,
    tools: new Set([...READ_TOOLS, ...WRITE_TOOLS, 'Bash', 'Agent', 'Task', 'TodoWrite']),
    writable,
  }),
  /** Documentation: docs files only, and Bash to commit them. */
  documentation: (writable: string[]): Profile => ({ name: 'documentation', tools: new Set([...READ_TOOLS, ...WRITE_TOOLS, 'Bash']), writable }),
};

/** The SDK's own end-turn tool behind `outputFormat`; refusing it would break every structured answer. */
const ALWAYS_ALLOWED = new Set(['StructuredOutput']);

/** Whether `path` (relative to `root` or absolute) stays inside `root`. */
export function insideRoot(path: string, root: string): boolean {
  if (/^~/.test(path)) return false;
  const rel = relative(resolve(root), resolve(root, path));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** The paths a file tool call would touch, from its documented input fields. */
export function toolPaths(tool: string, input: Record<string, unknown>): string[] {
  const paths: string[] = [];
  for (const key of ['file_path', 'notebook_path', 'path']) {
    if (typeof input[key] === 'string' && input[key]) paths.push(input[key] as string);
  }
  // A Glob pattern can itself be absolute ("C:/Users/**/*.txt"); judge the part before the first wildcard.
  if (tool === 'Glob' && typeof input.pattern === 'string') {
    const fixed = input.pattern.split(/[*?[{]/)[0];
    if (fixed && (isAbsolute(fixed) || fixed.startsWith('~') || fixed.includes('..'))) paths.push(fixed);
  }
  return paths;
}

export type ToolVerdict = { allow: true } | { allow: false; kind: 'deny' | 'ask'; reason: string };

export interface ToolRequest {
  profile: Profile;
  root: string;
  tool: string;
  input: Record<string, unknown>;
  /** Set by Claude Code when a call reaches outside the working directories. */
  blockedPath?: string;
}

/** The single decision point for every tool call the SDK asks about. */
export function judgeTool(req: ToolRequest, policy: BashPolicy): ToolVerdict {
  if (ALWAYS_ALLOWED.has(req.tool)) return { allow: true };
  if (!req.profile.tools.has(req.tool)) return { allow: false, kind: 'deny', reason: `${req.tool} nao faz parte do papel ${req.profile.name}` };
  if (req.blockedPath && !insideRoot(req.blockedPath, req.root)) {
    return { allow: false, kind: 'deny', reason: `acesso fora da worktree: ${req.blockedPath}` };
  }
  if (req.tool === 'Bash') return judgeBash(typeof req.input.command === 'string' ? req.input.command : '', policy, readScripts(req.root));
  if (FILE_TOOLS.has(req.tool)) {
    for (const p of toolPaths(req.tool, req.input)) {
      if (!insideRoot(p, req.root)) return { allow: false, kind: 'deny', reason: `caminho fora da worktree: ${p}` };
      if (/(^|[\\/])\.env/.test(p)) return { allow: false, kind: 'deny', reason: 'arquivos .env sao proibidos' };
      if (WRITES.has(req.tool)) {
        const repoPath = toRepoPath(p, req.root);
        if (!matchesAny(repoPath, req.profile.writable)) {
          return { allow: false, kind: 'deny', reason: `fora da area ${req.profile.name}: ${repoPath}; diga no resumo final qual arquivo precisa mudar e por que` };
        }
      }
    }
  }
  return { allow: true };
}

export interface PermissionLog {
  (entry: { tool: string; input: Record<string, unknown>; verdict: ToolVerdict }): void;
}

export function makeCanUseTool(opts: { profile: Profile; root: string; policy: BashPolicy; log: PermissionLog }): CanUseTool {
  return async (tool, input, options) => {
    const verdict = judgeTool({ profile: opts.profile, root: opts.root, tool, input, blockedPath: options.blockedPath }, opts.policy);
    opts.log({ tool, input, verdict });
    return verdict.allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: `Negado: ${verdict.reason}` };
  };
}

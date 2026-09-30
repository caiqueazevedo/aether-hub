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
 * the transcript, and `cat $HOME/...` reaches outside the worktree. Any `${`
 * too: its forms nest quotes in ways the parser below does not follow.
 */
const ENV_EXPANSION = /\$\{|\$[A-Za-z_]|%[A-Za-z_][A-Za-z0-9_]*%/;
/** A path that starts outside the worktree: absolute (POSIX, UNC, drive), home, or climbing out — also right after a redirection. */
const OUTSIDE_PATH = /(^|[\s'"=(<>|;&])(\/|\\\\|~|[A-Za-z]:[\\/])|(^|[\s'"=(<>|;&\\/])\.\.([\\/]|$|\s)/;
/** Redirections that write no file: the null device, or one descriptor copied onto another. */
const HARMLESS_REDIRECT = /(?:\d|&)?>>?\s*\/dev\/null(?=\s|$)|\d?>&\d(?=\s|$)/g;

/** One command of a command line, as bash would run it. */
export interface Segment {
  /** As typed. */
  text: string;
  /** Only what bash reads as syntax: quoted and escaped characters left out. A `>` here is a real redirection. */
  bare: string;
  /** Split on unquoted blanks, quotes kept; null when the line was cut conservatively. */
  words: string[] | null;
}

/**
 * Where reading the line as bash does could go wrong: a heredoc (its body is
 * data, not commands) and ANSI-C quoting (`$'…'` escapes its own quotes).
 */
const UNSURE = /<<|\$'/;
/** Every separator character, quoted or not, and every `&`: the cut that can only give more segments. */
const EVERY_SEPARATOR = /&&|\|\||;|\|&?|&|\r?\n/;

/**
 * Splits a command line into the commands bash would run: on `;`, newlines,
 * `|`, `||`, `|&`, `&&` and `&` outside quotes, but not on the `&` of a
 * redirection (`2>&1`, `&>`). Single quotes take everything literally; inside
 * double quotes and outside quotes a backslash escapes the next character.
 * Where this reading could differ from bash's — a heredoc, `$'…'`, a comment,
 * a quote left open — the line is cut at every separator character instead,
 * quoted or not: more segments to judge, never fewer.
 */
export function parseCommand(command: string): Segment[] {
  const conservative = (): Segment[] =>
    command
      .split(EVERY_SEPARATOR)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((text) => ({ text, bare: text, words: null }));
  if (UNSURE.test(command)) return conservative();

  const segments: Segment[] = [];
  let text = '';
  let bare = '';
  let word = '';
  let words: string[] = [];
  let quote: "'" | '"' | null = null;
  // The last character bash read as syntax: an escaped or quoted `>` does not make the next `&` a redirection.
  let prev = '';
  const endWord = () => {
    if (word) words.push(word);
    word = '';
  };
  const endSegment = () => {
    endWord();
    if (text.trim()) segments.push({ text: text.trim(), bare, words });
    text = bare = '';
    words = [];
    prev = '';
  };

  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    const next = command[i + 1];
    if (quote) {
      text += c;
      word += c;
      if (c === quote) {
        quote = null;
        bare += c;
      } else if (quote === '"' && c === '\\' && next !== undefined) {
        text += next;
        word += next;
        i++;
      }
      continue;
    }
    if (c === '\\') {
      text += c + (next ?? '');
      word += c + (next ?? '');
      i++;
      prev = '';
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      text += c;
      bare += c;
      word += c;
      prev = '';
      continue;
    }
    // A comment: whatever quotes it holds mean nothing to bash.
    if (c === '#') return conservative();
    if (c === ';' || c === '\n') {
      endSegment();
      continue;
    }
    if (c === '|') {
      if (next === '|' || next === '&') i++;
      endSegment();
      continue;
    }
    if (c === '&') {
      if (next === '&') {
        i++;
        endSegment();
        continue;
      }
      if (next !== '>' && prev !== '>' && prev !== '<') {
        endSegment();
        continue;
      }
    }
    text += c;
    bare += c;
    if (c === ' ' || c === '\t') endWord();
    else word += c;
    prev = c;
  }
  if (quote) return conservative();
  endSegment();
  return segments;
}

/** The commands of a command line, as typed; see `parseCommand`. */
export function splitCommand(command: string): string[] {
  return parseCommand(command).map((s) => s.text);
}

/** A segment as the program receives it: quotes removed, escapes resolved. `.e""nv` is `.env`. */
export function dequote(text: string): string {
  let out = '';
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else out += c;
      continue;
    }
    if (c === '\\') {
      const next = text[i + 1] ?? '';
      i++;
      if (next === '\n') continue;
      // Inside double quotes a backslash escapes only these; before anything else it stays.
      out += quote === '"' && !'"\\$`'.includes(next) ? c + next : next;
      continue;
    }
    if (c === quote) {
      quote = null;
      continue;
    }
    if (!quote && (c === "'" || c === '"')) {
      quote = c;
      continue;
    }
    out += c;
  }
  return out;
}

const MESSAGE_FLAG = /^(-[A-Za-z]*m|--message)$/;
const QUOTED_WORD = /^("(?:[^"\\]|\\[\s\S])*"|'[^']*')$/;

/**
 * A commit message is prose ("docs: explain the deploy"), not a path or a
 * command. Only in a `git commit`, only the one quoted word after -m: a flag
 * or a path anywhere else on the line is still judged.
 */
function withoutMessage(segment: Segment): string {
  const w = segment.words;
  if (!w || w[0] !== 'git' || w[1] !== 'commit') return segment.text;
  return w.map((word, i) => (i > 0 && MESSAGE_FLAG.test(w[i - 1]) && QUOTED_WORD.test(word) ? 'MSG' : word)).join(' ');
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
 * Decides whether a Bash command may run. The line is split into the commands
 * bash would run, and the deny list wins over everything: one denied segment
 * refuses the line, so `ls && git push` is refused even though `ls` alone is
 * fine. Each segment is checked as typed and as its program receives it, so
 * quotes glued inside a word (`.e""nv`) hide nothing. Every segment must then
 * match the allow list. Anything else is `ask`: in phase 1 that is a refusal
 * the agent sees, recorded so it can become a question for the Caique in phase 3.
 *
 * The allow list says which programs may run, not where they may look; paths
 * are held to the worktree separately, so an allowed `cat` cannot read the
 * shell history or ~/.ssh.
 */
export function judgeBash(command: string, policy: BashPolicy, scripts: Record<string, string> = {}): BashVerdict {
  if (SMUGGLING.test(command)) return { allow: false, kind: 'deny', reason: 'substituicao de comando nao e permitida' };
  if (ENV_EXPANSION.test(command)) return { allow: false, kind: 'deny', reason: 'expansao de variavel de ambiente nao e permitida' };
  const segments = parseCommand(command);
  for (const segment of segments) {
    const typed = withoutMessage(segment);
    const forms = [typed, dequote(typed)].map((f) => f.replace(HARMLESS_REDIRECT, ' '));
    if (forms.some((f) => OUTSIDE_PATH.test(f))) return { allow: false, kind: 'deny', reason: 'caminho fora da worktree (absoluto, ~ ou ..)' };
    const denied = policy.deny.find((re) => forms.some((f) => re.test(f)));
    if (denied) return { allow: false, kind: 'deny', reason: `bloqueado pela regra ${denied.source}` };
    for (const body of scriptBodies(segment.text, scripts)) {
      const hit = policy.deny.find((re) => re.test(body));
      if (hit || SMUGGLING.test(body) || ENV_EXPANSION.test(body)) {
        return { allow: false, kind: 'deny', reason: `o script do package.json roda algo proibido: ${body.slice(0, 120)}` };
      }
    }
  }
  for (const segment of segments) {
    // Redirecting output is how a harmless command overwrites a file outside the plan.
    if (segment.bare.replace(HARMLESS_REDIRECT, ' ').includes('>')) {
      return { allow: false, kind: 'ask', reason: 'redirecionamento para arquivo; use Write/Edit' };
    }
    if (!policy.allow.some((re) => re.test(segment.text))) return { allow: false, kind: 'ask', reason: `comando fora da allowlist: ${segment.text}` };
  }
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

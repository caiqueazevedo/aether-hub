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
const ENV_EXPANSION = /\$\{|\$[A-Za-z_]|%[A-Za-z_][A-Za-z0-9_]*%/;
/** A path that starts outside the worktree: absolute (POSIX, UNC, drive), home, or climbing out. */
const OUTSIDE_PATH = /(^|[\s'"=(<>|;&:])(\/|\\\\|~|[A-Za-z]:[\\/])|(^|[\s'"=(<>|;&:\\/])\.\.([\\/]|$|\s)/;

/**
 * What may stand outside quotes: plain characters, and `*` `?` as globs.
 * Everything else bash reads as syntax or expands — `$`, `\`, braces,
 * parentheses, `[`, `!`, `#`, `<`, `>` — is refused: a command the filter
 * cannot read exactly is not run.
 */
const PLAIN = /^[A-Za-z0-9_./:=,+@%^~*?-]$/;
/** Redirections that write no file, as a whole word: the null device, or one descriptor copied onto another. */
const HARMLESS_REDIRECT = /^(?:(?:\d|&)?>>?\/dev\/null|\d?>&\d)(?=[\s;|&]|$)/;
/** A glob that can match a hidden file (`.e?v`, `.*`): bash expands it into `.env` before the program runs. */
const HIDDEN_GLOB = /(^|\/)\.[^/]*[*?]/;

/** A word as typed and as its program receives it. */
export interface Word {
  raw: string;
  /** Quotes removed. */
  value: string;
  /** The value with the quoted `*` and `?` neutralised: what bash globs. */
  glob: string;
}

/** One command of a command line. */
export interface Segment {
  /** As typed, harmless redirections included. */
  text: string;
  words: Word[];
}

export type Parsed = { ok: true; segments: Segment[] } | { ok: false; kind: 'deny' | 'ask'; reason: string };

/**
 * Reads a command line in the small part of bash the team may use: words of
 * plain characters, single-quoted strings (literal), double-quoted strings
 * without `$`, backquote or `\` (literal too), separated by `&&`, `||`, `|`,
 * `|&`, `;` and newlines, plus the harmless redirections. There, what is
 * typed is what runs, globs apart. Anything else is refused with the reason,
 * and the agent writes the command another way.
 */
export function parseCommand(command: string): Parsed {
  const segments: Segment[] = [];
  let text = '';
  let words: Word[] = [];
  let word: Word | null = null;
  const endWord = () => {
    if (word) words.push(word);
    word = null;
  };
  const endSegment = () => {
    endWord();
    if (words.length) segments.push({ text: text.trim(), words });
    text = '';
    words = [];
  };
  const refuse = (reason: string, kind: 'deny' | 'ask' = 'deny'): Parsed => ({ ok: false, kind, reason });

  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    const next = command[i + 1];
    if (c === "'" || c === '"') {
      const end = command.indexOf(c, i + 1);
      if (end < 0) return refuse('aspas sem fechar');
      const inner = command.slice(i + 1, end);
      if (c === '"' && /[$`\\]/.test(inner)) return refuse('$, crase ou \\ entre aspas duplas; use aspas simples');
      word ??= { raw: '', value: '', glob: '' };
      word.raw += command.slice(i, end + 1);
      word.value += inner;
      word.glob += inner.replace(/[*?]/g, '_');
      text += command.slice(i, end + 1);
      i = end;
      continue;
    }
    if (c === ' ' || c === '\t') {
      endWord();
      text += c;
      continue;
    }
    if (c === '\n' || c === ';' || (c === '\r' && next === '\n')) {
      if (c === '\r') i++;
      endSegment();
      continue;
    }
    if (c === '|') {
      if (next === '|' || next === '&') i++;
      endSegment();
      continue;
    }
    if (c === '&' && next === '&') {
      i++;
      endSegment();
      continue;
    }
    const harmless = word ? null : HARMLESS_REDIRECT.exec(command.slice(i));
    if (harmless) {
      text += harmless[0];
      i += harmless[0].length - 1;
      continue;
    }
    if (c === '>' || c === '<' || (c === '&' && next === '>')) return refuse('redirecionamento para arquivo; use Write/Edit', 'ask');
    if (c === '&') return refuse('comando em segundo plano (&) nao e permitido');
    // Beyond ASCII (accents, emoji) bash sees ordinary characters.
    if (!PLAIN.test(c) && c.charCodeAt(0) < 0x80) return refuse(`${JSON.stringify(c)} fora de aspas nao e permitido: escreva o comando sem ele, ou entre aspas simples`);
    word ??= { raw: '', value: '', glob: '' };
    word.raw += c;
    word.value += c;
    word.glob += c;
    text += c;
  }
  endSegment();
  return { ok: true, segments };
}

/** The commands of a command line as typed. A line outside the subset (a script body) is cut at every separator character. */
export function splitCommand(command: string): string[] {
  const parsed = parseCommand(command);
  if (parsed.ok) return parsed.segments.map((s) => s.text);
  return command
    .split(/&&|\|\||;|\|&?|&|\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const MESSAGE_FLAG = /^(-[A-Za-z]*m|--message)$/;
const ONE_QUOTED = /^('[^']*'|"[^"]*")$/;
const MSG: Word = { raw: 'MSG', value: 'MSG', glob: 'MSG' };

/**
 * A commit message is prose ("docs: explain the deploy"), not a path or a
 * command. Only in a `git commit`, only the one quoted word after -m: a flag
 * or a path anywhere else on the line is still judged.
 */
function withoutMessage(words: Word[]): Word[] {
  if (words[0]?.value !== 'git' || words[1]?.value !== 'commit') return words;
  return words.map((w, i) => (i > 0 && MESSAGE_FLAG.test(words[i - 1].value) && ONE_QUOTED.test(w.raw) ? MSG : w));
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

const deny = (reason: string): BashVerdict => ({ allow: false, kind: 'deny', reason });

/**
 * Decides whether a Bash command may run. The line must parse in the subset
 * above; then the deny list wins over everything: one denied command refuses
 * the line, so `ls && git push` is refused even though `ls` alone is fine.
 * Each command is checked as typed and as its program receives it, so quotes
 * glued inside a word (`.e""nv`) hide nothing. Every command must then match
 * the allow list. Anything else is `ask`: in phase 1 that is a refusal the
 * agent sees, recorded so it can become a question for the Caique in phase 3.
 *
 * The allow list says which programs may run, not where they may look; paths
 * are held to the worktree separately, so an allowed `cat` cannot read the
 * shell history or ~/.ssh.
 */
export function judgeBash(command: string, policy: BashPolicy, scripts: Record<string, string> = {}): BashVerdict {
  if (SMUGGLING.test(command)) return deny('substituicao de comando nao e permitida');
  if (ENV_EXPANSION.test(command)) return deny('expansao de variavel de ambiente nao e permitida');
  const parsed = parseCommand(command);
  if (!parsed.ok) return { allow: false, kind: parsed.kind, reason: parsed.reason };
  for (const segment of parsed.segments) {
    const words = withoutMessage(segment.words);
    const forms = [words.map((w) => w.raw).join(' '), words.map((w) => w.value).join(' ')];
    if (forms.some((f) => OUTSIDE_PATH.test(f))) return deny('caminho fora da worktree (absoluto, ~ ou ..)');
    if (words.some((w) => HIDDEN_GLOB.test(w.glob))) return deny('glob em arquivo oculto (pode achar um .env); escreva o nome inteiro');
    const denied = policy.deny.find((re) => forms.some((f) => re.test(f)));
    if (denied) return deny(`bloqueado pela regra ${denied.source}`);
    for (const body of scriptBodies(segment.text, scripts)) {
      // sh runs the body as written: judged as typed and with its quotes and escapes taken out.
      const bodyForms = [body, body.replace(/['"\\]/g, '')];
      if (policy.deny.some((re) => bodyForms.some((f) => re.test(f))) || SMUGGLING.test(body) || ENV_EXPANSION.test(body)) {
        return deny(`o script do package.json roda algo proibido: ${body.slice(0, 120)}`);
      }
    }
  }
  for (const segment of parsed.segments) {
    const typed = segment.words.map((w) => w.raw).join(' ');
    if (!policy.allow.some((re) => re.test(typed))) return { allow: false, kind: 'ask', reason: `comando fora da allowlist: ${segment.text}` };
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

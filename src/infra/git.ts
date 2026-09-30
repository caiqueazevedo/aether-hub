import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { exec } from './exec.ts';

const GIT_TIMEOUT = 120_000;

async function git(cwd: string, args: string): Promise<string> {
  const r = await exec(`git ${args}`, { cwd, timeoutMs: GIT_TIMEOUT });
  if (r.code !== 0) throw new Error(`git ${args} falhou (${r.code}): ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

export function worktreePath(repo: string, taskId: string): string {
  return join(repo, '.worktrees', taskId);
}

/**
 * A fresh worktree on its own branch, cut from `base`. Reuses an existing one
 * for the same task: a task resumed after a crash continues where it stopped.
 */
export async function createWorktree(repo: string, taskId: string, branch: string, base: string): Promise<string> {
  const path = worktreePath(repo, taskId);
  if (existsSync(path)) return path;
  const exists = (await exec(`git rev-parse --verify --quiet refs/heads/${branch}`, { cwd: repo, timeoutMs: GIT_TIMEOUT })).code === 0;
  await git(repo, exists ? `worktree add "${path}" ${branch}` : `worktree add "${path}" -b ${branch} ${base}`);
  return path;
}

/**
 * Removes the worktree directory. The branch and its commits stay: that is the
 * delivery. --force because the worktree holds untracked node_modules.
 */
export async function removeWorktree(repo: string, path: string): Promise<void> {
  if (!existsSync(path)) return;
  await git(repo, `worktree remove --force "${path}"`);
}

export async function headOf(cwd: string): Promise<string> {
  return git(cwd, 'rev-parse HEAD');
}

/**
 * Every path that differs from commit `since` — committed after it or still
 * in the working tree, deletions included — plus untracked files. Ignored
 * files never count. Run from a clean tree at `since`, this is exactly what
 * one agent touched, however it did it (an editor tool, a script, a test).
 */
export async function touchedSince(cwd: string, since: string): Promise<string[]> {
  const raw = async (args: string) => {
    const r = await exec(`git ${args}`, { cwd, timeoutMs: GIT_TIMEOUT });
    if (r.code !== 0) throw new Error(`git ${args} falhou (${r.code}): ${(r.stderr || r.stdout).trim()}`);
    return r.stdout.split('\0').filter(Boolean);
  };
  const changed = await raw(`diff --name-only --no-renames -z ${since}`);
  const untracked = await raw('ls-files --others --exclude-standard -z');
  return [...new Set([...changed, ...untracked])].sort();
}

export async function isClean(cwd: string): Promise<boolean> {
  return (await git(cwd, 'status --porcelain')) === '';
}

export async function commitsAhead(cwd: string, base: string): Promise<number> {
  return Number(await git(cwd, `rev-list --count ${base}..HEAD`));
}

export async function diffAgainst(cwd: string, base: string, maxChars = 60_000): Promise<string> {
  const diff = await git(cwd, `diff ${base}...HEAD`);
  return diff.length > maxChars ? `${diff.slice(0, maxChars)}\n… (diff truncado em ${maxChars} caracteres)` : diff;
}

export async function commitAll(cwd: string, message: string): Promise<void> {
  await git(cwd, 'add -A');
  await git(cwd, `commit -m "${message.replace(/"/g, "'")}"`);
}

export function slugify(text: string, max = 40): string {
  const slug = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  if (slug.length <= max) return slug;
  // Cut at a word boundary: "...-no-cabecalho-do-ag" reads worse than "...-no-cabecalho-do".
  const cut = slug.slice(0, max + 1);
  const boundary = cut.lastIndexOf('-');
  return (boundary > 0 ? cut.slice(0, boundary) : slug.slice(0, max)).replace(/-$/, '');
}

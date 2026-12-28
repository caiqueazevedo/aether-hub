import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exec } from '../infra/exec.ts';
import { commitAll, commitsAhead, isClean } from '../infra/git.ts';

export interface DeliverInput {
  worktree: string;
  base: string;
  branch: string;
  taskId: string;
  title: string;
  body: string;
  push: boolean;
}

export type DeliverResult = { ok: true; pr: string | null; commits: number } | { ok: false; reason: string };

/**
 * Process 16. The delivery is a branch, and with `push` a draft pull request.
 * Never a merge. Leftover changes the developer forgot to commit are committed
 * here rather than lost, and a branch with nothing on it is not a delivery.
 */
export async function deliver(input: DeliverInput): Promise<DeliverResult> {
  if (!(await isClean(input.worktree))) {
    await commitAll(input.worktree, `chore: include remaining changes from ${input.taskId}`);
  }
  const commits = await commitsAhead(input.worktree, input.base);
  if (commits === 0) return { ok: false, reason: 'nenhum commit a frente da base: nada para entregar' };
  if (!input.push) return { ok: true, pr: null, commits };

  const push = await exec(`git push -u origin ${input.branch}`, { cwd: input.worktree, timeoutMs: 120_000 });
  if (push.code !== 0) return { ok: false, reason: `push falhou: ${(push.stderr || push.stdout).trim().slice(0, 300)}` };

  // The body goes through a file: markdown with quotes and newlines does not survive a shell argument.
  const dir = mkdtempSync(join(tmpdir(), 'agent-team-pr-'));
  const bodyFile = join(dir, 'body.md');
  writeFileSync(bodyFile, input.body);
  try {
    const title = `${input.taskId}: ${input.title}`.replace(/"/g, "'");
    const pr = await exec(`gh pr create --draft --base ${input.base} --head ${input.branch} --title "${title}" --body-file "${bodyFile}"`, {
      cwd: input.worktree,
      timeoutMs: 120_000,
    });
    if (pr.code !== 0) {
      // A retry after the PR was opened: that PR is the delivery.
      const existing = /already exists/i.test(pr.stderr + pr.stdout)
        ? await exec(`gh pr view ${input.branch} --json url --jq .url`, { cwd: input.worktree, timeoutMs: 60_000 })
        : null;
      if (existing?.code === 0 && existing.stdout.trim()) return { ok: true, pr: existing.stdout.trim(), commits };
      return { ok: false, reason: `branch enviada, mas o PR falhou: ${(pr.stderr || pr.stdout).trim().slice(0, 300)}` };
    }
    return { ok: true, pr: pr.stdout.trim().split('\n').pop() ?? null, commits };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

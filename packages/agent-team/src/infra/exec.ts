import { spawn } from 'node:child_process';

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export interface ExecOptions {
  cwd: string;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
}

/** Output kept per stream; a runaway test suite must not hold the orchestrator's memory. */
const MAX_CAPTURE = 2_000_000;

/**
 * Runs a shell command and never throws for a non-zero exit: callers decide
 * what failure means. Timeouts kill the whole process tree on Windows, where
 * killing the shell alone leaves pnpm/vitest children running.
 */
export function exec(command: string, opts: ExecOptions): Promise<ExecResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    // stdin closed: an unattended command that prompts must fail, not wait for the timeout.
    const child = spawn(command, { cwd: opts.cwd, env: opts.env ?? process.env, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (d: Buffer) => {
      if (stdout.length < MAX_CAPTURE) stdout += d.toString();
    });
    child.stderr.on('data', (d: Buffer) => {
      if (stderr.length < MAX_CAPTURE) stderr += d.toString();
    });
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
      else child.kill('SIGKILL');
    }, opts.timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? (timedOut ? 124 : 1), stdout, stderr, timedOut, durationMs: Date.now() - started });
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: 127, stdout, stderr: `${stderr}${err.message}`, timedOut, durationMs: Date.now() - started });
    });
  });
}

/** The last `lines` lines of combined output — what a failing step is summarised by. */
export function tail(text: string, lines = 200): string {
  const all = text.replace(/\r\n/g, '\n').trimEnd().split('\n');
  return all.slice(-lines).join('\n');
}

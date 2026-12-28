import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });

/** `YYYY-MM-DD` in São Paulo: the day the daily cap belongs to. */
export function localDay(ts = Date.now()): string {
  return dayFmt.format(ts);
}

export interface BudgetLimits {
  perTaskUsd: number;
  perDayUsd: number;
}

/**
 * Spend per day on disk, so the daily cap survives restarts and holds across
 * tasks. The per-task spend lives in the task's own state.
 */
export class Budget {
  constructor(
    private readonly dir: string,
    private readonly limits: BudgetLimits,
    private readonly now: () => number = Date.now,
  ) {
    mkdirSync(dir, { recursive: true });
  }

  private file(): string {
    return join(this.dir, `spend-${localDay(this.now())}.json`);
  }

  spentToday(): number {
    try {
      return (JSON.parse(readFileSync(this.file(), 'utf8')) as { usd: number }).usd;
    } catch {
      return 0;
    }
  }

  record(usd: number): void {
    if (usd <= 0) return;
    writeFileSync(this.file(), JSON.stringify({ usd: this.spentToday() + usd }));
  }

  /** What one more run may spend: the smaller of the task's and the day's remaining budget. */
  available(taskSpent: number, taskCap = this.limits.perTaskUsd): number {
    return Math.max(0, Math.min(taskCap - taskSpent, this.limits.perDayUsd - this.spentToday()));
  }

  /**
   * Which cap is spent, if any. The task's own means the task costs more than
   * it was worth (it blocks); the day's only means waiting for tomorrow.
   */
  limitHit(taskSpent: number, taskCap = this.limits.perTaskUsd): { kind: 'task' | 'day'; reason: string } | null {
    if (taskCap - taskSpent <= 0) return { kind: 'task', reason: `teto da tarefa atingido (US$ ${taskCap})` };
    if (this.limits.perDayUsd - this.spentToday() <= 0) return { kind: 'day', reason: `teto do dia atingido (US$ ${this.limits.perDayUsd}); retoma amanha` };
    return null;
  }

  /** Why no more spending is allowed, or null when there is room. */
  exhausted(taskSpent: number, taskCap = this.limits.perTaskUsd): string | null {
    return this.limitHit(taskSpent, taskCap)?.reason ?? null;
  }
}

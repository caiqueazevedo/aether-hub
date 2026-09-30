import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding } from '../pipeline/reviewer.ts';
import type { VerifyResult } from '../pipeline/verifier.ts';
import type { Plan } from '../pipeline/planner.ts';
import { assertTransition, type Phase } from './state-machine.ts';

export interface Transition {
  from: Phase;
  to: Phase;
  reason: string;
  at: number;
}

/** What one fix loop looked like — the input to the convergence check. */
export interface IterationSnapshot {
  iteration: number;
  testsOk: boolean;
  failingSteps: number;
  severeFindings: number;
}

/**
 * Everything the orchestrator needs to resume a task after a crash or a
 * restart. Kept out of git (state/): it holds session ids and costs.
 */
export interface TaskState {
  taskId: string;
  phase: Phase;
  /**
   * How many times the task has left the backlog. Every attempt reports under
   * its own hub runs: a blocked attempt stays failed and a later one is not
   * glued onto it (which is what made a 30-second run look 21 minutes long).
   */
  attempt: number;
  iteration: number;
  spentUsd: number;
  worktree: string | null;
  branch: string | null;
  context: string | null;
  plan: Plan | null;
  /** Dev session, resumed on every fix; `costUsd` is the SDK's cumulative figure for it. */
  devSession: { id: string; costUsd: number } | null;
  lastVerify: VerifyResult | null;
  lastFindings: Finding[];
  reviewSummary: string | null;
  /** What the supervisor asked for when it sent the task back; read by the next fix round. */
  supervisorNote: string | null;
  snapshots: IterationSnapshot[];
  blockedReason: string | null;
  history: Transition[];
}

export function freshState(taskId: string): TaskState {
  return {
    taskId,
    phase: 'backlog',
    attempt: 0,
    iteration: 0,
    spentUsd: 0,
    worktree: null,
    branch: null,
    context: null,
    plan: null,
    devSession: null,
    lastVerify: null,
    lastFindings: [],
    reviewSummary: null,
    supervisorNote: null,
    snapshots: [],
    blockedReason: null,
    history: [],
  };
}

export class StateStore {
  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  private file(taskId: string): string {
    return join(this.dir, `${taskId}.json`);
  }

  load(taskId: string): TaskState {
    const f = this.file(taskId);
    return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as TaskState) : freshState(taskId);
  }

  save(state: TaskState): void {
    writeFileSync(this.file(state.taskId), JSON.stringify(state, null, 2));
  }

  /** Validated move to `to`, appended to the history and persisted before anything else runs. */
  move(state: TaskState, to: Phase, reason: string): TaskState {
    assertTransition(state.phase, to);
    const next: TaskState = {
      ...state,
      phase: to,
      blockedReason: to === 'blocked' ? reason : state.blockedReason,
      history: [...state.history, { from: state.phase, to, reason, at: Date.now() }],
    };
    this.save(next);
    return next;
  }
}

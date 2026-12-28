import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DesignBundle } from '../design/bundle.ts';
import type { VisualResult } from '../design/visual.ts';
import type { Area, AreaRequest } from '../pipeline/areas.ts';
import type { DocRecord } from '../pipeline/document.ts';
import type { Plan } from '../pipeline/planner.ts';
import type { AreaFinding, Finding } from '../pipeline/reviewer.ts';
import type { VerifyResult } from '../pipeline/verifier.ts';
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
  /** The worst screen's share of differing pixels, when the task has a design and it was measured. */
  visualMismatch?: number | null;
}

/**
 * Everything the orchestrator needs to resume a task after a crash or a
 * restart. Kept out of git (state/): it holds session ids and costs.
 */
export interface TaskState {
  taskId: string;
  /**
   * Which task this state belongs to. The hub numbers tasks itself, so a board
   * reset, or old task files never imported, can hand an id used here before
   * to another task (see belongsTo).
   */
  title: string | null;
  project: string | null;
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
  /** Resolved by the Tasks sub-agent unless the Caique set them. */
  complexity: number | null;
  areas: Area[];
  criteria: string[];
  plan: Plan | null;
  /** The order the specialists work in, and which of them already finished implementing. */
  order: Area[];
  implemented: Area[];
  /** Each specialist's session, resumed on its fixes; `costUsd` is the SDK's cumulative figure for it. */
  sessions: Partial<Record<Area, { id: string; costUsd: number }>>;
  lastVerify: VerifyResult | null;
  lastFindings: AreaFinding[];
  /** Specialists that must fix something in the next round, decided by code. */
  pendingFix: Area[];
  /** Changes a specialist was refused in another area's files, waiting for that area. */
  requests: AreaRequest[];
  requestRounds: number;
  /** The reviews already paid for in this round, so a pause or a crash does not buy them again. */
  reviewRound: { iteration: number; done: Partial<Record<Area, { summary: string; findings: Finding[] }>> } | null;
  docs: DocRecord | null;
  /** The design bundle in the worktree, when the task came with a design. */
  design: DesignBundle | null;
  lastVisual: VisualResult | null;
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
    title: null,
    project: null,
    phase: 'backlog',
    attempt: 0,
    iteration: 0,
    spentUsd: 0,
    worktree: null,
    branch: null,
    context: null,
    complexity: null,
    areas: [],
    criteria: [],
    plan: null,
    order: [],
    implemented: [],
    sessions: {},
    lastVerify: null,
    lastFindings: [],
    pendingFix: [],
    requests: [],
    requestRounds: 0,
    reviewRound: null,
    docs: null,
    design: null,
    lastVisual: null,
    reviewSummary: null,
    supervisorNote: null,
    snapshots: [],
    blockedReason: null,
    history: [],
  };
}

/**
 * Whether a saved state is this task's, or another task's that had the same
 * id. States from before the title was recorded are judged by what they say:
 * a finished one cannot be a task still waiting in the backlog.
 */
export function belongsTo(state: TaskState, task: { title: string; project: string; status: string }): boolean {
  if (state.phase === 'backlog' && !state.history.length) return true;
  if (state.title !== null) return state.title === task.title && (state.project ?? task.project) === task.project;
  return !((state.phase === 'done' || state.phase === 'split') && task.status === 'backlog');
}

export class StateStore {
  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  /** Moves a state aside, kept for the record, and says where; null when there was none. */
  archive(taskId: string, now = Date.now()): string | null {
    const from = this.file(taskId);
    if (!existsSync(from)) return null;
    const to = join(this.dir, `${taskId}.replaced-${now}.json`);
    renameSync(from, to);
    return to;
  }

  private file(taskId: string): string {
    return join(this.dir, `${taskId}.json`);
  }

  load(taskId: string): TaskState {
    const f = this.file(taskId);
    // Defaults first: a state file written by an older version still loads.
    return existsSync(f) ? { ...freshState(taskId), ...(JSON.parse(readFileSync(f, 'utf8')) as Partial<TaskState>) } : freshState(taskId);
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

  /**
   * Undoes a block: the task goes back to the phase it was blocked in. The one
   * way out of `blocked` besides the state machine's two, for the Caique
   * resuming a task whose block was not the task's doing (an API without
   * credit, say) instead of starting it over.
   */
  unblock(state: TaskState, reason: string): TaskState {
    const last = state.history.at(-1);
    if (state.phase !== 'blocked' || last?.to !== 'blocked') throw new Error(`${state.taskId} nao esta bloqueada (esta em ${state.phase})`);
    const next: TaskState = {
      ...state,
      phase: last.from,
      blockedReason: null,
      history: [...state.history, { from: 'blocked', to: last.from, reason, at: Date.now() }],
    };
    this.save(next);
    return next;
  }
}

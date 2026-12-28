import type { AgentEvent, Run } from '../../shared/types';

/**
 * Which of two copies of the same run is newer. Pushes can arrive out of order
 * and a fetch can resolve after a push, so the screen keeps the copy with the
 * later lastEventAt; on a tie a finished run beats a running one, because the
 * server never moves a run back to running without a newer event.
 */
export function newerRun(a: Run, b: Run): Run {
  if (a.lastEventAt !== b.lastEventAt) return a.lastEventAt > b.lastEventAt ? a : b;
  if (a.status === 'running' && b.status !== 'running') return b;
  return a;
}

/** Puts a run in the list (newest start first), keeping whichever copy is newer. */
export function upsertRun(runs: Run[], run: Run): Run[] {
  const current = runs.find((r) => r.id === run.id);
  const kept = current ? newerRun(current, run) : run;
  if (kept === current) return runs;
  return [kept, ...runs.filter((r) => r.id !== run.id)].sort((a, b) => b.startedAt - a.startedAt);
}

/** Adds events not seen yet, in id order; returns the same array when nothing is new. */
export function mergeEvents(current: AgentEvent[], incoming: AgentEvent[]): AgentEvent[] {
  const seen = new Set(current.map((e) => e.id));
  const fresh = incoming.filter((e) => !seen.has(e.id));
  return fresh.length ? [...current, ...fresh].sort((a, b) => a.id - b.id) : current;
}

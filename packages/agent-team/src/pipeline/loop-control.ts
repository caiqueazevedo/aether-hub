import type { IterationSnapshot } from '../tasks/state-store.ts';

export type LoopVerdict = { go: true } | { go: false; reason: string };

/** Whether the latest round moved the task closer to delivery than the one before. */
export function progressed(prev: IterationSnapshot, curr: IterationSnapshot): boolean {
  if (curr.testsOk && !prev.testsOk) return true;
  if (curr.failingSteps < prev.failingSteps) return true;
  if (curr.testsOk && curr.severeFindings < prev.severeFindings) return true;
  // Closing in on a design is progress even while it still fails the check: at least a tenth less difference.
  const [before, after] = [prev.visualMismatch, curr.visualMismatch];
  if (before != null && after != null && after <= before * 0.9) return true;
  return false;
}

/**
 * Process 15. The count is code's job — a model is not trusted to count — and
 * a round that fixed nothing ends the loop early instead of paying for
 * another identical one.
 */
export function checkLoop(snapshots: IterationSnapshot[], iteration: number, maxIterations: number): LoopVerdict {
  if (iteration >= maxIterations) return { go: false, reason: `limite de ${maxIterations} rodadas de correcao atingido` };
  if (snapshots.length >= 2) {
    const [prev, curr] = snapshots.slice(-2);
    if (!progressed(prev, curr)) return { go: false, reason: 'a ultima correcao nao melhorou testes, achados graves nem a fidelidade ao design' };
  }
  return { go: true };
}

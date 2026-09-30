// The only place that knows which phase may follow which. The pipeline asks,
// never decides by itself — an illegal jump is a bug, not a judgement call.

export const PHASES = [
  'backlog',
  'preparing',
  'refining',
  'designing',
  'context',
  'planning',
  'implementing',
  'verifying',
  'reviewing',
  'deciding',
  'fixing',
  'documenting',
  'delivering',
  'done',
  'blocked',
  'split',
] as const;

export type Phase = (typeof PHASES)[number];

const NEXT: Record<Phase, Phase[]> = {
  backlog: ['preparing'],
  preparing: ['refining'],
  // A vague demand blocks here with its question; a large one ends as `split`.
  refining: ['designing', 'context', 'split'],
  // A task with a design gets its bundle before anyone works on it.
  designing: ['context'],
  context: ['planning', 'implementing'],
  planning: ['implementing'],
  implementing: ['verifying'],
  // Red tests skip review: there is nothing to review until the code works.
  verifying: ['reviewing', 'fixing'],
  reviewing: ['deciding'],
  deciding: ['documenting', 'fixing'],
  fixing: ['verifying'],
  documenting: ['delivering'],
  delivering: ['done'],
  done: [],
  split: [],
  // A blocked task goes back to the queue only when the Caique unblocks it,
  // or back to the check when he accepts a screen's known difference.
  blocked: ['backlog', 'verifying'],
};

/** Any phase that is not terminal can block: budget, hub off, crash, no convergence. */
const CAN_BLOCK = (from: Phase) => !isTerminal(from);

export function canTransition(from: Phase, to: Phase): boolean {
  if (to === 'blocked') return CAN_BLOCK(from);
  return NEXT[from].includes(to);
}

export function assertTransition(from: Phase, to: Phase): void {
  if (!canTransition(from, to)) throw new Error(`Transicao invalida: ${from} → ${to}`);
}

export function isTerminal(phase: Phase): boolean {
  return phase === 'done' || phase === 'blocked' || phase === 'split';
}

import type { StateStore, TaskState } from '../tasks/state-store.ts';
import type { TaskStore } from '../tasks/store.ts';

/**
 * The Caique resuming a blocked task where it stopped, once whatever blocked
 * it is solved (credit added, say), instead of starting it over from the
 * backlog. A block for a limit (rounds, cap) gets exactly one more try.
 */
export async function resumeTask(input: { store: StateStore; tasks: TaskStore; id: string }): Promise<{ state: TaskState; note: string }> {
  const task = (await input.tasks.list()).find((t) => t.meta.id === input.id);
  if (!task) throw new Error(`${input.id} nao esta no quadro`);
  const blocked = input.store.load(input.id);
  const state = input.store.unblock(blocked, 'retomada pelo Caique');
  const note = `Caique retomou a tarefa em ${state.phase}${blocked.blockedReason ? ` (estava bloqueada: ${blocked.blockedReason})` : ''}`;
  await input.tasks.update(task, { status: 'in_progress', blocked_reason: null });
  return { state, note };
}

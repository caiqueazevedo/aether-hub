import type { Acceptance } from '../design/bundle.ts';
import type { StateStore, TaskState } from '../tasks/state-store.ts';
import type { TaskStore } from '../tasks/store.ts';

/**
 * The Caique accepting a screen's known difference on a task the visual check
 * blocked: the screen failed, and what is left is his call (data the app does
 * not have yet, say). Accepted up to the measured difference, rounded up to
 * the next tenth of a point: a screen that gets worse fails again.
 */
export function acceptScreen(state: TaskState, screen: string, reason: string): { state: TaskState; accepted: Acceptance } {
  if (state.phase !== 'blocked') throw new Error(`${state.taskId} nao esta bloqueada (esta em ${state.phase})`);
  if (!state.design || !state.lastVisual) throw new Error(`${state.taskId} nao tem checagem visual`);
  const check = state.lastVisual.frames.find((f) => f.name === screen);
  if (!check) throw new Error(`tela desconhecida: ${screen} (a tarefa tem ${state.lastVisual.frames.map((f) => f.name).join(', ')})`);
  if (check.ok) throw new Error(`${screen} passou na ultima checagem; nao ha o que aceitar`);
  if (check.error) throw new Error(`${screen} nao foi medida (${check.error}); corrija antes de aceitar`);
  const accepted = { maxMismatch: Math.ceil(check.mismatch * 1000 - 1e-9) / 1000, reason };
  const frames = state.design.frames.map((f) => (f.name === screen ? { ...f, accepted } : f));
  return { state: { ...state, design: { ...state.design, frames }, blockedReason: null }, accepted };
}

/** Records the acceptance and sends the task back to the check, and to the front of the queue. */
export async function acceptDesignScreen(input: {
  store: StateStore;
  tasks: TaskStore;
  id: string;
  screen: string;
  reason: string;
}): Promise<{ state: TaskState; accepted: Acceptance; note: string }> {
  const task = (await input.tasks.list()).find((t) => t.meta.id === input.id);
  if (!task) throw new Error(`${input.id} nao esta no quadro`);
  const { state: withAcceptance, accepted } = acceptScreen(input.store.load(input.id), input.screen, input.reason);
  const note = `Caique aceitou ${input.screen} ate ${(accepted.maxMismatch * 100).toFixed(2)}%: ${input.reason}`;
  const state = input.store.move(withAcceptance, 'verifying', note);
  await input.tasks.update(task, { status: 'in_progress', blocked_reason: null });
  return { state, accepted, note };
}

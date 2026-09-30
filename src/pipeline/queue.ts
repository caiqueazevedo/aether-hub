import { listTasks, nextTask } from '../tasks/task-file.ts';
import { runTask, type RunDeps, type RunOutcome } from './run-task.ts';

export interface QueueResult {
  ran: { id: string; outcome: RunOutcome }[];
  /** Why the queue stopped: empty backlog, a pause (the Tech-lead's, a specialist's, the day's budget). */
  stopped: string;
}

/**
 * The team working through the backlog on its own: the next task by priority,
 * to its end, then the next. A blocked or split task does not stop the queue;
 * a pause does — whoever paused it (the Caique in the hub, the day's budget)
 * meant the team to wait.
 */
export async function runQueue(deps: RunDeps): Promise<QueueResult> {
  const ran: QueueResult['ran'] = [];
  const seen = new Set<string>();
  for (;;) {
    const task = nextTask(listTasks(deps.tasksDir));
    if (!task) return { ran, stopped: 'fila vazia' };
    // A task that comes back without moving would otherwise run forever.
    if (seen.has(task.meta.id)) return { ran, stopped: `${task.meta.id} voltou para a fila sem avancar` };
    seen.add(task.meta.id);
    deps.log(`fila: ${task.meta.id} · ${task.meta.title}`);
    const outcome = await runTask(task, deps);
    ran.push({ id: task.meta.id, outcome });
    if ('paused' in outcome) return { ran, stopped: `${task.meta.id} pausada: ${outcome.reason}` };
  }
}

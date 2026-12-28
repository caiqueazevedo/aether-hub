import type { BacklogRequest, TeamHub, TeamSignal } from '../infra/hub.ts';
import type { QueueResult } from './queue.ts';
import type { RequestOutcome } from './request.ts';

/**
 * A wake-up that is never lost: a kick while nobody waits is kept for the next
 * wait, so a push that lands mid-work still gets its pass.
 */
export class Wake {
  private pending = false;
  private release: (() => void) | null = null;

  kick(): void {
    this.pending = true;
    this.release?.();
  }

  /** Returns on a kick, after `ms`, or when `signal` aborts. */
  async wait(ms: number, signal: AbortSignal): Promise<void> {
    if (!this.pending && !signal.aborted) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, ms);
        function done() {
          clearTimeout(timer);
          signal.removeEventListener('abort', done);
          resolve();
        }
        this.release = done;
        signal.addEventListener('abort', done);
      });
    }
    this.release = null;
    this.pending = false;
  }
}

export interface WatchDeps {
  team: TeamHub;
  refine(request: BacklogRequest): Promise<RequestOutcome>;
  queue(): Promise<QueueResult>;
  log(msg: string): void;
  signal: AbortSignal;
  /** Backstop for a socket that died without closing. */
  pollMs?: number;
}

/** Requests a watcher takes: new ones, and refining ones whose run died (the hub hands those back after 30 min). */
const TAKEN: BacklogRequest['status'][] = ['new', 'refining'];

/**
 * The team on its own: requests are detailed as they arrive, and the board is
 * worked as it fills. Two loops, so detailing a request never waits for a task
 * that takes an hour. Both start by re-reading the hub, on every (re)connect.
 */
export async function watch(deps: WatchDeps): Promise<void> {
  const { team, log, signal } = deps;
  const pollMs = deps.pollMs ?? 60_000;
  const requestsWake = new Wake();
  const queueWake = new Wake();

  const unsubscribe = team.subscribe({
    onOpen: () => {
      log('conectado ao hub; relendo pedidos e quadro');
      requestsWake.kick();
      queueWake.kick();
    },
    onSignal: (s: TeamSignal) => {
      if (s.kind === 'request' && s.request.status === 'new') requestsWake.kick();
      if (s.kind === 'task' && s.task.status === 'backlog') queueWake.kick();
    },
  });

  const requestsLoop = async () => {
    while (!signal.aborted) {
      try {
        for (const request of await team.requests(TAKEN)) {
          if (signal.aborted) break;
          const outcome = await deps.refine(request);
          // A refining request another run still holds comes back on every pass; not news.
          if (outcome.kind !== 'closed' || request.status === 'new') log(`${request.id}: ${describe(outcome)}`);
          if (outcome.kind === 'refined') queueWake.kick();
          if (outcome.kind === 'paused') break;
        }
      } catch (err) {
        log(`pedidos: ${(err as Error).message}`);
      }
      await requestsWake.wait(pollMs, signal);
    }
  };

  const queueLoop = async () => {
    while (!signal.aborted) {
      try {
        const { ran, stopped } = await deps.queue();
        if (ran.length) log(`fila: ${ran.length} tarefa(s); parou: ${stopped}`);
      } catch (err) {
        log(`fila: ${(err as Error).message}`);
      }
      await queueWake.wait(pollMs, signal);
    }
  };

  try {
    await Promise.all([requestsLoop(), queueLoop()]);
  } finally {
    unsubscribe();
  }
}

function describe(outcome: RequestOutcome): string {
  switch (outcome.kind) {
    case 'refined':
      return `virou ${outcome.tasks.join(', ')}`;
    case 'asked':
      return `pergunta para o Caique: ${outcome.question}`;
    default:
      return `${outcome.kind}: ${outcome.reason}`;
  }
}

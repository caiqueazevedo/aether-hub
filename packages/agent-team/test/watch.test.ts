import { describe, expect, it, vi } from 'vitest';
import type { BacklogRequest, TeamHub, TeamSignal } from '../src/infra/hub.ts';
import type { RequestOutcome } from '../src/pipeline/request.ts';
import { Wake, watch } from '../src/pipeline/watch.ts';

const req = (id: string, status: BacklogRequest['status'] = 'new'): BacklogRequest => ({
  id,
  project: 'demo',
  title: id,
  brief: '',
  priority: 3,
  status,
  question: null,
  failure: null,
  createdAt: 1,
  updatedAt: 1,
});

/** A hub whose socket the test drives: open it, push signals, see what was asked for. */
function fakeTeam(pending: BacklogRequest[]) {
  let handlers: Parameters<TeamHub['subscribe']>[0] | null = null;
  const team = {
    requests: vi.fn(async () => pending.splice(0)),
    subscribe: vi.fn((h: Parameters<TeamHub['subscribe']>[0]) => {
      handlers = h;
      return () => {
        handlers = null;
      };
    }),
  } as unknown as TeamHub;
  return {
    team,
    open: () => handlers!.onOpen(),
    push: (s: TeamSignal) => handlers!.onSignal(s),
    subscribed: () => handlers !== null,
  };
}

describe('the wake-up', () => {
  it('keeps a kick that arrived while nobody was waiting', async () => {
    const wake = new Wake();
    wake.kick();
    const t0 = Date.now();
    await wake.wait(5_000, new AbortController().signal);
    expect(Date.now() - t0).toBeLessThan(100);
  });

  it('returns on timeout, and at once when aborted', async () => {
    const wake = new Wake();
    const stop = new AbortController();
    const waiting = wake.wait(60_000, stop.signal);
    stop.abort();
    await waiting;
    await wake.wait(10, new AbortController().signal);
  });
});

describe('the team on watch', () => {
  it('re-reads on connect, details requests as they arrive, and runs the queue when one becomes tasks', async () => {
    const pending = [req('P-001')];
    const hub = fakeTeam(pending);
    const stop = new AbortController();
    const refined: string[] = [];
    let queueRuns = 0;
    const log = vi.fn();

    const running = watch({
      team: hub.team,
      refine: async (r): Promise<RequestOutcome> => {
        refined.push(r.id);
        return { kind: 'refined', tasks: [`T-${r.id.slice(2)}`] };
      },
      queue: async () => {
        queueRuns++;
        return { ran: [], stopped: 'fila vazia' };
      },
      log,
      signal: stop.signal,
      pollMs: 60_000,
    });

    await vi.waitFor(() => expect(refined).toEqual(['P-001']));
    // Once on start, and again because P-001 became tasks: well before the 60 s poll.
    await vi.waitFor(() => expect(queueRuns).toBe(2));

    pending.push(req('P-002'));
    hub.push({ kind: 'request', request: req('P-002') });
    await vi.waitFor(() => expect(refined).toEqual(['P-001', 'P-002']));
    expect(log).toHaveBeenCalledWith('P-002: virou T-002');

    const runsNow = queueRuns;
    hub.push({ kind: 'task', task: { status: 'backlog' } as never });
    await vi.waitFor(() => expect(queueRuns).toBeGreaterThan(runsNow));

    stop.abort();
    await running;
    expect(hub.subscribed()).toBe(false);
  });

  it('ignores pushes it has nothing to do with', async () => {
    const hub = fakeTeam([]);
    const stop = new AbortController();
    const refine = vi.fn();
    const running = watch({ team: hub.team, refine, queue: async () => ({ ran: [], stopped: 'fila vazia' }), log: () => {}, signal: stop.signal, pollMs: 60_000 });
    await vi.waitFor(() => expect(hub.team.requests).toHaveBeenCalledTimes(1));

    hub.push({ kind: 'request', request: req('P-003', 'needs_input') });
    hub.push({ kind: 'task', task: { status: 'in_progress' } as never });
    await new Promise((r) => setTimeout(r, 30));
    expect(hub.team.requests).toHaveBeenCalledTimes(1);

    hub.open(); // a reconnect re-reads, since pushes may have been missed
    await vi.waitFor(() => expect(hub.team.requests).toHaveBeenCalledTimes(2));
    stop.abort();
    await running;
    expect(refine).not.toHaveBeenCalled();
  });

  it('stops going through requests while the Tech-lead is paused, and keeps running after an error', async () => {
    const pending = [req('P-001'), req('P-002')];
    const hub = fakeTeam(pending);
    const stop = new AbortController();
    const seen: string[] = [];
    const log = vi.fn();
    let queueCalls = 0;
    const running = watch({
      team: hub.team,
      refine: async (r) => {
        seen.push(r.id);
        return { kind: 'paused', reason: 'Tech-lead pausado' };
      },
      queue: async () => {
        if (++queueCalls === 1) throw new Error('hub fora do ar');
        return { ran: [], stopped: 'fila vazia' };
      },
      log,
      signal: stop.signal,
      pollMs: 20,
    });
    await vi.waitFor(() => expect(queueCalls).toBeGreaterThan(1));
    expect(seen).toEqual(['P-001']);
    expect(log).toHaveBeenCalledWith('fila: hub fora do ar');
    stop.abort();
    await running;
  });
});

import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, AgentSummary, FleetMessage, Run } from '../../shared/types';
import { useAgent } from '../hooks/agents';
import { FleetSocketProvider } from '../hooks/fleet-socket';
import { Controls } from './Controls';
import { monthGrid, shiftMonth } from './HistoryTab';
import { applyPush, LiveTab } from './LiveTab';
import { mergeEvents, newerRun, upsertRun } from '../lib/runs';
import { milestones } from './Timeline';
import { DayTimeline } from './TodayTab';

// --- fixtures ---------------------------------------------------------------

const run = (over: Partial<Run> = {}): Run => ({
  id: 'run-1',
  agentId: 'a1',
  externalId: 'job-1',
  title: 'Importar Community Day',
  status: 'running',
  startedAt: Date.now() - 60_000,
  endedAt: null,
  lastEventAt: Date.now(),
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  summary: '',
  cancelRequested: false,
  ...over,
});

const ev = (id: number, over: Partial<AgentEvent> = {}): AgentEvent => ({
  id,
  runId: 'run-1',
  agentId: 'a1',
  ts: Date.now(),
  type: 'log',
  level: 'info',
  message: `evento ${id}`,
  payload: null,
  ...over,
});

const agent = (over: Partial<AgentSummary> = {}): AgentSummary => ({
  id: 'a1',
  slug: 'willow',
  name: 'Professor Willow',
  kind: 'runtime',
  project: 'questlog',
  description: '',
  controllable: true,
  desiredState: 'online',
  status: 'online',
  paused: false,
  lastSeenAt: null,
  activeRun: null,
  lastEvent: null,
  today: { runs: 0, failures: 0, costUsd: 0 },
  asOf: 0,
  ...over,
});

// A WebSocket double the provider connects to; tests push frames through `emit`.
class FakeSocket {
  static last: FakeSocket | null = null;
  static OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() {
    FakeSocket.last = this;
    queueMicrotask(() => this.onopen?.());
  }
  send() {}
  close() {}
  emit(msg: FleetMessage) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

function withSocket(children: ReactNode) {
  return <FleetSocketProvider url="ws://test/api/ws">{children}</FleetSocketProvider>;
}

function mockFetch(routes: Record<string, unknown>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    const key = Object.keys(routes).find((k) => url.startsWith(k));
    if (!key) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(routes[key]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
}

beforeEach(() => {
  vi.stubGlobal('WebSocket', FakeSocket);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// --- pure helpers -------------------------------------------------------------

describe('timeline helpers', () => {
  it('keeps only milestones: stages, state changes and anything at error level', () => {
    const events = [ev(1, { type: 'stage' }), ev(2), ev(3, { type: 'tool_call' }), ev(4, { type: 'error' }), ev(5, { level: 'error' }), ev(6, { type: 'state' })];
    expect(milestones(events).map((e) => e.id)).toEqual([1, 4, 5, 6]);
  });

  it('merges pushed events without duplicates and in id order', () => {
    expect(mergeEvents([ev(1), ev(3)], [ev(3), ev(2), ev(4)]).map((e) => e.id)).toEqual([1, 2, 3, 4]);
  });

  it('upserts a pushed run newest first', () => {
    const a = run({ id: 'a', startedAt: 1 });
    const b = run({ id: 'b', startedAt: 2 });
    expect(upsertRun([a], b).map((r) => r.id)).toEqual(['b', 'a']);
    expect(upsertRun([b, a], { ...a, status: 'done' })).toHaveLength(2);
  });

  it('lays out a month starting on the right weekday', () => {
    const grid = monthGrid('2026-09'); // 1 Sep 2026 is a Tuesday
    expect(grid.slice(0, 3)).toEqual([null, null, '2026-09-01']);
    expect(grid.filter(Boolean)).toHaveLength(30);
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
  });
});

// --- Controls -----------------------------------------------------------------

describe('Controls', () => {
  it('disables everything for a watch-only Claude Code agent and says why', () => {
    render(<Controls agent={agent({ kind: 'claude-code', controllable: false })} onChange={() => {}} />);
    for (const name of ['Iniciar', 'Pausar', 'Desligar']) {
      const btn = screen.getByRole('button', { name });
      expect(btn).toBeDisabled();
      expect(btn).toHaveAttribute('title', expect.stringContaining('só observa'));
    }
  });

  it('marks the current state and posts the new one', async () => {
    const paused = agent({ desiredState: 'paused', paused: true });
    const fetchSpy = mockFetch({ '/api/agents/willow/state': { agent: paused } });
    const onChange = vi.fn();
    render(<Controls agent={agent()} onChange={onChange} />);

    expect(screen.getByRole('button', { name: 'Iniciar' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Pausar' }));

    await waitFor(() => expect(onChange).toHaveBeenCalledWith(paused));
    expect(fetchSpy).toHaveBeenCalledWith('/api/agents/willow/state', expect.objectContaining({ method: 'POST', body: '{"state":"paused"}' }));
  });

  it('asks before shutting down an agent that is mid-run', async () => {
    const fetchSpy = mockFetch({});
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<Controls agent={agent({ activeRun: run(), status: 'working' })} onChange={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'Desligar' }));
    expect(window.confirm).toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

// --- LiveTab ------------------------------------------------------------------

describe('LiveTab', () => {
  it('shows the idle state when nothing is running', () => {
    render(withSocket(<LiveTab agent={agent({ lastEvent: ev(9, { message: 'Rascunho pronto' }) })} />));
    expect(screen.getByText('Nada em andamento.')).toBeInTheDocument();
    expect(screen.getByText(/Rascunho pronto/)).toBeInTheDocument();
  });

  it('streams pushed events into the active run', async () => {
    mockFetch({ '/api/runs/run-1/events': { events: [ev(1, { type: 'stage', message: 'Coletando' })], hasMore: false } });
    render(withSocket(<LiveTab agent={agent({ status: 'working', activeRun: run() })} />));

    // Once in the stream, once as the highlighted current stage.
    expect(await screen.findAllByText('Coletando')).toHaveLength(2);
    act(() => FakeSocket.last!.emit({ kind: 'events', agentSlug: 'willow', run: run(), events: [ev(2, { type: 'stage', message: 'Extraindo' })] }));
    expect(await screen.findAllByText('Extraindo')).toHaveLength(2);
    expect(screen.getAllByText('Coletando')).toHaveLength(1);
    // Pushes for another agent are ignored.
    act(() => FakeSocket.last!.emit({ kind: 'events', agentSlug: 'other', run: run(), events: [ev(3, { message: 'intruso' })] }));
    expect(screen.queryByText('intruso')).not.toBeInTheDocument();
  });

  it('stops following when scrolled up and counts what arrives meanwhile', async () => {
    mockFetch({ '/api/runs/run-1/events': { events: [ev(1)], hasMore: false } });
    render(withSocket(<LiveTab agent={agent({ status: 'working', activeRun: run() })} />));
    await screen.findByText('evento 1');

    const scroller = screen.getByTestId('live-scroller');
    Object.defineProperty(scroller, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 300, configurable: true });
    scroller.scrollTop = 100;
    fireEvent.scroll(scroller);

    act(() => FakeSocket.last!.emit({ kind: 'events', agentSlug: 'willow', run: run(), events: [ev(2), ev(3)] }));
    const jump = await screen.findByRole('button', { name: /2 novos/ });
    await userEvent.click(jump);
    expect(screen.queryByRole('button', { name: /novos/ })).not.toBeInTheDocument();
  });
});

// --- useAgent -----------------------------------------------------------------

describe('useAgent', () => {
  it('drops a pushed summary older than the one on screen', async () => {
    mockFetch({ '/api/agents/willow': { agent: agent({ asOf: 1 }) } });
    const { result } = renderHook(() => useAgent('willow'), { wrapper: ({ children }) => withSocket(children) });
    await waitFor(() => expect(result.current.data?.asOf).toBe(1));

    act(() => FakeSocket.last!.emit({ kind: 'agent', agent: agent({ asOf: 30, status: 'online' }) }));
    act(() => FakeSocket.last!.emit({ kind: 'agent', agent: agent({ asOf: 20, status: 'working' }) }));
    expect(result.current.data).toMatchObject({ asOf: 30, status: 'online' });
  });
});

// --- regressions from the audit -----------------------------------------------

/** A fetch mock whose response for `prefix` is released by the test. */
function deferredFetch(prefix: string, fallback: Record<string, unknown> = {}) {
  let release!: (body: unknown) => void;
  let fail!: (status: number) => void;
  const gate = new Promise<Response>((resolve) => {
    release = (body) => resolve(new Response(JSON.stringify(body), { status: 200 }));
    fail = (status) => resolve(new Response(JSON.stringify({ error: 'boom' }), { status }));
  });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.startsWith(prefix)) return gate;
    const key = Object.keys(fallback).find((k) => url.startsWith(k));
    return new Response(JSON.stringify(key ? fallback[key] : {}), { status: key ? 200 : 404 });
  });
  return { release, fail };
}

describe('run ordering', () => {
  it('keeps the copy with the later event, and finished beats running on a tie', () => {
    const running = run({ lastEventAt: 10 });
    const done = run({ status: 'done', lastEventAt: 10 });
    expect(newerRun(running, done)).toBe(done);
    expect(newerRun(done, running)).toBe(done);
    const reopened = run({ status: 'running', lastEventAt: 11 });
    expect(newerRun(done, reopened)).toBe(reopened);
  });

  it('does not let an out-of-order push regress a finished run in the list', () => {
    const done = run({ status: 'done', lastEventAt: 20 });
    const stale = run({ status: 'running', lastEventAt: 15 });
    const list = [done];
    expect(upsertRun(list, stale)).toBe(list);
  });

  it('ignores a late batch of an ended run when another run is on screen', () => {
    const current = { run: run({ id: 'b' }), events: [ev(5, { runId: 'b' })] };
    const late = run({ id: 'a', status: 'done' });
    expect(applyPush(current, late, [ev(1, { runId: 'a' })])).toBe(current);
    const next = run({ id: 'c' });
    expect(applyPush(current, next, [ev(9, { runId: 'c' })]).run?.id).toBe('c');
  });
});

describe('LiveTab races and failures', () => {
  it('keeps events pushed while the history fetch is still in flight', async () => {
    const { release } = deferredFetch('/api/runs/run-1/events');
    render(withSocket(<LiveTab agent={agent({ status: 'working', activeRun: run() })} />));
    await waitFor(() => expect(FakeSocket.last).not.toBeNull());

    act(() => FakeSocket.last!.emit({ kind: 'events', agentSlug: 'willow', run: run(), events: [ev(7, { message: 'veio pelo socket' })] }));
    expect(await screen.findByText('veio pelo socket')).toBeInTheDocument();

    // The history arrives late and must not wipe what the socket delivered.
    await act(async () => release({ events: [ev(1, { message: 'histórico' })], hasMore: false }));
    expect(await screen.findByText('histórico')).toBeInTheDocument();
    expect(screen.getByText('veio pelo socket')).toBeInTheDocument();
  });

  it('says so when the history fails, and retries on request', async () => {
    const calls: string[] = [];
    let failNext = true;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      calls.push(String(input));
      if (failNext) {
        failNext = false;
        return new Response(JSON.stringify({ error: 'D1 indisponível' }), { status: 503 });
      }
      return new Response(JSON.stringify({ events: [ev(1, { message: 'recuperado' })], hasMore: false }), { status: 200 });
    });
    render(withSocket(<LiveTab agent={agent({ status: 'working', activeRun: run() })} />));

    expect(await screen.findByRole('alert')).toHaveTextContent('D1 indisponível');
    await userEvent.click(screen.getByRole('button', { name: 'tentar de novo' }));
    expect(await screen.findByText('recuperado')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(calls).toHaveLength(2);
  });
});

describe('DayTimeline', () => {
  it('keeps a run pushed before the day fetch resolves', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const { release } = deferredFetch('/api/agents/willow/runs');
    render(withSocket(<DayTimeline agent={agent()} date={today} live />));
    await waitFor(() => expect(FakeSocket.last).not.toBeNull());

    const pushed = run({ id: 'pushed', title: 'Chegou pelo socket', startedAt: Date.parse(`${today}T15:00:00Z`) });
    act(() => FakeSocket.last!.emit({ kind: 'events', agentSlug: 'willow', run: pushed, events: [] }));
    await act(async () => release({ runs: [run({ id: 'old', title: 'Já existia', startedAt: Date.parse(`${today}T14:00:00Z`) })] }));

    expect(await screen.findByText('Chegou pelo socket')).toBeInTheDocument();
    expect(screen.getByText('Já existia')).toBeInTheDocument();
  });
});

describe('HistoryTab', () => {
  it('tells a failed calendar apart from an empty month', async () => {
    const { HistoryTab } = await import('./HistoryTab');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/days')) return new Response(JSON.stringify({ error: 'fora do ar' }), { status: 500 });
      return new Response(JSON.stringify({ runs: [] }), { status: 200 });
    });
    render(withSocket(<HistoryTab agent={agent()} />));
    expect(await screen.findByRole('alert')).toHaveTextContent('fora do ar');
    expect(screen.getByRole('textbox', { name: 'Buscar nos eventos do dia' })).toBeInTheDocument();
  });
});

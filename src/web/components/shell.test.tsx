import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary, Segment } from '../../shared/types';
import { MAX_TOASTS, ToastProvider, useToast } from '../hooks/toasts';
import { Controls } from './Controls';
import { Sidebar } from './Sidebar';
import { Toaster } from './Toaster';

const agent = (over: Partial<AgentSummary> = {}): AgentSummary => ({
  id: over.slug ?? 'a1',
  slug: 'willow',
  name: 'Willow',
  kind: 'runtime',
  project: 'questlog',
  segmentId: null,
  parentSlug: null,
  icon: null,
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

const SEGMENTS: Segment[] = [
  { id: 'seg-aeth', slug: 'aetherius', name: 'Aetherius', description: '', icon: 'bot' },
  { id: 'seg-pogo', slug: 'pogo', name: 'Pogo', description: '', icon: 'gamepad-2' },
];

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
});

describe('Sidebar', () => {
  const fleet = [
    agent({ slug: 'willow', segmentId: 'seg-pogo', status: 'working' }),
    agent({ slug: 'overlay', segmentId: 'seg-pogo' }),
    agent({ slug: 'team', segmentId: 'seg-aeth' }),
  ];
  const renderAt = (path: string, connected = true) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <Sidebar segments={SEGMENTS} agents={fleet} connected={connected} />
      </MemoryRouter>,
    );

  it('lists the segments with their counts, says which one is live, and marks the agent page segment', () => {
    renderAt('/agents/willow');
    const pogo = screen.getByRole('link', { name: /Pogo/ });
    expect(pogo).toHaveAttribute('href', '/s/pogo');
    expect(pogo).toHaveAttribute('aria-current', 'page');
    expect(pogo).toHaveTextContent('ao vivo');
    expect(pogo).toHaveTextContent('2');
    expect(screen.getByRole('link', { name: /Aetherius/ })).not.toHaveTextContent('ao vivo');
    expect(screen.queryByRole('link', { name: /Sem segmento/ })).not.toBeInTheDocument();
    expect(screen.queryByText('reconectando')).not.toBeInTheDocument();
  });

  it('collapses to icons, remembers it, and only speaks of the connection when it drops', async () => {
    const { unmount } = renderAt('/backlog', false);
    expect(screen.getByRole('link', { name: 'Backlog' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('reconectando')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Recolher menu' }));
    expect(screen.getByRole('link', { name: /Pogo/ })).toHaveAttribute('title', 'Pogo');
    unmount();

    renderAt('/');
    expect(screen.getByRole('button', { name: 'Expandir menu' })).toBeInTheDocument();
  });
});

describe('toasts', () => {
  function Fire({ n }: { n: number }) {
    const toast = useToast();
    return (
      <button type="button" onClick={() => Array.from({ length: n }, (_, i) => toast({ tone: 'info', title: `Aviso ${i + 1}` }))}>
        disparar
      </button>
    );
  }

  it('keeps the newest four and closes on its own after the duration', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(
      <ToastProvider>
        <Fire n={6} />
        <Toaster />
      </ToastProvider>,
    );
    act(() => screen.getByRole('button', { name: 'disparar' }).click());
    const shown = screen.getAllByRole('status').map((t) => within(t).getByText(/^Aviso/).textContent);
    expect(shown).toEqual(['Aviso 3', 'Aviso 4', 'Aviso 5', 'Aviso 6']);
    expect(shown).toHaveLength(MAX_TOASTS);

    act(() => vi.advanceTimersByTime(5_100));
    expect(screen.queryAllByRole('status')).toHaveLength(0);
  });

  it('announces a state change and undoes it from the toast', async () => {
    const posted: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const { state } = JSON.parse(String(init?.body)) as { state: AgentSummary['desiredState'] };
      posted.push(state);
      return new Response(JSON.stringify({ agent: agent({ desiredState: state, paused: state === 'paused' }) }));
    });
    render(
      <ToastProvider>
        <Controls agent={agent()} onChange={() => {}} />
        <Toaster />
      </ToastProvider>,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Pausar' }));
    const toast = await screen.findByRole('status');
    expect(toast).toHaveTextContent('Pausado');
    expect(toast).toHaveTextContent('termina o passo atual e não pega o próximo');
    expect(within(toast).getByText('questlog')).toBeInTheDocument();

    await userEvent.click(within(toast).getByRole('button', { name: 'Desfazer' }));
    await waitFor(() => expect(posted).toEqual(['paused', 'online']));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});

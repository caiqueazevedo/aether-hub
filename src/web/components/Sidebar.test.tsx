import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary, Segment } from '../../shared/types';
import { FleetSocketProvider } from '../hooks/fleet-socket';
import { currentItem, Sidebar } from './Sidebar';

const agent = (over: Partial<AgentSummary>): AgentSummary => ({
  id: over.slug ?? 'x',
  slug: 'x',
  name: 'X',
  kind: 'runtime',
  project: 'questlog',
  segmentId: null,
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
  { id: 'seg-pogo', slug: 'pogo', name: 'Pogo', description: '', icon: 'gamepad-2' },
  { id: 'seg-aeth', slug: 'aetherius', name: 'Aetherius', description: '', icon: 'brain' },
];

const FLEET = [
  agent({ slug: 'willow', name: 'Willow', status: 'working', segmentId: 'seg-pogo' }),
  agent({ slug: 'auditor', name: 'Auditor', status: 'offline', segmentId: 'seg-pogo' }),
  agent({ slug: 'team', name: 'Equipe', status: 'online', segmentId: 'seg-aeth' }),
  agent({ slug: 'lyra', name: 'Lyra' }),
];

/** Opens when `open` is true, like the FleetRoom socket; stays down otherwise. */
function socket(open: boolean) {
  return class {
    static OPEN = 1;
    readyState = open ? 1 : 0;
    onopen: (() => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    constructor() {
      if (open) queueMicrotask(() => this.onopen?.());
    }
    send() {}
    close() {}
  };
}

function renderAt(path: string) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    const body = url === '/api/segments' ? { segments: SEGMENTS } : url === '/api/agents' ? { agents: FLEET } : {};
    return new Response(JSON.stringify(body), { status: 200 });
  });
  return render(
    <FleetSocketProvider url="ws://t">
      <MemoryRouter initialEntries={[path]}>
        <Sidebar />
      </MemoryRouter>
    </FleetSocketProvider>,
  );
}

beforeEach(() => vi.stubGlobal('WebSocket', socket(true)));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('currentItem', () => {
  it('maps the route to the item it belongs to; an agent page belongs to its segment', () => {
    expect(currentItem('/', SEGMENTS, FLEET)).toBe('home');
    expect(currentItem('/s/aetherius', SEGMENTS, FLEET)).toBe('aetherius');
    expect(currentItem('/agents/willow', SEGMENTS, FLEET)).toBe('pogo');
    expect(currentItem('/agents/lyra', SEGMENTS, FLEET)).toBe('sem-segmento');
    expect(currentItem('/board', SEGMENTS, FLEET)).toBeNull();
  });
});

describe('Sidebar', () => {
  it('lists each segment with its agent count and says which ones are live', async () => {
    renderAt('/');
    const pogo = await screen.findByRole('link', { name: /Pogo/ });
    expect(pogo).toHaveAttribute('href', '/s/pogo');
    expect(pogo).toHaveTextContent('ao vivo');
    expect(pogo).toHaveTextContent('2');
    const aetherius = screen.getByRole('link', { name: /Aetherius/ });
    expect(aetherius).not.toHaveTextContent('ao vivo');
    expect(screen.getByRole('link', { name: /Sem segmento/ })).toHaveAttribute('href', '/s/sem-segmento');
    expect(screen.getByRole('link', { name: 'Segmentos' })).toHaveAttribute('aria-current', 'page');
  });

  it('highlights the segment of the agent on screen', async () => {
    renderAt('/agents/willow');
    await waitFor(() => expect(screen.getByRole('link', { name: /Pogo/ })).toHaveAttribute('aria-current', 'page'));
    expect(screen.getByRole('link', { name: 'Segmentos' })).not.toHaveAttribute('aria-current');
  });

  it('keeps the team screens one click away', async () => {
    renderAt('/backlog/P-004');
    const team = screen.getByRole('navigation', { name: 'Equipe' });
    expect(within(team).getByRole('link', { name: 'Backlog' })).toHaveAttribute('aria-current', 'page');
    expect(within(team).getByRole('link', { name: 'Quadro' })).toHaveAttribute('href', '/board');
  });

  it('collapses to icons, and remembers it', async () => {
    const { unmount } = renderAt('/');
    await screen.findByRole('link', { name: /Pogo/ });
    await userEvent.click(screen.getByRole('button', { name: 'Recolher menu' }));
    expect(screen.queryByText('Agent Hub')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Pogo' })).toHaveAttribute('title', 'Pogo');
    unmount();

    renderAt('/');
    expect(screen.getByRole('button', { name: 'Expandir menu' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('says it is reconnecting only while the socket is down', async () => {
    const { unmount } = renderAt('/');
    await screen.findByRole('link', { name: /Pogo/ });
    await waitFor(() => expect(screen.queryByText('reconectando')).not.toBeInTheDocument());
    unmount();

    vi.stubGlobal('WebSocket', socket(false));
    renderAt('/');
    expect(screen.getByText('reconectando')).toHaveAttribute('title', 'Reconectando…');

    // Collapsed, the badge is only a dot: it still has to say what it means.
    await userEvent.click(screen.getByRole('button', { name: 'Recolher menu' }));
    expect(screen.getByRole('img', { name: 'reconectando' })).toBeInTheDocument();
  });
});

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary } from '../../shared/types';
import { FleetSocketProvider } from '../hooks/fleet-socket';
import { AgentView } from './AgentView';
import { FleetView } from './FleetView';

class SilentSocket {
  static OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  send() {}
  close() {}
}

const agent = (over: Partial<AgentSummary>): AgentSummary => ({
  id: over.slug ?? 'x',
  slug: 'x',
  name: 'X',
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

const FLEET = [
  agent({ slug: 'willow', name: 'Willow', status: 'working', project: 'questlog' }),
  agent({ slug: 'auditor', name: 'Auditor', kind: 'claude-code', controllable: false, status: 'offline', project: 'questlog' }),
  agent({ slug: 'lyra', name: 'Lyra', status: 'online', project: 'aetherion' }),
];

function serve(body: unknown) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url === '/api/agents') return new Response(JSON.stringify({ agents: FLEET }), { status: 200 });
    if (url.startsWith('/api/agents/willow/runs')) return new Response(JSON.stringify({ runs: [] }), { status: 200 });
    if (url.startsWith('/api/agents/willow/days')) return new Response(JSON.stringify({ days: {} }), { status: 200 });
    if (url === '/api/agents/willow') return new Response(JSON.stringify(body), { status: 200 });
    return new Response('{}', { status: 404 });
  });
}

function Where() {
  const { search } = useLocation();
  return <output data-testid="search">{search}</output>;
}

beforeEach(() => vi.stubGlobal('WebSocket', SilentSocket));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('FleetView', () => {
  it('counts statuses and filters by status and project', async () => {
    serve({});
    render(
      <FleetSocketProvider url="ws://t">
        <MemoryRouter>
          <FleetView />
        </MemoryRouter>
      </FleetSocketProvider>,
    );

    expect(await screen.findByText('1 trabalhando · 1 online · 1 offline')).toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(3);

    await userEvent.click(screen.getByRole('button', { name: 'Trabalhando' }));
    expect(screen.getAllByRole('article').map((a) => within(a).getByText(/Willow|Auditor|Lyra/).textContent)).toEqual(['Willow']);
    expect(screen.getByRole('button', { name: 'Trabalhando' })).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(screen.getByRole('button', { name: 'Todos' }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Filtrar por projeto' }), 'aetherion');
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Abrir Lyra' })).toHaveAttribute('href', '/agents/lyra');
  });
});

describe('AgentView tabs', () => {
  it('moves between tabs with the arrow keys and keeps the tab in the URL', async () => {
    serve({ agent: FLEET[0] });
    render(
      <FleetSocketProvider url="ws://t">
        <MemoryRouter initialEntries={['/agents/willow']}>
          <Routes>
            <Route
              path="/agents/:slug"
              element={
                <>
                  <AgentView />
                  <Where />
                </>
              }
            />
          </Routes>
        </MemoryRouter>
      </FleetSocketProvider>,
    );

    const live = await screen.findByRole('tab', { name: 'Ao vivo' });
    expect(live).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'tab-live');

    live.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Hoje' })).toHaveFocus();
    expect(screen.getByTestId('search')).toHaveTextContent('?tab=today');

    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(screen.getByRole('tab', { name: 'Histórico' })).toHaveAttribute('aria-selected', 'true');
  });
});

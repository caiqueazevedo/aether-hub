import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary, Segment } from '../../shared/types';
import { layoutRow } from '../components/AgentGraph';
import { FleetSocketProvider } from '../hooks/fleet-socket';
import { SegmentView } from './SegmentView';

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
  segmentId: 'seg-pogo',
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

const SEGMENTS: Segment[] = [{ id: 'seg-pogo', slug: 'pogo', name: 'Pogo', description: '', icon: 'gamepad-2' }];

const FLEET = [
  agent({
    slug: 'willow',
    name: 'Willow',
    status: 'working',
    description: 'Importa eventos das notícias.',
    lastEvent: { id: 1, runId: 'r', agentId: 'willow', ts: 1, type: 'stage', level: 'info', message: 'Extraindo', payload: null },
    today: { runs: 12, failures: 1, costUsd: 0.42 },
  }),
  agent({ slug: 'digest', name: 'Resumo', paused: true, desiredState: 'paused' }),
  agent({ slug: 'auditor', name: 'Auditor', kind: 'claude-code', controllable: false, status: 'offline' }),
];

function Where() {
  const { pathname } = useLocation();
  return <output data-testid="where">{pathname}</output>;
}

function renderAt(path: string, agents: 'ok' | 'fail' | 'pending' = 'ok') {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url === '/api/agents' && agents === 'fail') return new Response(JSON.stringify({ error: 'D1 indisponível' }), { status: 503 });
    if (url === '/api/agents' && agents === 'pending') return new Promise<Response>(() => {});
    const body = url === '/api/segments' ? { segments: SEGMENTS } : url === '/api/agents' ? { agents: FLEET } : url === '/api/services' ? { services: [] } : {};
    return new Response(JSON.stringify(body), { status: 200 });
  });
  return render(
    <FleetSocketProvider url="ws://t">
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/s/:segment" element={<SegmentView />} />
          <Route path="/agents/:slug" element={<p>página do agente</p>} />
        </Routes>
        <Where />
      </MemoryRouter>
    </FleetSocketProvider>,
  );
}

beforeEach(() => vi.stubGlobal('WebSocket', SilentSocket));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('layoutRow', () => {
  it('puts each agent one unit apart on a single row, tighter when the segment is dense', () => {
    const normal = layoutRow(3, false);
    expect([normal.x(0), normal.x(2), normal.width, normal.height]).toEqual([95, 475, 570, 210]);
    expect(layoutRow(13, true).x(1)).toBe(207);
  });
});

describe('SegmentView graph', () => {
  it('draws each agent as a node that says its status', async () => {
    renderAt('/s/pogo');
    expect(await screen.findByRole('button', { name: 'Willow, trabalhando' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Resumo, online, pausado' })).toHaveTextContent('pausado');
    expect(screen.getByRole('button', { name: 'Auditor, offline' })).toBeInTheDocument();
    expect(screen.getByText('clique em um agente para ver os detalhes')).toBeInTheDocument();
  });

  it('opens the details of a picked node, with its controls and a way to the agent page', async () => {
    renderAt('/s/pogo');
    const willow = await screen.findByRole('button', { name: 'Willow, trabalhando' });
    await userEvent.click(willow);

    expect(willow).toHaveAttribute('aria-pressed', 'true');
    const detail = screen.getByRole('complementary', { name: 'Detalhes de Willow' });
    expect(detail).toHaveTextContent('Importa eventos das notícias.');
    expect(detail).toHaveTextContent('Fazendo agora: Extraindo');
    expect(within(detail).getByText('12 runs')).toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Iniciar' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('clique em um agente para ver os detalhes')).not.toBeInTheDocument();

    await userEvent.click(within(detail).getByRole('link', { name: /Abrir agente/ }));
    expect(screen.getByTestId('where')).toHaveTextContent('/agents/willow');
  });

  it('closes the details from the panel or by picking the node again, and the edit form takes the panel', async () => {
    renderAt('/s/pogo');
    const willow = await screen.findByRole('button', { name: 'Willow, trabalhando' });
    await userEvent.click(willow);
    await userEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();

    await userEvent.click(willow);
    await userEvent.click(willow);
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();

    await userEvent.click(willow);
    const edit = screen.getByRole('button', { name: /Editar/ });
    await userEvent.click(edit);
    expect(edit).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('form', { name: 'Editar segmento' })).toBeInTheDocument();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });

  it('edits the segment even while its agents fail to load or are still loading', async () => {
    const { unmount } = renderAt('/s/pogo', 'fail');
    expect(await screen.findByText('D1 indisponível')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Editar/ }));
    expect(screen.getByRole('form', { name: 'Editar segmento' })).toBeInTheDocument();
    unmount();

    renderAt('/s/pogo', 'pending');
    await userEvent.click(await screen.findByRole('button', { name: /Editar/ }));
    expect(screen.getByText('carregando…')).toBeInTheDocument();
    expect(screen.getByRole('form', { name: 'Editar segmento' })).toBeInTheDocument();
  });

  it('dims the agents a filter leaves out instead of removing them', async () => {
    renderAt('/s/pogo');
    await screen.findByRole('button', { name: 'Willow, trabalhando' });
    await userEvent.click(screen.getByRole('button', { name: 'Offline' }));

    const nodes = screen.getAllByRole('article', { hidden: true });
    expect(nodes).toHaveLength(3);
    const dimmed = nodes.filter((n) => n.getAttribute('aria-hidden') === 'true');
    expect(dimmed.map((n) => within(n).getByRole('button', { hidden: true }).getAttribute('aria-label'))).toEqual(['Willow, trabalhando', 'Resumo, online, pausado']);
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Abrir Auditor' })).toBeInTheDocument();
  });
});

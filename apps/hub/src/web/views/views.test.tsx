import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary, AgentTalk, Segment } from '../../shared/types';
import { FleetSocketProvider } from '../hooks/fleet-socket';
import { groupBySegment, summarizeSegment } from '../lib/segments';
import { AgentView } from './AgentView';
import { SegmentsView } from './SegmentsView';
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
  { id: 'seg-aeth', slug: 'aetherius', name: 'Aetherius', description: 'A equipe autônoma', icon: 'bot' },
  { id: 'seg-pogo', slug: 'pogo', name: 'Pogo', description: 'Agentes do Questlog, Pokémon GO', icon: 'gamepad-2' },
  { id: 'seg-empty', slug: 'vazio', name: 'Vazio', description: '', icon: 'folder' },
];

const event = (message: string, ts: number) => ({ id: ts, runId: 'r', agentId: 'a', ts, type: 'stage' as const, level: 'info' as const, message, payload: null });

const FLEET = [
  agent({
    slug: 'willow',
    name: 'Willow',
    status: 'working',
    segmentId: 'seg-pogo',
    lastEvent: event('Coletando páginas', 20),
    today: { runs: 2, failures: 1, costUsd: 0.5 },
  }),
  agent({ slug: 'auditor', name: 'Auditor', kind: 'claude-code', controllable: false, status: 'offline', segmentId: 'seg-pogo', today: { runs: 1, failures: 0, costUsd: 0.25 } }),
  agent({ slug: 'overlay', name: 'Overlay', status: 'online', segmentId: 'seg-pogo', project: 'questlog-overlay' }),
  agent({ slug: 'team', name: 'Equipe autônoma', status: 'online', segmentId: 'seg-aeth', project: 'agent-team' }),
  agent({ slug: 'lyra', name: 'Lyra', status: 'online', project: 'aetherion' }),
];

interface Call {
  method: string;
  url: string;
  body: unknown;
}

/** A scripted hub API; returns the calls it saw so tests can check what the page sent. */
function serve(opts: { agents?: AgentSummary[]; failMove?: boolean; talk?: AgentTalk[] } = {}) {
  const agents = opts.agents ?? FLEET;
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

    if (url === '/api/segments' && method === 'GET') return json({ segments: SEGMENTS });
    if (url === '/api/segments' && method === 'POST') return json({ segment: { id: 'seg-new', slug: 'novo', description: '', ...body } }, 201);
    if (url.startsWith('/api/segments/') && method === 'DELETE') return json({ released: 3 });
    if (url === '/api/agents') return json({ agents });
    if (url === '/api/links') return json({ talk: opts.talk ?? [] });
    if (url === '/api/agents/willow' && method === 'PATCH') {
      if (opts.failMove) return json({ error: 'segmento "aetherius" nao existe' }, 400);
      if (body && typeof body === 'object' && 'parent' in body) return json({ agent: { ...FLEET[0], parentSlug: (body as { parent: string | null }).parent, asOf: 1 } });
      const target = SEGMENTS.find((s) => s.slug === (body as { segment: string }).segment);
      return json({ agent: { ...FLEET[0], segmentId: target?.id ?? null, asOf: 1 } });
    }
    if (url === '/api/agents/willow') return json({ agent: FLEET[0] });
    if (url.startsWith('/api/agents/willow/runs')) return json({ runs: [] });
    if (url.startsWith('/api/agents/willow/days')) return json({ days: {} });
    return json({}, 404);
  });
  return calls;
}

function Where() {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{`${pathname}${search}`}</output>;
}

function renderAt(path: string) {
  return render(
    <FleetSocketProvider url="ws://t">
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/segmentos" element={<SegmentsView />} />
          <Route path="/s/:segment" element={<SegmentView />} />
          <Route path="/agents/:slug" element={<AgentView />} />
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

describe('segment helpers', () => {
  it('groups agents in the segments order, with the loose ones last, including those whose segment is gone', () => {
    const orphan = agent({ slug: 'orphan', segmentId: 'seg-deleted' });
    const groups = groupBySegment(SEGMENTS, [...FLEET, orphan]);
    expect(groups.map((g) => [g.slug, g.agents.map((a) => a.slug)])).toEqual([
      ['aetherius', ['team']],
      ['pogo', ['willow', 'auditor', 'overlay']],
      ['vazio', []],
      ['sem-segmento', ['lyra', 'orphan']],
    ]);
  });

  it('shows no "Sem segmento" group when every agent has a segment', () => {
    expect(groupBySegment(SEGMENTS, FLEET.slice(0, 4)).map((g) => g.slug)).not.toContain('sem-segmento');
  });

  it('sums a segment and picks the latest thing a working agent reported', () => {
    const second = agent({ slug: 'w2', name: 'W2', status: 'working', lastEvent: event('mais recente', 30) });
    const stats = summarizeSegment([...FLEET.slice(0, 3), second]);
    expect(stats).toMatchObject({ total: 4, working: 2, online: 1, offline: 1, today: { runs: 3, failures: 1, costUsd: 0.75 } });
    expect(stats.doingNow).toEqual({ agent: 'W2', message: 'mais recente' });
  });
});

describe('SegmentsView (home)', () => {
  it('shows one card per segment with its numbers, then the loose agents', async () => {
    serve();
    renderAt('/segmentos');
    const pogo = await screen.findByRole('link', { name: /Pogo/ });
    expect(pogo).toHaveAttribute('href', '/s/pogo');
    expect(within(pogo).getByText('3 agentes')).toBeInTheDocument();
    expect(within(pogo).getByText(/1 trabalhando/)).toBeInTheDocument();
    expect(within(pogo).getByText('Coletando páginas')).toBeInTheDocument();
    expect(within(pogo).getByText('3 runs')).toBeInTheDocument();
    expect(within(pogo).getByText('US$ 0,75')).toBeInTheDocument();

    const cards = screen.getAllByRole('link').filter((l) => l.getAttribute('href')?.startsWith('/s/'));
    expect(cards.map((c) => c.getAttribute('href'))).toEqual(['/s/aetherius', '/s/pogo', '/s/vazio', '/s/sem-segmento']);
    expect(within(screen.getByRole('link', { name: /Vazio/ })).getByText('Nenhum agente ainda.')).toBeInTheDocument();
  });

  it('creates a segment from the form', async () => {
    const calls = serve();
    renderAt('/segmentos');
    await userEvent.click(await screen.findByRole('button', { name: /Novo segmento/ }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Nome' }), 'Laboratório');
    await userEvent.click(screen.getByRole('button', { name: 'Laboratório' })); // the flask icon
    await userEvent.click(screen.getByRole('button', { name: 'Criar segmento' }));

    await waitFor(() => expect(screen.queryByRole('form', { name: 'Novo segmento' })).not.toBeInTheDocument());
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ name: 'Laboratório', description: '', icon: 'flask-conical' });
  });
});

describe('SegmentView', () => {
  const node = (name: RegExp) => screen.getByRole('button', { name });

  it('draws the agents of the segment as nodes, and the filter dims the others without hiding them', async () => {
    serve();
    renderAt('/s/pogo');
    expect(await screen.findByRole('heading', { name: 'Pogo' })).toBeInTheDocument();
    expect(screen.getByText(/1 trabalhando · 1 online · 1 offline/)).toBeInTheDocument();
    expect(node(/^Willow, trabalhando/)).toBeInTheDocument();
    expect(node(/^Auditor, offline/)).toBeInTheDocument();
    expect(node(/^Overlay, online/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Lyra/ })).not.toBeInTheDocument();

    // The canvas fills its box instead of relying on height: 100%, which is zero under a min-height-only parent.
    const canvas = node(/^Willow/).closest('.graph-canvas');
    expect(canvas).toHaveClass('absolute', 'inset-0');
    expect(canvas).not.toHaveClass('h-full');

    await userEvent.click(screen.getByRole('button', { name: 'Trabalhando' }));
    expect(node(/^Willow/)).not.toHaveAttribute('data-dim');
    expect(node(/^Auditor/)).toHaveAttribute('data-dim');
    expect(node(/^Overlay/)).toHaveAttribute('data-dim');
  });

  it('opens the detail of a clicked node, with its connections and the way to the agent page', async () => {
    serve({ agents: [FLEET[0], { ...FLEET[2], parentSlug: 'willow' }, FLEET[1]] });
    renderAt('/s/pogo');
    await userEvent.click(await screen.findByRole('button', { name: /^Willow/ }));

    const panel = screen.getByRole('complementary', { name: 'Detalhes de Willow' });
    expect(within(panel).getByText('Coletando páginas')).toBeInTheDocument();
    expect(within(panel).getByText('Overlay').closest('li')).toHaveTextContent('subordinado');
    expect(within(panel).getByRole('link', { name: /Abrir agente/ })).toHaveAttribute('href', '/agents/willow');

    await userEvent.click(within(panel).getByRole('button', { name: 'Fechar' }));
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });

  it('animates the links whose agents talked a moment ago, peers included', async () => {
    const recent = Date.now() - 2_000;
    serve({
      agents: [FLEET[0], { ...FLEET[2], parentSlug: 'willow' }, FLEET[1]],
      talk: [
        { from: 'overlay', to: 'willow', lastAt: recent, count: 3 },
        { from: 'auditor', to: 'overlay', lastAt: Date.now() - 3_600_000, count: 1 },
      ],
    });
    renderAt('/s/pogo');
    expect(await screen.findByText(/1 conexão ativa/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Overlay, comunicando' })).toHaveAttribute('data-talking');
    expect(screen.getByRole('button', { name: /^Auditor/ })).not.toHaveAttribute('data-talking');

    await userEvent.click(screen.getByRole('button', { name: /^Auditor/ }));
    expect(within(screen.getByRole('complementary')).getByText('Overlay').closest('li')).toHaveTextContent('par');
  });

  it('lists the loose agents under sem-segmento, and says when a segment no longer exists', async () => {
    serve();
    const { unmount } = renderAt('/s/sem-segmento');
    expect(await screen.findByRole('heading', { name: 'Sem segmento' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Lyra, online/ })).toBeInTheDocument();
    unmount();

    renderAt('/s/apagado');
    expect(await screen.findByText('Este segmento não existe mais.')).toBeInTheDocument();
  });

  it('asks before deleting, says how many agents are released, and goes home after', async () => {
    const calls = serve();
    renderAt('/s/pogo');
    await userEvent.click(await screen.findByRole('button', { name: /Editar/ }));
    expect(screen.getByRole('button', { name: /Editar/ })).toHaveAttribute('aria-pressed', 'true');

    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await userEvent.click(screen.getByRole('button', { name: /Apagar segmento/ }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('3 agentes vão para "Sem segmento"'));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);

    confirm.mockReturnValue(true);
    await userEvent.click(screen.getByRole('button', { name: /Apagar segmento/ }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^\/segmentos$/));
    expect(calls.find((c) => c.method === 'DELETE')?.url).toBe('/api/segments/pogo');
  });
});

describe('AgentView', () => {
  it('leads back to the agent segment and moves the agent from its page', async () => {
    const calls = serve();
    renderAt('/agents/willow');
    const back = await screen.findByRole('link', { name: /Pogo/ });
    expect(back).toHaveAttribute('href', '/s/pogo');

    const picker = await screen.findByRole('combobox', { name: 'Segmento' });
    await waitFor(() => expect(picker).toHaveValue('pogo'));
    await userEvent.selectOptions(picker, 'aetherius');
    await waitFor(() => expect(screen.getByRole('link', { name: /Aetherius/ })).toHaveAttribute('href', '/s/aetherius'));
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ segment: 'aetherius' });
  });

  it('hangs the agent below another of its segment', async () => {
    const calls = serve();
    renderAt('/agents/willow');
    const picker = await screen.findByRole('combobox', { name: 'Superior' });
    await waitFor(() => expect(within(picker).getAllByRole('option').map((o) => o.textContent)).toEqual(['Nenhum', 'Auditor', 'Overlay']));
    await userEvent.selectOptions(picker, 'overlay');
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ parent: 'overlay' }));
    expect(picker).toHaveValue('overlay');
  });

  it('snaps back and says why when the move is refused', async () => {
    serve({ failMove: true });
    renderAt('/agents/willow');
    const picker = await screen.findByRole('combobox', { name: 'Segmento' });
    await waitFor(() => expect(picker).toHaveValue('pogo'));
    await userEvent.selectOptions(picker, 'aetherius');
    expect(await screen.findByRole('alert')).toHaveTextContent('nao existe');
    expect(picker).toHaveValue('pogo');
  });

  it('moves between tabs with the arrow keys and keeps the tab in the URL', async () => {
    serve();
    renderAt('/agents/willow');
    const live = await screen.findByRole('tab', { name: 'Ao vivo' });
    expect(live).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'tab-live');

    live.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Hoje' })).toHaveFocus();
    expect(screen.getByTestId('where')).toHaveTextContent('?tab=today');

    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(screen.getByRole('tab', { name: 'Histórico' })).toHaveAttribute('aria-selected', 'true');
  });
});

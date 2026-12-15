import userEvent from '@testing-library/user-event';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpsView, PortfolioApp } from '../../shared/types';
import { FleetSocketProvider } from '../hooks/fleet-socket';
import { CockpitView, commitAgeDays } from './CockpitView';

class SilentSocket {
  static OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  send() {}
  close() {}
}

const NOW = Date.parse('2026-10-20T12:00:00-03:00');

const app = (over: Partial<PortfolioApp>): PortfolioApp => ({
  id: 'x',
  name: 'X',
  parent: null,
  tier: 'foco',
  front: null,
  status: 'ativo',
  path: 'G:\\x',
  docs: null,
  resume: null,
  openTasks: 0,
  doneTasks: 0,
  testsTotal: 0,
  testsTested: 0,
  nextTask: null,
  lastCommit: null,
  tierAt: null,
  ...over,
});

const APPS = [
  app({ id: 'affection', name: 'Affection', front: 'affection', openTasks: 4, testsTotal: 3, testsTested: 1, lastCommit: '2026-10-19', nextTask: 'Ligar a GPU' }),
  app({ id: 'genese', name: 'Gênese', front: 'affection', lastCommit: '2026-10-01' }),
  app({ id: 'zenid', name: 'ZenID', front: 'zenid', lastCommit: '2026-10-18' }),
  app({ id: 'aether', name: 'Aether', tier: 'gaveta', resume: 'Retomar pelo OAuth.' }),
  app({ id: 'old', name: 'Old', tier: 'quarentena' }),
];

const ops = (over: Partial<OpsView>): OpsView => ({
  source: 'madrugada',
  reportedAt: NOW - 5_000,
  takenAt: NOW - 5_000,
  tree: {
    root: 'main',
    nodes: [
      { id: 'main', parent: null, kind: 'group', name: 'Main', activity: '', status: 'rodando', progress: 40, started: null, elapsed_s: null, eta_s: null, note: '', queue: [], details: [] },
      { id: 'qa', parent: 'main', kind: 'task', name: 'QA estudos', activity: 'rodando lote 3', status: 'falhou', progress: null, started: null, elapsed_s: null, eta_s: null, note: '', queue: [], details: [] },
    ],
  },
  sections: { gpu: { value: { ok: true, gpus: [{ mem_used_mb: 8192, mem_total_mb: 24576, util_pct: 0 }] }, error: null, at: NOW } },
  alerts: [{ kind: 'failed', level: 'error', nodeId: 'qa', message: 'QA estudos falhou', since: NOW }],
  events: [{ id: 1, source: 'madrugada', at: NOW - 60_000, level: 'error', kind: 'failed', nodeId: 'qa', message: 'QA estudos falhou' }],
  ...over,
});

function serve(opsView: OpsView | null) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
    if (url === '/api/cockpit/portfolio') return json({ portfolio: { apps: APPS, reportedAt: NOW - 30_000 } });
    if (url === '/api/cockpit/ops/madrugada')
      return json({ ops: opsView ?? { source: 'madrugada', reportedAt: null, takenAt: null, tree: null, sections: {}, alerts: [], events: [] } });
    if (url === '/api/agents') return json({ agents: [] });
    if (url === '/api/services') return json({ services: [] });
    return json({});
  });
}

const renderCockpit = (tab: 'portfolio' | 'execucao') =>
  render(
    <FleetSocketProvider url="ws://t">
      <MemoryRouter>
        <CockpitView tab={tab} now={NOW} />
      </MemoryRouter>
    </FleetSocketProvider>,
  );

beforeEach(() => vi.stubGlobal('WebSocket', SilentSocket));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('commitAgeDays', () => {
  it('counts whole days and is null without a commit', () => {
    expect(commitAgeDays('2026-10-19', NOW)).toBe(1);
    expect(commitAgeDays(null, NOW)).toBeNull();
  });
});

describe('Portfólio', () => {
  it('counts the fronts in focus and groups their apps', async () => {
    serve(null);
    renderCockpit('portfolio');
    expect(await screen.findByLabelText('Frentes em foco')).toHaveTextContent('Foco 2/3');
    const affection = screen.getByRole('article', { name: 'Frente affection' });
    expect(within(affection).getByText('Affection')).toBeInTheDocument();
    expect(within(affection).getByText(/4 tarefas abertas · 2 testes pendentes/)).toBeInTheDocument();
    expect(within(affection).getByText('Próximo: Ligar a GPU')).toBeInTheDocument();
  });

  it('flags a focus app without a commit for over a week', async () => {
    serve(null);
    renderCockpit('portfolio');
    const affection = await screen.findByRole('article', { name: 'Frente affection' });
    expect(within(affection).getAllByLabelText('Parado')).toHaveLength(1);
    expect(within(affection).getByText(/commit há 19 dias/)).toBeInTheDocument();
  });

  it('shows how to resume each app in the drawer', async () => {
    serve(null);
    renderCockpit('portfolio');
    await userEvent.click(await screen.findByRole('button', { name: 'Gaveta' }));
    const gaveta = await screen.findByRole('list', { name: 'Gaveta' });
    expect(within(gaveta).getByText('Retomar pelo OAuth.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Quarentena' }));
    expect(within(screen.getByRole('list', { name: 'Quarentena' })).getByText(/Sem resume/)).toBeInTheDocument();
  });
});

describe('Em execução', () => {
  it('shows the alerts, the tree and the cards of a live panel', async () => {
    serve(ops({}));
    renderCockpit('execucao');
    expect(await screen.findByRole('alert')).toHaveTextContent('QA estudos falhou');
    expect(screen.getByRole('list', { name: 'Árvore da madrugada' })).toHaveTextContent('rodando lote 3');
    expect(screen.getByText(/GPU 0: 0% · 8\/24 GB/)).toBeInTheDocument();
    expect(screen.queryByText(/Painel da madrugada desligado/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Em execução/ })).toHaveTextContent('1');
  });

  it('warns when the panel stopped sending snapshots', async () => {
    serve(ops({ reportedAt: NOW - 10 * 60_000, alerts: [{ kind: 'stale', level: 'warn', nodeId: null, message: 'sem snapshot', since: NOW }] }));
    renderCockpit('execucao');
    expect(await screen.findByText(/Painel da madrugada desligado — último snapshot/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Árvore da madrugada' })).toBeInTheDocument();
  });

  it('says so when no snapshot ever arrived', async () => {
    serve(null);
    renderCockpit('execucao');
    expect(await screen.findByText(/nenhum snapshot ainda/)).toBeInTheDocument();
  });
});

import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BacklogRequest, BoardTask, FleetMessage, RequestDetail } from '../../shared/types';
import { FleetSocketProvider } from '../hooks/fleet-socket';
import { boardColumns, sortRequests, upsert } from '../lib/backlog';
import { BacklogView } from './BacklogView';
import { BoardView } from './BoardView';
import { RequestView } from './RequestView';

/** A socket the test can push through, like the FleetRoom would. */
class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket | null = null;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() {
    FakeSocket.last = this;
  }
  send() {}
  close() {}
  push(message: FleetMessage) {
    act(() => this.onmessage?.({ data: JSON.stringify(message) }));
  }
}

const req = (over: Partial<BacklogRequest>): BacklogRequest => ({
  id: 'P-001',
  project: 'agent-hub',
  title: 'Pedido',
  brief: '',
  priority: 3,
  status: 'new',
  question: null,
  failure: null,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const task = (over: Partial<BoardTask>): BoardTask => ({
  id: 'T-001',
  requestId: null,
  project: 'agent-hub',
  title: 'Tarefa',
  brief: '',
  complexity: 2,
  areas: ['front-end'],
  criteria: [],
  parent: null,
  source: null,
  priority: 3,
  status: 'backlog',
  branch: null,
  pr: null,
  costUsd: 0,
  blockedReason: null,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

interface Call {
  method: string;
  url: string;
  body: unknown;
}

function serve(opts: { requests?: BacklogRequest[]; detail?: RequestDetail; tasks?: BoardTask[] } = {}) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

    if (url === '/api/requests' && method === 'GET') return json({ requests: opts.requests ?? [] });
    if (url === '/api/requests' && method === 'POST') return json({ request: req({ id: 'P-007', ...(body as object) }) }, 201);
    if (url.endsWith('/answer')) {
      const d = opts.detail!;
      return json({ request: { ...d.request, status: 'new', question: null }, message: { id: 99, requestId: d.request.id, author: 'owner', kind: 'answer', text: (body as { text: string }).text, at: 5 } });
    }
    if (url.startsWith('/api/requests/') && method === 'GET') return opts.detail ? json(opts.detail) : json({ error: 'Pedido nao encontrado' }, 404);
    if (url === '/api/tasks') return json({ tasks: opts.tasks ?? [] });
    if (url.startsWith('/api/tasks/') && method === 'PATCH') {
      const t = (opts.tasks ?? []).find((x) => url.endsWith(x.id))!;
      return json({ task: { ...t, status: 'backlog', blockedReason: null, updatedAt: 9 } });
    }
    return json({}, 404);
  });
  return calls;
}

function Where() {
  const { pathname } = useLocation();
  return <output data-testid="where">{pathname}</output>;
}

function renderAt(path: string) {
  return render(
    <FleetSocketProvider url="ws://t">
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/backlog" element={<BacklogView />} />
          <Route path="/backlog/:id" element={<RequestView />} />
          <Route path="/board" element={<BoardView />} />
        </Routes>
        <Where />
      </MemoryRouter>
    </FleetSocketProvider>,
  );
}

beforeEach(() => vi.stubGlobal('WebSocket', FakeSocket));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('backlog helpers', () => {
  it('orders the board: backlog by priority then id, the rest newest first; split counts as delivered', () => {
    const cols = boardColumns([
      task({ id: 'T-003', priority: 2 }),
      task({ id: 'T-001', priority: 3 }),
      task({ id: 'T-002', priority: 2 }),
      task({ id: 'T-004', status: 'done', updatedAt: 1 }),
      task({ id: 'T-005', status: 'split', updatedAt: 2 }),
    ]);
    expect(cols.map((c) => [c.key, c.tasks.map((t) => t.id)])).toEqual([
      ['backlog', ['T-002', 'T-003', 'T-001']],
      ['in_progress', []],
      ['blocked', []],
      ['done', ['T-005', 'T-004']],
    ]);
  });

  it('keeps the newest version of a pushed item and adds unknown ones on top', () => {
    const list = [req({ id: 'P-001', updatedAt: 5 })];
    expect(upsert(list, req({ id: 'P-001', updatedAt: 4, title: 'velho' }))[0].title).toBe('Pedido');
    expect(upsert(list, req({ id: 'P-001', updatedAt: 6, title: 'novo' }))[0].title).toBe('novo');
    expect(upsert(list, req({ id: 'P-002' })).map((r) => r.id)).toEqual(['P-002', 'P-001']);
  });

  it('puts what waits for the owner first', () => {
    const sorted = sortRequests([req({ id: 'P-1', status: 'refined', createdAt: 9 }), req({ id: 'P-2', status: 'needs_input', createdAt: 1 }), req({ id: 'P-3', createdAt: 5 })]);
    expect(sorted.map((r) => r.id)).toEqual(['P-2', 'P-3', 'P-1']);
  });
});

describe('BacklogView', () => {
  it('lists requests with the open question first, and grows live', async () => {
    serve({ requests: [req({ id: 'P-001', title: 'Feito', status: 'refined' }), req({ id: 'P-002', title: 'Vago', status: 'needs_input', question: 'Em qual tela?' })] });
    renderAt('/backlog');
    const list = await screen.findByRole('list', { name: 'Pedidos' });
    await waitFor(() => expect(within(list).getAllByRole('link')).toHaveLength(2));
    const [first, second] = within(list).getAllByRole('link');
    expect(first).toHaveTextContent('Vago');
    expect(first).toHaveTextContent('Em qual tela?');
    expect(first).toHaveTextContent('esperando você');
    expect(second).toHaveTextContent('virou tarefas');
    expect(screen.getByText(/1 esperando você/)).toBeInTheDocument();

    FakeSocket.last!.push({ kind: 'request', request: req({ id: 'P-003', title: 'Chegou agora', createdAt: 10 }) });
    expect(await within(list).findByText('Chegou agora')).toBeInTheDocument();
  });

  it('registers a request, even without details, and opens it', async () => {
    const calls = serve();
    renderAt('/backlog');
    const form = screen.getByRole('form', { name: 'Novo pedido' });
    await userEvent.click(within(form).getByRole('button', { name: 'Registrar pedido' }));
    expect(within(form).getByRole('alert')).toHaveTextContent('título');

    await userEvent.type(within(form).getByLabelText('Título'), 'Mostrar custo no cabeçalho');
    await userEvent.selectOptions(within(form).getByLabelText('Prioridade'), '1');
    await userEvent.click(within(form).getByRole('button', { name: 'Registrar pedido' }));

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/backlog/P-007'));
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ project: 'agent-hub', title: 'Mostrar custo no cabeçalho', brief: '', priority: 1 });
  });
});

describe('RequestView', () => {
  const detail: RequestDetail = {
    request: req({ id: 'P-004', title: 'Custo no cabeçalho', brief: 'custo de hoje', status: 'needs_input', question: 'Mostrar em reais ou dólares?' }),
    messages: [
      { id: 1, requestId: 'P-004', author: 'tasks', kind: 'question', text: 'Qual formato?', at: 2 },
      { id: 2, requestId: 'P-004', author: 'tech-lead', kind: 'question', text: 'Mostrar em reais ou dólares?', at: 3 },
    ],
    tasks: [],
  };

  it('shows the conversation and sends the answer', async () => {
    const calls = serve({ detail });
    renderAt('/backlog/P-004');
    const conversation = await screen.findByRole('region', { name: 'Conversa' });
    expect(within(conversation).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      expect.stringContaining('Qual formato?'),
      expect.stringContaining('Mostrar em reais ou dólares?'),
    ]);

    const form = screen.getByRole('form', { name: 'Responder à equipe' });
    await userEvent.type(within(form).getByLabelText('Sua resposta'), 'Dólares');
    await userEvent.click(within(form).getByRole('button', { name: 'Responder' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/requests/P-004/answer' && (c.body as { text: string }).text === 'Dólares')).toBe(true));
  });

  it('adds what the team says as it happens, and drops the answer box when the question closes', async () => {
    serve({ detail });
    renderAt('/backlog/P-004');
    await screen.findByRole('form', { name: 'Responder à equipe' });

    FakeSocket.last!.push({
      kind: 'request',
      request: { ...detail.request, status: 'refining', question: null, updatedAt: 8 },
      message: { id: 3, requestId: 'P-004', author: 'tasks', kind: 'note', text: 'Entendido, detalhando', at: 8 },
    });
    expect(await screen.findByText('Entendido, detalhando')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Responder à equipe' })).not.toBeInTheDocument();
    expect(screen.getByText('sendo detalhado')).toBeInTheDocument();
  });

  it('says so when the request does not exist', async () => {
    serve();
    renderAt('/backlog/P-999');
    expect(await screen.findByText('Pedido nao encontrado')).toBeInTheDocument();
  });
});

describe('BoardView', () => {
  it('shows the columns and sends a blocked task back to the backlog', async () => {
    const calls = serve({
      tasks: [
        task({ id: 'T-001', title: 'Na fila' }),
        task({ id: 'T-002', title: 'Rodando', status: 'in_progress' }),
        task({ id: 'T-003', title: 'Parada', status: 'blocked', blockedReason: 'Front-end desligado' }),
        task({ id: 'T-004', title: 'Entregue', status: 'done', costUsd: 0.31, pr: 'https://github.com/x/y/pull/1' }),
      ],
    });
    renderAt('/board');
    const blocked = await screen.findByRole('region', { name: 'Bloqueadas' });
    expect(within(await screen.findByRole('region', { name: 'Backlog' })).getByText('Na fila')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Em andamento' })).getByText('Rodando')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Concluídas' })).getByRole('link', { name: 'PR' })).toHaveAttribute('href', 'https://github.com/x/y/pull/1');
    expect(within(blocked).getByText('Front-end desligado')).toBeInTheDocument();

    await userEvent.click(within(blocked).getByRole('button', { name: 'Voltar para o backlog' }));
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Backlog' })).getByText('Parada')).toBeInTheDocument());
    expect(calls.find((c) => c.method === 'PATCH')).toMatchObject({ url: '/api/tasks/T-003', body: { status: 'backlog' } });
  });

  it('moves a card when the team reports a change', async () => {
    serve({ tasks: [task({ id: 'T-001', title: 'Na fila' })] });
    renderAt('/board');
    await within(await screen.findByRole('region', { name: 'Backlog' })).findByText('Na fila');
    FakeSocket.last!.push({ kind: 'task', task: task({ id: 'T-001', title: 'Na fila', status: 'in_progress', updatedAt: 2 }) });
    expect(within(screen.getByRole('region', { name: 'Em andamento' })).getByText('Na fila')).toBeInTheDocument();
  });
});

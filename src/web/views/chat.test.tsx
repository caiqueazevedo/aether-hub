import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, FleetMessage, Presence } from '../../shared/types';
import { FleetSocketProvider } from '../hooks/fleet-socket';
import { mcpCommand, mergeMessages, splitMentions } from '../lib/chat';
import { ChatView } from './ChatView';
import { ConnectionsView } from './ConnectionsView';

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

const msg = (over: Partial<ChatMessage>): ChatMessage => ({
  id: 1,
  authorKind: 'human',
  author: 'caique@example.com',
  authorName: 'caique@example.com',
  text: 'oi',
  mentions: [],
  replyTo: null,
  at: 1_700_000_000_000,
  ...over,
});

const presence: Presence = {
  me: 'caique@example.com',
  members: [{ email: 'caique@example.com', firstSeenAt: 1, lastSeenAt: 2, online: true }],
  agents: [{ slug: 'gerente', name: 'Gerente', kind: 'runtime', icon: 'bot', status: 'online', lastSeenAt: 2, online: true }],
};

interface Call {
  method: string;
  url: string;
  body: unknown;
}

function serve(messages: ChatMessage[] = []) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
    if (url.startsWith('/api/chat/messages') && method === 'GET') return json({ messages, hasMore: false });
    if (url === '/api/chat/messages' && method === 'POST') return json({ message: msg({ id: 99, text: (body as { text: string }).text }) }, 201);
    if (url === '/api/presence') return json(presence);
    if (url === '/api/agents' && method === 'POST') return json({ agent: { slug: 'muse' }, token: 'ah_secret' }, 201);
    return json({}, 404);
  });
  return calls;
}

function renderView(view: React.ReactNode) {
  return render(
    <FleetSocketProvider url="ws://t">
      <MemoryRouter>{view}</MemoryRouter>
    </FleetSocketProvider>,
  );
}

beforeEach(() => vi.stubGlobal('WebSocket', FakeSocket));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('chat helpers', () => {
  it('merges by id in order and splits mentions', () => {
    expect(mergeMessages([msg({ id: 2 })], [msg({ id: 1 }), msg({ id: 2, text: 'novo' })]).map((m) => [m.id, m.text])).toEqual([
      [1, 'oi'],
      [2, 'novo'],
    ]);
    expect(splitMentions('fala @gerente e @ninguem', ['gerente'])).toEqual([
      { kind: 'text', text: 'fala ' },
      { kind: 'mention', slug: 'gerente' },
      { kind: 'text', text: ' e @ninguem' },
    ]);
    expect(mcpCommand('https://hub', 'ah_x')).toContain('https://hub/ingest/mcp');
  });
});

describe('ChatView', () => {
  it('shows the conversation, sends a message and grows live', async () => {
    const calls = serve([msg({ id: 1, text: 'bom dia' })]);
    renderView(<ChatView />);
    const list = await screen.findByRole('region', { name: 'Mensagens' });
    expect(await within(list).findByText('bom dia')).toBeInTheDocument();
    expect(await screen.findByRole('complementary', { name: 'Online agora' })).toHaveTextContent('Gerente');

    await userEvent.type(screen.getByLabelText('Mensagem'), '@gerente status?{Enter}');
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ text: '@gerente status?' }));
    expect(await within(list).findByText('status?', { exact: false })).toBeInTheDocument();

    FakeSocket.last!.push({ kind: 'chat', message: msg({ id: 100, authorKind: 'agent', author: 'gerente', authorName: 'Gerente', text: 'tudo certo', replyTo: 99 }) });
    expect(await within(list).findByText('tudo certo')).toBeInTheDocument();
  });
});

describe('ConnectionsView', () => {
  it('lists who is signed in and shows the token once after connecting an agent', async () => {
    const calls = serve();
    renderView(<ConnectionsView />);
    expect(await screen.findByRole('region', { name: 'Pessoas' })).toHaveTextContent('caique@example.com (você)');
    expect(screen.getByRole('region', { name: 'Agentes' })).toHaveTextContent('Ouvinte ligado');

    const form = screen.getByRole('form', { name: 'Conectar um agente' });
    await userEvent.type(within(form).getByPlaceholderText('gerente'), 'muse');
    await userEvent.click(within(form).getByRole('button', { name: 'Criar e gerar token' }));

    const card = await screen.findByRole('region', { name: 'Token de muse' });
    expect(card).toHaveTextContent('ah_secret');
    expect(card).toHaveTextContent('claude mcp add');
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ slug: 'muse', name: 'muse', kind: 'runtime' });
  });
});

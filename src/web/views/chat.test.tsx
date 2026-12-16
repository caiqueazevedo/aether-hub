import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatAgentPlan, ChatDecisionPanel, ChatIssue, ChatMessage, ChatRoom, FleetMessage, Presence } from '../../shared/types';
import { FleetSocketProvider } from '../hooks/fleet-socket';
import { mcpCommand, mergeMessages, splitMentions } from '../lib/chat';
import { api } from '../lib/api';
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
  attachments: [],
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

const simulatedIssue: ChatIssue = {
  id: 27, title: 'Ajustar busca', description: 'Uma descrição.\n\nSegundo parágrafo.', author: { kind: 'human', name: presence.me },
  assignee: '@gerente', type: 'bug', priority: 'high', status: 'open',
  createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000, dueAt: null,
  project: { id: 'portal', name: 'Portal' }, attachments: [],
};

function serve(messages: ChatMessage[] = [], plans: () => ChatAgentPlan[] = () => [], decisions: ChatDecisionPanel = { questions: [], blockers: [] }) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
    calls.push({ method, url, body });
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
    if (url.startsWith('/api/chat/decisions?') || url === '/api/chat/decisions') return json(decisions);
    if (url.startsWith('/api/chat/decisions/') && method === 'POST') {
      const [question] = decisions.questions;
      if (!question) return json({}, 404);
      const reply = (body as { selection: number[] }).selection;
      const message = msg({ id: 201, roomId: question.roomId, text: 'Decisão registrada: ' + question.options[reply[0]] });
      decisions.questions[0] = { ...question, selection: reply, answeredAt: Date.now(), answerMessageId: message.id };
      decisions.blockers = [];
      return json({ decision: decisions.questions[0], message });
    }
    if (url === '/api/chat/issues/projects') return json({ projects: [{ id: 'portal', name: 'Portal' }] });
    if (url === '/api/chat/issues' && method === 'POST') return json({ issue: simulatedIssue }, 201);
    if (url === '/api/chat/issues/27') return json({ issue: simulatedIssue });
    if (url.startsWith('/api/chat/plans')) return json({ plans: plans() });
    if (url === '/api/chat/rooms') return json({ rooms: [] });
    if (/^\/api\/chat\/messages\/\d+\/card$/.test(url)) {
      const action = body as { selection?: number[] } | null;
      return json({ state: { kind: 'poll', counts: [action?.selection?.includes(0) ? 1 : 0, action?.selection?.includes(1) ? 1 : 0], selection: action?.selection ?? [] } });
    }
    if (url.startsWith('/api/chat/messages') && method === 'GET') return json({ messages, hasMore: false });
    if (url === '/api/chat/messages' && method === 'POST') {
      const sent = body as { text: string; attachments: string[]; card?: ChatMessage['card'] };
      const attachments = sent.attachments.map((key) => ({ key, name: key.split('/').pop()!, type: 'image/png', size: 4, kind: 'image' as const }));
      return json({ message: msg({ id: 99, text: sent.text, attachments, card: sent.card }) }, 201);
    }
    if (url === '/api/chat/uploads' && method === 'POST') {
      const file = (body as FormData).get('file') as File;
      return json({ attachment: { key: `chat/00000000-0000-4000-8000-000000000001/${file.name}`, name: file.name, type: file.type, size: file.size, kind: file.type.split('/')[0] } }, 201);
    }
    if (url.endsWith('/notas.txt')) return new Response('Primeira linha\n<em>Texto literal</em>', { headers: { 'Content-Type': 'text/plain' } });
    if (url === '/api/agents/gerente/profile') return json({
      profile: { slug: 'gerente', name: 'Gerente de produto', role: 'Planejamento e produto',
        primaryPhotoId: null, photos: [], clips: {}, activity: null },
    });
    if (url === '/api/presence') return json(presence);
    if (url === '/api/agents' && method === 'POST') return json({ agent: { slug: 'muse' }, token: 'ah_secret' }, 201);
    if (url === '/api/agents/gerente' && method === 'DELETE') return json({ removed: { slug: 'gerente', archivedAt: 3 } });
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
    await userEvent.click(screen.getByText('Presentes', { selector: 'summary' }));
    expect(await screen.findByRole('region', { name: 'Presentes nesta conversa' })).toHaveTextContent('Gerente');

    await userEvent.type(screen.getByLabelText('Mensagem'), '@gerente status?{Enter}');
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ text: '@gerente status?', attachments: [] }));
    expect(await within(list).findByText('status?', { exact: false })).toBeInTheDocument();

    FakeSocket.last!.push({ kind: 'chat', message: msg({ id: 100, authorKind: 'agent', author: 'gerente', authorName: 'Gerente', text: 'tudo certo', replyTo: 99 }) });
    expect(await within(list).findByText('tudo certo')).toBeInTheDocument();
  });
});

describe('Composer', () => {
  it('keeps the new draft when an earlier send resolves', async () => {
    serve([msg({ text: 'Mensagem recebida' })]);
    const { api } = await import('../lib/api');
    let resolve!: (message: ChatMessage) => void;
    vi.spyOn(api, 'sendChat').mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    renderView(<ChatView />);
    await screen.findByText('Mensagem recebida');
    const field = screen.getByLabelText('Mensagem');
    await userEvent.type(field, 'Primeira{Enter}Segunda');
    expect(field).toHaveValue('Segunda');
    await act(async () => resolve(msg({ id: 2, text: 'Primeira' })));
    expect(field).toHaveValue('Segunda');
    expect(screen.getByText('Primeira')).toBeInTheDocument();
    await userEvent.clear(field);
  });
});

describe('Chat media', () => {
  const att = (kind: 'image' | 'video' | 'audio', name: string) => ({
    key: `chat/00000000-0000-4000-8000-00000000000${kind.length}/${name}`, name, type: `${kind}/x`, size: 2048, kind,
  });

  it('shows images, videos and audio a message carries', async () => {
    serve([msg({ id: 1, text: '', attachments: [att('image', 'foto.png'), att('video', 'demo.mp4'), att('audio', 'nota.webm')] })]);
    renderView(<ChatView />);
    const img = await screen.findByRole('img', { name: 'foto.png' });
    expect(img).toHaveAttribute('src', expect.stringMatching(/^\/api\/chat\/files\/chat\/.+\/foto\.png$/));
    expect(screen.getByLabelText('Vídeo demo.mp4').tagName).toBe('VIDEO');
    expect(screen.getByLabelText('Áudio nota.webm').tagName).toBe('AUDIO');
    expect(screen.getByText('nota.webm · 2 KB')).toBeInTheDocument();
  });

  it('uploads a picked image and sends it without text', async () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }));
    const calls = serve([msg({ text: 'Mensagem recebida' })]);
    renderView(<ChatView />);
    await screen.findByText('Mensagem recebida');
    const send = screen.getByRole('button', { name: /Enviar/ });
    expect(send).toBeDisabled();
    const input = document.querySelector('input[type=file]') as HTMLInputElement;
    await userEvent.upload(input, new File(['png!'], 'tela.png', { type: 'image/png' }));
    expect(await screen.findByText('Imagem · 4 B')).toBeInTheDocument();
    await waitFor(() => expect(send).toBeEnabled());
    await userEvent.click(send);
    await waitFor(() =>
      expect(calls.find((c) => c.url === '/api/chat/messages' && c.method === 'POST')?.body).toEqual({
        text: '', attachments: ['chat/00000000-0000-4000-8000-000000000001/tela.png'],
      }),
    );
    expect(await screen.findByRole('img', { name: 'tela.png' })).toBeInTheDocument();
  });

  it('refuses what is not image, video or audio before uploading', async () => {
    const calls = serve([msg({ text: 'Mensagem recebida' })]);
    renderView(<ChatView />);
    await screen.findByText('Mensagem recebida');
    const input = document.querySelector('input[type=file]') as HTMLInputElement;
    await userEvent.upload(input, new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' }), { applyAccept: false });
    expect(await screen.findByText('logo.svg: SVG não é aceito.')).toBeInTheDocument();
    expect(calls.some((c) => c.url === '/api/chat/uploads')).toBe(false);
  });
});

describe('ConnectionsView', () => {
  it('lists who is signed in and shows the token once after connecting an agent', async () => {
    const calls = serve();
    renderView(<ConnectionsView />);
    expect(await screen.findByRole('region', { name: 'Agentes' })).toHaveTextContent('Ouvinte ligado');
    await userEvent.type(screen.getByLabelText('Buscar nome ou tipo'), 'inexistente');
    expect(screen.getByText('Nenhum agente encontrado.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Pessoas/ }));
    expect(await screen.findByRole('region', { name: 'Pessoas' })).toHaveTextContent('caique@example.com (você)');
    expect(screen.queryByRole('form', { name: 'Conectar um agente' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Conectar' }));

    const form = screen.getByRole('form', { name: 'Conectar um agente' });
    await userEvent.type(within(form).getByPlaceholderText('gerente'), 'muse');
    await userEvent.click(within(form).getByRole('button', { name: 'Criar e gerar token' }));

    const card = await screen.findByRole('region', { name: 'Token de muse' });
    expect(card).toHaveTextContent('ah_secret');
    expect(card).toHaveTextContent('claude mcp add');
    await userEvent.click(within(card).getByRole('button', { name: 'Já copiei' }));
    expect(screen.queryByText('ah_secret')).not.toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ slug: 'muse', name: 'muse', kind: 'runtime' });
  });
});

it('cria e renomeia uma conversa mantendo histórico, rascunhos e eventos por sala', async () => {
  const user = userEvent.setup();
  const room: ChatRoom = { id: 'room-test', title: 'Revisão mobile', agents: ['gerente'], createdAt: 2 };
  let current: ChatRoom | undefined;
  const create = vi.spyOn(api, 'createChatRoom').mockImplementation(async () => (current = room));
  const rename = vi.spyOn(api, 'renameChatRoom').mockImplementation(async (_id, title) => (current = { ...room, title }));
  vi.spyOn(api, 'chatRooms').mockImplementation(async () => current ? [current] : []);
  vi.spyOn(api, 'presence').mockResolvedValue(presence);
  vi.spyOn(api, 'chat').mockImplementation(async (q) => ({
    messages: q?.roomId ? [msg({ id: 10, roomId: room.id, text: 'Mensagem privada' })] : [msg({ text: 'Mensagem do geral' })],
    hasMore: false,
  }));
  renderView(<ChatView />);
  await screen.findByText('Mensagem do geral');
  await user.type(screen.getByRole('textbox', { name: 'Mensagem' }), 'Rascunho geral');
  await user.click(screen.getByRole('button', { name: 'Novo chat' }));
  let editor = screen.getByRole('dialog', { name: 'Novo chat' });
  await user.type(within(editor).getByRole('textbox', { name: 'Título da conversa' }), room.title);
  await user.click(await within(editor).findByRole('checkbox', { name: /Gerente/ }));
  await user.click(within(editor).getByRole('button', { name: 'Criar chat' }));
  await screen.findByText('Mensagem privada');
  expect(create).toHaveBeenCalledWith(room.title, ['gerente']);
  expect(screen.queryByText('Mensagem do geral')).toBeNull();
  expect(screen.getByRole('textbox', { name: 'Mensagem' })).toHaveValue('');
  FakeSocket.last!.push({ kind: 'chat', message: msg({ id: 11, text: 'Evento do geral' }) });
  FakeSocket.last!.push({ kind: 'chat', message: msg({ id: 12, roomId: room.id, text: 'Evento desta sala' }) });
  expect(screen.getByText('Evento desta sala')).toBeVisible();
  expect(screen.queryByText('Evento do geral')).toBeNull();
  await user.type(screen.getByRole('textbox', { name: 'Mensagem' }), 'Rascunho privado');
  await user.click(screen.getByRole('button', { name: 'Renomear' }));
  editor = screen.getByRole('dialog', { name: 'Renomear chat' });
  const field = within(editor).getByRole('textbox', { name: 'Título da conversa' });
  await user.clear(field);
  await user.type(field, 'Sprint');
  await user.click(within(editor).getByRole('button', { name: 'Salvar título' }));
  await screen.findByRole('heading', { name: 'Sprint' });
  expect(rename).toHaveBeenCalledWith(room.id, 'Sprint');
  expect(screen.getByText('Evento desta sala')).toBeVisible();
  expect(screen.getByRole('textbox', { name: 'Mensagem' })).toHaveValue('Rascunho privado');
  await user.click(screen.getByRole('link', { name: /Chat geral/ }));
  expect(screen.getByRole('textbox', { name: 'Mensagem' })).toHaveValue('Rascunho geral');
  await user.clear(screen.getByRole('textbox', { name: 'Mensagem' }));
});


it('publica uma enquete sem apagar o rascunho e permite votar pelo chat', async () => {
  const calls = serve([msg({ text: '**Confira** o `build`.' })]);
  const user = userEvent.setup();
  renderView(<ChatView />);
  await screen.findByText('Confira', { selector: 'strong' });
  expect(screen.getByText('build', { selector: 'code' })).toBeInTheDocument();
  const draft = screen.getByRole('textbox', { name: 'Mensagem' });
  await user.type(draft, 'Rascunho em andamento');
  await user.click(screen.getByRole('button', { name: 'Enquete' }));
  const dialog = await screen.findByRole('dialog');
  await user.type(within(dialog).getByRole('textbox', { name: 'Pergunta' }), 'Qual testar?');
  await user.type(within(dialog).getByRole('textbox', { name: 'Opção 1' }), 'Web');
  await user.type(within(dialog).getByRole('textbox', { name: 'Opção 2' }), 'App');
  await user.click(within(dialog).getByRole('button', { name: 'Publicar no chat' }));
  const card = await screen.findByRole('region', { name: 'Qual testar?' });
  expect(draft).toHaveValue('Rascunho em andamento');
  await user.click(await within(card).findByRole('radio', { name: /App/ }));
  await user.click(within(card).getByRole('button', { name: 'Votar' }));
  expect(await within(card).findByText('Voto registrado')).toBeInTheDocument();
  expect(calls).toContainEqual({ method: 'PATCH', url: '/api/chat/messages/99/card', body: { kind: 'poll', selection: [1] } });
});


it('acompanha o progresso dos agentes na lateral sem misturar o menu de presentes', async () => {
  const now = 1_700_000_000_000;
  const plan: ChatAgentPlan = {
    id: 'plano', title: 'Revisar chat', agent: { slug: 'gerente', name: 'Gerente' }, createdAt: now, updatedAt: now,
    tasks: [{ id: 'uma', title: 'Testar teclado', status: 'waiting', updatedAt: now }],
  };
  const calls = serve([], () => [plan]);
  const user = userEvent.setup();
  renderView(<ChatView />);
  const area = await screen.findByRole('region', { name: 'Planos de tarefas dos agentes' });
  await user.selectOptions(await within(area).findByRole('combobox', { name: 'Agente de Maya' }), 'gerente');
  expect(await within(area).findByText('Revisar chat')).toBeInTheDocument();
  expect(await within(area).findByText('Aguardando', { exact: true })).toBeInTheDocument();
  expect(screen.getByText('Presentes', { selector: 'summary' })).toBeInTheDocument();
  expect(screen.getByRole('complementary', { name: 'Tarefas dos agentes' })).not.toHaveTextContent('Presentes');
  const initial = calls.filter((c) => c.url.startsWith('/api/chat/plans')).length;
  FakeSocket.last!.push({ kind: 'chat-plans', roomId: 'outra-sala' });
  plan.tasks[0].status = 'done';
  FakeSocket.last!.push({ kind: 'chat-plans' });
  expect(await within(area).findByText('Concluído', { exact: true })).toBeInTheDocument();
  expect(calls.filter((c) => c.url.startsWith('/api/chat/plans'))).toHaveLength(initial + 1);
  expect(within(area).getByRole('progressbar')).toHaveAttribute('aria-valuetext', '1 de 1 concluídas');
  await user.click(screen.getByRole('button', { name: 'Tarefas' }));
  const sheet = await screen.findByRole('dialog', { name: 'Tarefas dos agentes' });
  expect(within(sheet).getByText('Testar teclado')).toBeInTheDocument();
  await user.click(within(sheet).getByRole('button', { name: 'Fechar' }));
  expect(screen.queryByRole('dialog', { name: 'Tarefas dos agentes' })).not.toBeInTheDocument();
});


it('cria uma issue a partir do chat, insere a referência sem enviar e reabre o modal pelo rascunho', async () => {
  const calls = serve();
  const user = userEvent.setup();
  renderView(<ChatView />);
  await screen.findByText(/2 presentes/);
  const input = screen.getByRole('textbox', { name: 'Mensagem' });
  await user.clear(input);
  await user.type(input, 'Vou acompanhar');
  await user.click(screen.getByRole('button', { name: 'Nova issue' }));
  const dialog = await screen.findByRole('dialog', { name: 'Nova issue' });
  await user.type(within(dialog).getByRole('textbox', { name: 'Título' }), 'Ajustar busca');
  await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Projeto' }), 'portal');
  await user.click(within(dialog).getByRole('button', { name: 'Criar issue' }));
  const detail = await screen.findByRole('dialog', { name: '#ISS-27' });
  expect(within(detail).getByRole('heading', { name: 'Ajustar busca' })).toBeInTheDocument();
  expect(calls).toContainEqual({ method: 'POST', url: '/api/chat/issues', body: {
    title: 'Ajustar busca', description: '', type: 'task', priority: 'normal', projectId: 'portal', assignee: null, dueAt: null,
  }});
  expect(calls.some((c) => c.url === '/api/chat/messages' && c.method === 'POST')).toBe(false);
  await user.click(within(detail).getByRole('button', { name: 'Fechar' }));
  expect(input).toHaveValue('Vou acompanhar #ISS-27 ');
  await user.click(screen.getByRole('button', { name: '#ISS-27' }));
  expect(await screen.findByRole('dialog', { name: '#ISS-27' })).toBeInTheDocument();
});


it('recolhe e reabre Conversas sem perder a mensagem em edição', async () => {
  serve();
  const user = userEvent.setup();
  const view = renderView(<ChatView />);
  await screen.findByText(/2 presentes/);
  let field = screen.getByRole('textbox', { name: 'Mensagem' });
  await user.clear(field);
  await user.type(field, 'Não perder');
  expect(screen.queryByText(/Enter envia/)).not.toBeInTheDocument();
  const sidebar = screen.getByRole('complementary', { name: 'Conversas' });
  const close = within(sidebar).getByRole('button', { name: 'Recolher conversas' });
  expect(close).toHaveAttribute('aria-expanded', 'true');
  await user.click(close);
  expect(screen.getByRole('button', { name: 'Mostrar conversas' })).toHaveFocus();
  expect(screen.queryByRole('navigation', { name: 'Lista de chats' })).not.toBeInTheDocument();
  expect(field).toHaveValue('Não perder');
  view.unmount();
  renderView(<ChatView />);
  field = screen.getByRole('textbox', { name: 'Mensagem' });
  expect(screen.getByRole('button', { name: 'Mostrar conversas' })).toHaveAttribute('aria-expanded', 'false');
  await user.click(screen.getByRole('button', { name: 'Mostrar conversas' }));
  expect(screen.getByRole('navigation', { name: 'Lista de chats' })).toBeInTheDocument();
  expect(within(screen.getByRole('complementary', { name: 'Conversas' })).getByRole('button', { name: 'Recolher conversas' })).toHaveFocus();
  expect(field).toHaveValue('Não perder');
});

it('abre Presentes no cabeçalho e insere @menção no rascunho sem ocupar a lateral', async () => {
  serve();
  const user = userEvent.setup();
  renderView(<ChatView />);
  await screen.findByText(/2 presentes/);
  await user.clear(screen.getByRole('textbox', { name: 'Mensagem' }));
  const summary = screen.getByText('Presentes', { selector: 'summary' });
  await user.click(summary);
  const people = await screen.findByRole('region', { name: 'Presentes nesta conversa' });
  await user.click(await within(people).findByRole('button', { name: 'Mencionar @gerente' }));
  expect(summary.closest('details')).not.toHaveAttribute('open');
  expect(screen.getByRole('textbox', { name: 'Mensagem' })).toHaveValue('@gerente ');
  expect(within(screen.getByRole('complementary', { name: 'Tarefas dos agentes' })).queryByRole('button', { name: 'Mencionar @gerente' })).not.toBeInTheDocument();
});


it('mantém formatação, cartões, anexos e gravação na mesma faixa acima da mensagem', async () => {
  serve();
  const existing = navigator;
  vi.stubGlobal('navigator', new Proxy(existing, {
    get(target, key) {
      return key === 'mediaDevices' ? { getUserMedia: vi.fn() } : Reflect.get(target, key, target);
    },
  }));
  vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
  const user = userEvent.setup();
  renderView(<ChatView />);
  const controls = screen.getByRole('group', { name: 'Ferramentas da mensagem' });
  expect(within(controls).getAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent?.trim())).toEqual([
    'Inserir negrito', 'Inserir código', 'Prévia', 'Enquete', 'Lista', 'Nova issue', 'Anexar arquivo', 'Gravar áudio',
  ]);
  const field = screen.getByRole('textbox', { name: 'Mensagem' });
  expect(controls.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(controls).queryByRole('button', { name: 'Enviar' })).not.toBeInTheDocument();
  await user.click(within(controls).getByRole('button', { name: 'Prévia' }));
  const preview = within(controls).getByRole('region', { name: 'Prévia da mensagem' });
  expect(within(controls).getByRole('button', { name: 'Gravar áudio' }).compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});


it('responde pela aba Caique, atualiza o contexto e retira o bloqueio da tarefa', async () => {
  const now = Date.now();
  const plan: ChatAgentPlan = {
    id: 'plano-bloqueado', title: 'Implementação', agent: { slug: 'gerente', name: 'Gerente' }, createdAt: now, updatedAt: now,
    tasks: [{ id: 'tarefa-27', title: 'Ajustar #ISS-27', status: 'in_progress', updatedAt: now }],
  };
  const data: ChatDecisionPanel = {
    blockers: [{ issueId: 27, title: 'Ajustar busca', agentSlug: 'gerente', pending: 1 }],
    questions: [{ id: 'q1', question: 'Qual caminho?', options: ['Continuar', 'Aguardar'], multiple: false,
      selection: null, issue: { id: 27, title: 'Ajustar busca' }, askedBy: plan.agent, createdAt: now, answeredAt: null, answerMessageId: null }],
  };
  const calls = serve([], () => [plan], data);
  const user = userEvent.setup();
  renderView(<ChatView />);
  const area = await screen.findByRole('region', { name: 'Planos de tarefas dos agentes' });
  await user.selectOptions(await within(area).findByRole('combobox', { name: 'Agente de Maya' }), 'gerente');
  expect(await within(area).findByText('Bloqueado', { exact: true })).toBeInTheDocument();
  await user.click(within(area).getByRole('tab', { name: /Caique/ }));
  await user.click(await within(area).findByRole('radio', { name: 'Continuar' }));
  await user.click(within(area).getByRole('button', { name: 'Responder' }));
  expect(await within(area).findByText('Nenhuma pergunta pendente.')).toBeInTheDocument();
  expect(await screen.findByText('Decisão registrada: Continuar')).toBeInTheDocument();
  expect(calls).toContainEqual({ method: 'POST', url: '/api/chat/decisions/q1/answer', body: { selection: [0] } });
  await user.click(within(area).getByRole('tab', { name: 'Maya' }));
  expect(await within(area).findByText('Em progresso', { exact: true })).toBeInTheDocument();
  expect(within(area).queryByText('Bloqueado', { exact: true })).not.toBeInTheDocument();
});

it('abre imagem, áudio, vídeo e arquivos no modal sem perder o rascunho', async () => {
  const attachment = (name: string, kind: NonNullable<ChatMessage['attachments']>[number]['kind'], type: string) =>
    ({ key: 'chat/00000000-0000-4000-8000-000000000001/' + name, name, kind, type, size: 80 });
  const attachments = [attachment('tela.png', 'image', 'image/png'), attachment('fala.ogg', 'audio', 'audio/ogg'),
    attachment('demo.mp4', 'video', 'video/mp4'), attachment('notas.txt', 'file', 'text/plain'),
    attachment('relatorio.pdf', 'file', 'application/octet-stream')];
  const calls = serve([msg({ authorKind: 'agent', text: 'Anexei os arquivos', attachments })]);
  const user = userEvent.setup();
  renderView(<ChatView />);
  const input = await screen.findByRole('textbox', { name: 'Mensagem' });
  await user.clear(input);
  await user.type(input, 'rascunho');
  for (const [label, file] of ['imagem', 'áudio', 'vídeo', 'arquivo', 'arquivo'].map((label, i) => [label, attachments[i]] as const)) {
    const trigger = await screen.findByRole('button', { name: 'Abrir ' + label + ' ' + file.name });
    await user.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Visualizar anexo' });
    expect(within(dialog).getByRole('link', { name: 'Baixar anexo' })).toHaveAttribute('download', file.name);
    if (file.kind === 'image') expect(within(dialog).getByRole('img', { name: file.name })).toBeVisible();
    if (file.type === 'text/plain') {
      expect(await within(dialog).findByText(/<em>Texto literal<\/em>/)).toBeVisible();
      expect(dialog.querySelector('em')).toBeNull();
    }
    if (file.name.endsWith('.pdf')) expect(within(dialog).getByText(/Não há prévia/)).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Fechar' }));
    expect(screen.queryByRole('dialog', { name: 'Visualizar anexo' })).toBeNull();
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(input).toHaveValue('rascunho');
  }
  expect(calls.some(call => call.method === 'POST')).toBe(false);
});

it.each([false, true])('salva decisões na mensagem e atualiza a aba Caique (múltipla: %s)', async (multiple) => {
  const question = { id: 'q1', question: 'Qual opção seguir?', options: ['Aprovo', 'Com ajustes'], multiple,
    selection: null, questionMessageId: 41, issue: null, askedBy: { slug: 'gerente', name: 'Gerente' },
    createdAt: Date.now(), answeredAt: null, answerMessageId: null };
  const calls = serve([
    msg({ id: 41, authorKind: 'agent', author: 'gerente', authorName: 'Gerente', text: 'Decisão: 1. Aprovo' }),
    msg({ id: 42, authorKind: 'agent', author: 'gerente', authorName: 'Gerente', text: '1. Opção sem decisão estruturada' }),
  ], undefined, { blockers: [], questions: [question] });
  const user = userEvent.setup();
  renderView(<ChatView />);
  const card = await screen.findByRole('group', { name: question.question });
  const choice = within(card).getByRole('button', { name: 'Aprovo' });
  await user.click(choice);
  if (multiple) {
    expect(calls.some(call => call.url.includes('/answer'))).toBe(false);
    await user.click(within(card).getByRole('button', { name: 'Com ajustes' }));
    await user.click(within(card).getByRole('button', { name: 'Confirmar resposta' }));
  }
  expect(await within(card).findByText('Resposta salva')).toBeInTheDocument();
  expect(choice).toHaveAttribute('aria-pressed', 'true');
  await user.click(choice);
  expect(calls.filter(call => call.url.includes('/answer'))).toEqual([
    { method: 'POST', url: '/api/chat/decisions/q1/answer', body: { selection: multiple ? [0, 1] : [0] } },
  ]);
  expect(await screen.findByText('Decisão registrada: Aprovo')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Opção sem decisão estruturada' })).not.toBeInTheDocument();
  const area = screen.getByRole('region', { name: 'Planos de tarefas dos agentes' });
  await user.click(within(area).getByRole('tab', { name: 'Caique' }));
  expect(await within(area).findByText('Nenhuma pergunta pendente.')).toBeInTheDocument();
});

it('exibe a escolha já salva e mantém as opções não escolhidas visíveis após reabrir o chat', async () => {
  const question = {
    id: 'q-anterior', question: 'Qual acesso?', options: ['Exportar CSV', 'Conta de leitura', 'Decidir depois'], multiple: false,
    selection: [1], questionMessageId: 41, issue: null, askedBy: { slug: 'gerente', name: 'Gerente' },
    createdAt: 1, answeredAt: 2, answerMessageId: 42,
  };
  const calls = serve([msg({ id: 41, authorKind: 'agent', text: 'Qual acesso?' })], undefined,
    { blockers: [], questions: [question] });
  const user = userEvent.setup();
  renderView(<ChatView />);
  const card = await screen.findByRole('group', { name: question.question });
  expect(card).toHaveAttribute('data-answered', 'true');
  for (const [i, option] of question.options.entries()) {
    const button = within(card).getByRole('button', { name: option, pressed: i === 1 });
    expect(button).toBeVisible();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button.querySelector('svg') !== null).toBe(i === 1);
    await user.click(button);
  }
  expect(calls.some(call => call.url.includes('/answer'))).toBe(false);
});

it('abre o perfil pelo avatar do agente no chat sem sair da conversa', async () => {
  const user = userEvent.setup();
  serve([msg({ authorKind: 'agent', author: 'gerente', authorName: 'Gerente', text: 'Estou no chat.' })]);
  renderView(<ChatView />);
  const avatar = await screen.findByRole('button', { name: 'Abrir perfil de Gerente' });
  expect(screen.getByText('Estou no chat.')).toBeInTheDocument();
  await user.click(avatar);
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByText('Planejamento e produto')).toBeVisible();
  await user.click(within(dialog).getByRole('button', { name: /fechar/i }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await waitFor(() => expect(avatar).toHaveFocus());
  expect(screen.getByText('Estou no chat.')).toBeInTheDocument();
});

it('remove um agente em Conexões só depois de confirmar', async () => {
  const calls = serve();
  const user = userEvent.setup();
  renderView(<ConnectionsView />);
  await user.click(await screen.findByRole('button', { name: 'Remover Gerente' }));
  const sheet = await screen.findByRole('dialog', { name: 'Remover agente' });
  expect(sheet).toHaveTextContent('O token deixa de funcionar na hora');
  expect(sheet).toHaveTextContent('O histórico continua');
  await user.click(within(sheet).getByRole('button', { name: 'Cancelar' }));
  expect(calls.some((c) => c.method === 'DELETE')).toBe(false);

  await user.click(screen.getByRole('button', { name: 'Remover Gerente' }));
  await user.click(within(await screen.findByRole('dialog', { name: 'Remover agente' })).getByRole('button', { name: 'Remover @gerente' }));
  expect(await screen.findByText('@gerente foi removido. O histórico dele continua no hub.')).toBeInTheDocument();
  expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.url)).toEqual(['/api/agents/gerente']);
});

it('abre o mesmo perfil em Conexões sem interferir na gestão do token', async () => {
  serve();
  const user = userEvent.setup();
  renderView(<ConnectionsView />);
  expect(await screen.findByRole('button', { name: 'Novo token de Gerente' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Abrir perfil de Gerente' }));
  expect(await within(await screen.findByRole('dialog')).findByText('Planejamento e produto')).toBeVisible();
});

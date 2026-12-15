import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { BoardTask, ChatMessage, FleetMessage } from '../../shared/types';
import { useChat } from '../hooks/chat';
import { FleetSocketProvider } from '../hooks/fleet-socket';
import { ToastProvider } from '../hooks/toasts';
import { api } from '../lib/api';
import { NotificationBell, NotificationProvider } from './Notifications';
import { Toaster } from './Toaster';

class Socket {
  static last: Socket;
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (e: { data: string }) => void;
  constructor() { Socket.last = this; }
  close() {}
  push(message: FleetMessage) {
    act(() => this.onmessage?.({ data: JSON.stringify(message) }));
  }
}

const me = 'me@example.com';
const message = (id: number): ChatMessage => ({
  id, authorKind: 'agent', author: 'gerente', authorName: 'Gerente', at: id, replyTo: null,
  text: 'Texto que não deve ser exibido no aviso', mentions: [], attachments: [],
});
const task = { id: 'T-042', title: 'Ajustar os avisos', project: 'agent-hub', status: 'testing' } as BoardTask;
const moved: FleetMessage = {
  kind: 'task', task, change: { action: 'moved', id: 'move-1', actor: { kind: 'agent', id: 'gerente' }, from: 'developing' },
};
const wrapper = ({ children }: { children: ReactNode }) => <FleetSocketProvider url="ws://test">{children}</FleetSocketProvider>;

function Route() {
  const location = useLocation();
  return <p>{location.pathname + location.search + location.hash}</p>;
}

function mount(path = '/segmentos') {
  render(
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider>
        <NotificationProvider>
          <NotificationBell />
          <Toaster />
          <Route />
        </NotificationProvider>
      </ToastProvider>
    </MemoryRouter>, { wrapper },
  );
  const dialog = screen.getByRole('dialog', { hidden: true }) as HTMLDialogElement;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  return Socket.last;
}

beforeEach(() => {
  vi.stubGlobal('WebSocket', Socket);
  vi.spyOn(api, 'presence').mockResolvedValue({ me, agents: [], members: [] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('notification layer', () => {
  it('links to a specific message from another route, ignores echoes, duplicates and ordinary patches', async () => {
    const socket = mount();
    socket.push({ kind: 'chat', message: { ...message(1), authorKind: 'human', author: me } });
    socket.push({ ...moved, change: { ...moved.change!, id: 'mine', actor: { kind: 'human', id: me } } });
    socket.push({ kind: 'task', task });
    await act(async () => {});
    expect(screen.queryByRole('status')).toBeNull();
    socket.push({ kind: 'chat', message: message(2) });
    socket.push({ kind: 'chat', message: message(2) });
    expect(screen.getByRole('status')).toHaveTextContent('Nova mensagem de Gerente');
    expect(screen.getByRole('status')).not.toHaveTextContent(message(2).text);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir chat' }));
    expect(screen.getByText('/chat#m-2')).toBeVisible();
    socket.push({ kind: 'chat', message: message(3) });
    expect(screen.queryByRole('status')).toBeNull();
    socket.push(moved);
    socket.push(moved);
    expect(screen.getByRole('status')).toHaveTextContent('Em desenvolvimento → Em testes');
    fireEvent.click(screen.getByRole('button', { name: /Notificações: 1/ }));
    const tray = screen.getByRole('dialog');
    expect(within(tray).getAllByRole('link')).toHaveLength(2);
    fireEvent.click(within(tray).getByRole('link', { name: /T-042/ }));
    expect(screen.getByText('/board#T-042')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Notificações' })).toBeVisible();
  });

  it('allows keyboard focus to pause the countdown, then resumes with time left', () => {
    vi.useFakeTimers();
    const socket = mount();
    socket.push(moved);
    const action = screen.getByRole('button', { name: 'Abrir tarefa' });
    act(() => vi.advanceTimersByTime(6000));
    fireEvent.focus(action);
    act(() => vi.advanceTimersByTime(7000));
    expect(action).toBeVisible();
    fireEvent.blur(action);
    act(() => vi.advanceTimersByTime(1050));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('requires opt-in, previews, throttles bursts and stays quiet in an unfocused tab', async () => {
    const played = vi.fn();
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    vi.stubGlobal('AudioContext', class {
      state = 'running';
      currentTime = 0;
      createOscillator() { return { frequency: { setValueAtTime() {} }, start: played, connect() {}, stop() {} }; }
      createGain() { return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
      async close() {}
    });
    const socket = mount();
    socket.push(moved);
    expect(played).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Notificações/ }));
    const switcher = screen.getByRole('checkbox', { name: 'Som de alertas' });
    expect(switcher).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Ouvir prévia' }));
    await waitFor(() => expect(played).toHaveBeenCalledOnce());
    expect(switcher).not.toBeChecked();
    fireEvent.click(switcher);
    focused.mockReturnValue(false);
    socket.push({ kind: 'chat', message: message(1) });
    expect(played).toHaveBeenCalledOnce();
    focused.mockReturnValue(true);
    socket.push({ kind: 'chat', message: message(2) });
    socket.push({ kind: 'chat', message: message(3) });
    expect(played).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem('ah-notification-sound-v1')).toBe('1');
  });
});

describe('chat recovery', () => {
  it('fills a 125-message gap after reconnect while a later message arrives on the socket', async () => {
    const chat = vi.spyOn(api, 'chat').mockImplementation(async (query) => {
      if (query?.after === undefined) return { messages: [message(20)], hasMore: true };
      const start = query.after;
      const count = Math.min(50, 145 - start);
      if (start === 20) Socket.last.push({ kind: 'chat', message: message(146) });
      return { messages: Array.from({ length: count }, (_, i) => message(start + i + 1)), hasMore: start + count < 145 };
    });
    const { result } = renderHook(useChat, { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    vi.useFakeTimers();
    act(() => {
      Socket.last.onopen?.();
      Socket.last.onclose?.();
      result.current.append(message(140)); // HTTP send succeeds while offline.
    });
    await act(async () => {
      vi.advanceTimersByTime(550);
      Socket.last.onopen?.();
    });
    expect(chat.mock.calls.map(([q]) => q?.after)).toEqual([undefined, 20, 70, 120]);
    expect(result.current.messages.map((m) => m.id)).toEqual(Array.from({ length: 127 }, (_, i) => i + 20));
    expect(result.current.hasMore).toBe(true);
  });

  it('keeps older pagination when a push beats the first page, then opens an older deep link', async () => {
    const chat = vi.spyOn(api, 'chat').mockResolvedValueOnce({ messages: [message(10)], hasMore: true })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ messages: [message(9)], hasMore: true })
      .mockResolvedValueOnce({ messages: [message(8)], hasMore: false });
    const { result } = renderHook(useChat, { wrapper });
    Socket.last.push({ kind: 'chat', message: message(11) });
    await waitFor(() => expect(result.current.hasMore).toBe(true));
    await act(async () => { expect(await result.current.loadThrough(8)).toBe(false); });
    expect(result.current.olderError).toBe('offline');
    await act(async () => { expect(await result.current.loadThrough(8)).toBe(true); });
    expect(result.current.olderError).toBeNull();
    expect(result.current.messages.map((m) => m.id)).toEqual([8, 9, 10, 11]);
    expect(chat.mock.calls.map(([q]) => q?.before)).toEqual([undefined, 10, 10, 9]);
  });
});

it('abre a conversa correta ao receber mensagem em outro chat', () => {
  const socket = mount('/chat?roomId=outro');
  socket.push({ kind: 'chat', message: { ...message(30), roomId: 'um' } });
  expect(screen.getByRole('status')).toHaveTextContent('Nova mensagem de Gerente');
  fireEvent.click(screen.getByRole('button', { name: 'Abrir chat' }));
  expect(screen.getByText('/chat?roomId=um#m-30')).toBeVisible();
  socket.push({ kind: 'chat', message: { ...message(31), roomId: 'um' } });
  expect(screen.queryByRole('status')).toBeNull();
});

import { Hash, LockKeyhole, MessageSquare, PanelLeftClose, PanelLeftOpen, Plus } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import type { ChatRoom } from '../../shared/types';
import { usePresence } from '../hooks/chat';
import { useFleetSignal } from '../hooks/fleet-socket';
import { api } from '../lib/api';
import { chatLink } from '../lib/chat';
import { Sheet } from './WorkspaceParts';

type Editor = 'new' | ChatRoom;
const ROOM_INDEX_PREF = 'agent-hub.chat.conversations-collapsed';

function RoomEditor({ mode, onClose, onSaved }: { mode: Editor; onClose(): void; onSaved(room: ChatRoom): void }) {
  const { data, loading, error: rosterError, reload } = usePresence();
  const [title, setTitle] = useState(mode === 'new' ? '' : mode.title);
  const [selected, setSelected] = useState<string[]>([]);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const creating = mode === 'new';
  async function save(e: FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    if (!title.trim() || title.trim().length > 80) return setProblem('Informe um título de até 80 caracteres.');
    if (creating && !selected.length) return setProblem('Selecione pelo menos um agente.');
    inFlight.current = true;
    setBusy(true);
    setProblem('');
    try {
      onSaved(creating ? await api.createChatRoom(title.trim(), selected) : await api.renameChatRoom(mode.id, title.trim()));
    } catch (err) {
      setProblem((err as Error).message);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return <Sheet title={creating ? 'Novo chat' : 'Renomear chat'} onClose={onClose} locked={busy}>
    <form onSubmit={save} className="nw-room-form">
      <label className="nw-room-title-field">Título da conversa
        <input className="nw-room-title" autoFocus required maxLength={80} value={title} disabled={busy}
          onChange={(e) => setTitle(e.target.value)} placeholder="Ex.: Revisão da interface" />
      </label>
      {creating && <fieldset className="nw-room-agents" disabled={busy}>
        <legend>Agentes na conversa</legend>
        {loading && <p role="status">Carregando agentes…</p>}
        {rosterError && <p role="alert">{rosterError} <button type="button" className="nw-link" onClick={reload}>Tentar de novo</button></p>}
        {!loading && !rosterError && !data?.agents.length && <p className="nw-note">Nenhum agente conectado ao Hub ainda.</p>}
        {data?.agents.map((a) => <label key={a.slug} className="nw-room-agent">
          <input type="checkbox" checked={selected.includes(a.slug)} disabled={selected.length >= 25 && !selected.includes(a.slug)}
            onChange={(e) => { const checked = e.target.checked; setSelected((v) => checked ? [...v, a.slug] : v.filter((id) => id !== a.slug)); }} />
          <span>{a.name} <small className="nw-note">@{a.slug}</small></span>
        </label>)}
      </fieldset>}
      {problem && <p role="alert" className="text-err">{problem}</p>}
      <div className="nw-chat-actions">
        <button type="button" className="nw-control" onClick={onClose} disabled={busy}>Cancelar</button>
        <button className="nw-control nw-primary" disabled={busy}>{busy ? 'Salvando…' : creating ? 'Criar chat' : 'Salvar título'}</button>
      </div>
    </form>
  </Sheet>;
}

export function ChatRooms({ children }: {
  children(room: ChatRoom | undefined, toolbar: ReactNode, rename: () => void): ReactNode;
}) {
  const [rooms, setRooms] = useState<ChatRoom[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [mobileList, setMobileList] = useState(false);
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(ROOM_INDEX_PREF) === '1'; } catch { return false; }
  });
  const sidebarId = useId();
  const closeSidebarButton = useRef<HTMLButtonElement>(null);
  const openSidebarButton = useRef<HTMLButtonElement>(null);
  const restoreToggleFocus = useRef(false);
  useEffect(() => {
    try { localStorage.setItem(ROOM_INDEX_PREF, collapsed ? '1' : '0'); } catch { /* storage can be disabled */ }
    if (restoreToggleFocus.current) {
      restoreToggleFocus.current = false;
      (collapsed ? openSidebarButton : closeSidebarButton).current?.focus();
    }
  }, [collapsed]);
  const toggleSidebar = () => {
    restoreToggleFocus.current = true;
    setCollapsed((value) => !value);
  };
  const [editor, setEditor] = useState<Editor | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const request = useRef(0);
  const workspace = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const navigate = useNavigate();
  const { search } = useLocation();
  const id = new URLSearchParams(search).get('roomId');
  const room = rooms.find((r) => r.id === id);

  const reload = useCallback(async () => {
    const ticket = ++request.current;
    try {
      const list = await api.chatRooms();
      if (ticket !== request.current) return;
      setRooms(list);
      setReady(true);
      setError('');
    } catch (err) {
      if (ticket === request.current) setError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    void reload();
    const focus = () => void reload();
    window.addEventListener('focus', focus);
    return () => { request.current++; window.removeEventListener('focus', focus); };
  }, [reload]);
  useFleetSignal((signal) => {
    if (signal.kind === 'resync') void reload();
  });

  function focusChat() {
    requestAnimationFrame(() => workspace.current?.querySelector<HTMLElement>('[data-chat-title]')?.focus());
  }
  function begin(mode: Editor) {
    trigger.current = mobileList
      ? workspace.current?.querySelector<HTMLElement>('.nw-conversations-trigger') ?? null
      : document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setMobileList(false);
    setEditor(mode);
  }
  function close() {
    setEditor(null);
    requestAnimationFrame(() => trigger.current?.focus());
  }
  function saved(changed: ChatRoom) {
    ++request.current;
    setRooms((l) => editor === 'new' ? [changed, ...l] : l.map((r) => r.id === changed.id ? changed : r));
    const creating = editor === 'new';
    setReady(true);
    setError('');
    setEditor(null);
    setAnnouncement(creating ? 'Chat criado.' : 'Título atualizado.');
    if (creating) {
      void navigate(chatLink(changed.id));
      focusChat();
    } else requestAnimationFrame(() => trigger.current?.focus());
    void reload();
  }

  const list = <div className="nw-room-links">
    <button type="button" className="nw-control nw-room-create" onClick={() => begin('new')}>
      <Plus className="size-4" aria-hidden /> Novo chat
    </button>
    <nav aria-label="Lista de chats">
      <Link className="nw-room-option" aria-current={id === null ? 'page' : undefined} to="/chat"
        onClick={() => { setMobileList(false); focusChat(); }}>
        <Hash className="size-4" aria-hidden /><span><b>Chat geral</b><small>Todos os agentes</small></span>
      </Link>
      {rooms.map((r) => <Link key={r.id} className="nw-room-option" aria-current={r.id === id ? 'page' : undefined}
        to={chatLink(r.id)} onClick={() => { setMobileList(false); focusChat(); }}>
        <LockKeyhole className="size-4" aria-hidden /><span><b>{r.title}</b><small>{r.agents.map((a) => '@' + a).join(' · ')}</small></span>
      </Link>)}
    </nav>
    {!ready && !error && <p className="nw-note" role="status">Carregando conversas…</p>}
    {error && <p className="nw-note" role="alert">Não foi possível carregar os chats. <button type="button" className="nw-link" onClick={() => void reload()}>Tentar novamente</button></p>}
  </div>;
  const toolbar = <>
    {collapsed && <button ref={openSidebarButton} type="button" className="nw-control nw-conversations-toggle"
      aria-expanded={false} aria-controls={sidebarId} aria-label="Mostrar conversas" title="Mostrar conversas" onClick={toggleSidebar}>
      <PanelLeftOpen className="size-4" aria-hidden />
    </button>}
    <button type="button" className="nw-control nw-conversations-trigger" aria-haspopup="dialog"
      onClick={() => setMobileList(true)}><MessageSquare className="size-4" aria-hidden /> Conversas</button>
  </>;

  return <div className="nw-page nw-chat-container"><div className={`nw-chat-workspace${collapsed ? ' is-conversations-collapsed' : ''}`} ref={workspace}>
    <aside id={sidebarId} className="nw-room-index" aria-label="Conversas" hidden={collapsed}>
      {!collapsed && <>
        <div className="nw-room-index-heading">
          <h2>Conversas</h2>
          <button ref={closeSidebarButton} type="button" className="nw-control nw-room-index-toggle"
            aria-expanded={true} aria-controls={sidebarId} aria-label="Recolher conversas" title="Recolher conversas" onClick={toggleSidebar}>
            <PanelLeftClose className="size-4" aria-hidden />
          </button>
        </div>
        {!mobileList && list}
      </>}
    </aside>
    {id !== null && !room
      ? <section className="nw-room-unavailable">{toolbar}
          <p role={ready || error ? 'alert' : 'status'}>{ready || error ? 'Chat indisponível.' : 'Carregando conversa…'}</p>
          <Link to="/chat" className="nw-link">Voltar para o Chat geral</Link>
        </section>
      : children(room, toolbar, () => { if (room) begin(room); })}
    <p role="status" className="sr-only">{announcement}</p>
    {mobileList && <Sheet title="Conversas" onClose={() => {
      setMobileList(false);
      requestAnimationFrame(() => workspace.current?.querySelector<HTMLElement>('.nw-conversations-trigger')?.focus());
    }}>{list}</Sheet>}
    {editor && <RoomEditor mode={editor} onClose={close} onSaved={saved} />}
  </div></div>;
}

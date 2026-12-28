import { Bell, MessageSquare, Play, SquareKanban, X } from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import type { FleetMessage, TaskStatus } from '../../shared/types';
import { readPresence } from '../hooks/chat';
import { useFleetSignal } from '../hooks/fleet-socket';
import { useNoticeSound } from '../hooks/notice-sound';
import { chatLink } from '../lib/chat';
import { useToast } from '../hooks/toasts';

const stage: Record<TaskStatus, string> = {
  backlog: 'Backlog', todo: 'A fazer', developing: 'Em desenvolvimento', testing: 'Em testes',
  deploy: 'Deploy', done: 'Finalizados', blocked: 'Bloqueada', split: 'Dividida',
};

interface Notice {
  id: string;
  kind: 'chat' | 'task';
  subject: string;
  title: string;
  href: string;
  read: boolean;
}

type Incoming = Extract<FleetMessage, { kind: 'chat' | 'task' }>;
function noticeFor(signal: Incoming, me: string | null): Notice | null {
  if (signal.kind === 'chat') {
    const message = signal.message;
    if (message.authorKind === 'human' && (!me || message.author === me)) return null;
    return {
      id: 'chat:' + message.id, kind: 'chat', subject: 'Chat', read: false,
      title: 'Nova mensagem de ' + message.authorName, href: chatLink(message.roomId, message.id),
    };
  }
  const { task, change } = signal;
  if (!change || (change.actor.kind === 'human' && (!me || change.actor.id === me))) return null;
  return {
    id: 'task:' + change.id, kind: 'task', subject: task.id + ' · ' + task.project, read: false,
    title: change.action === 'created' ? 'Nova tarefa: ' + task.title
      : (change.from ? stage[change.from] + ' → ' : '') + stage[task.status],
    href: '/board#' + task.id,
  };
}

interface Activity {
  notices: Notice[];
  markRead(id?: string): void;
  sound: ReturnType<typeof useNoticeSound>;
}
const Context = createContext<Activity | null>(null);
export function useActivity() { return useContext(Context); }

export function NotificationProvider({ children }: { children: ReactNode }) {
  const [notices, setNotices] = useState<Notice[]>([]);
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const sound = useNoticeSound();
  const toast = useToast();
  const seen = useRef(new Set<string>());
  const identity = useRef<Promise<string | null> | null>(null);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  function markRead(id?: string) {
    setNotices((list) => list.map((n) => !id || n.id === id ? { ...n, read: true } : n));
  }

  async function receive(signal: Incoming) {
    const human = signal.kind === 'chat' ? signal.message.authorKind === 'human' : signal.change?.actor.kind === 'human';
    // Do not fetch a full roster on every page. A failed lookup must never echo the owner's action.
    let me: string | null = null;
    if (human) {
      identity.current ??= readPresence().then((presence) => presence.me).catch(() => null);
      me = await identity.current;
      if (!me) identity.current = null;
    }
    if (!alive.current) return;
    const notice = noticeFor(signal, me);
    if (!notice || seen.current.has(notice.id)) return;
    seen.current.add(notice.id);
    if (seen.current.size > 512) seen.current.delete(seen.current.values().next().value!);
    if (signal.kind === 'chat' && pathname === '/chat' && !document.hidden &&
        new URLSearchParams(search).get('roomId') === (signal.message.roomId ?? null)) return;
    // This tray intentionally keeps only this tab's recent activity, never message bodies on disk.
    setNotices((list) => [notice, ...list].slice(0, 40));
    if (document.hidden) return;
    toast({
      tone: 'info', title: notice.title, subject: notice.subject, duration: 7000,
      action: {
        label: notice.kind === 'chat' ? 'Abrir chat' : 'Abrir tarefa',
        run: () => { markRead(notice.id); void navigate(notice.href); },
      },
    });
    sound.notify();
  }

  useFleetSignal((signal) => {
    if (signal.kind === 'resync') identity.current = null;
    if (signal.kind === 'chat' || (signal.kind === 'task' && signal.change)) void receive(signal);
  });

  return <Context.Provider value={{ notices, markRead, sound }}>{children}</Context.Provider>;
}

export function NotificationBell() {
  const activity = useContext(Context);
  const panel = useRef<HTMLDialogElement>(null);
  if (!activity) return null;
  const { notices, markRead, sound } = activity;
  const unread = notices.filter((notice) => !notice.read).length;
  const label = unread ? 'Notificações: ' + unread + ' não lidas' : 'Notificações';
  return (
    <>
      <button type="button" className="ah-shell-icon relative" aria-label={label} title="Notificações" aria-haspopup="dialog"
        onClick={() => panel.current?.showModal()}>
        <Bell size={18} aria-hidden />
        {unread > 0 && (
          <span aria-hidden className="absolute top-0 right-0 min-w-4 rounded-full bg-acc-strong px-1 text-center text-[11px] leading-4 font-bold text-bg">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>
      <dialog ref={panel} aria-labelledby="activity-title" onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}
        className="fixed inset-auto top-[max(0.75rem,env(safe-area-inset-top))] right-3 m-0 max-h-[calc(100dvh-2rem)] w-[min(23rem,calc(100vw-1.5rem))] overflow-y-auto rounded-2xl border border-white/15 bg-bg p-0 text-white shadow-2xl backdrop:bg-black/40">
        <div>
          <div className="flex flex-wrap items-center gap-x-2 border-b border-white/10 py-2 pr-2 pl-4">
            <h2 id="activity-title" className="mr-auto text-base font-bold">Notificações</h2>
            <button type="button" aria-label="Fechar notificações" onClick={() => panel.current?.close()} className="ah-shell-icon">
              <X size={18} aria-hidden />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 border-b border-white/10 px-4 py-2 text-sm">
            <label className="mr-auto flex min-h-11 items-center gap-2">
              <input type="checkbox" className="size-4 accent-acc-strong" checked={sound.enabled} onChange={sound.toggle} />
              Som de alertas
            </label>
            <button type="button" onClick={() => void sound.preview()} className="flex min-h-11 items-center gap-1 font-semibold text-acc-strong hover:underline">
              <Play size={14} aria-hidden /> Ouvir prévia
            </button>
            {sound.unavailable && <p role="status" className="w-full text-xs text-white/80">Áudio indisponível neste navegador. Os avisos visuais continuam ativos.</p>}
          </div>
          {notices.length === 0 ? (
            <p className="px-4 py-6 text-sm text-white/75">Novas mensagens e mudanças no quadro aparecerão aqui.</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-x-2 px-4 text-xs">
                <span className="text-white/75">Nesta sessão</span>
                <button type="button" className="min-h-11 font-bold text-acc-strong disabled:opacity-60" disabled={!unread} onClick={() => markRead()}>
                  Marcar todas como lidas
                </button>
              </div>
              <ul className="divide-y divide-white/10">
                {notices.map((n) => {
                  const Icon = n.kind === 'chat' ? MessageSquare : SquareKanban;
                  return (
                    <li key={n.id}>
                      <Link to={n.href} className="flex items-start gap-3 px-4 py-3 hover:bg-glass" onClick={() => { markRead(n.id); panel.current?.close(); }}>
                        <Icon size={17} className="mt-1 shrink-0 text-acc-strong" aria-hidden />
                        <span className="min-w-0 grow wrap-anywhere">
                          <span className="block text-xs text-white/75">{n.subject}</span>
                          <span className="text-sm">{n.title}</span>
                        </span>
                        {!n.read && <span className="mt-2 size-2 shrink-0 rounded-full bg-acc-strong"><span className="sr-only">Não lida</span></span>}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      </dialog>
    </>
  );
}

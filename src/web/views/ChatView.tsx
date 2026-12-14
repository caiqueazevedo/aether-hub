import { Bot, CornerDownRight, Send, User, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { ChatMessage } from '../../shared/types';
import { useChat, usePresence } from '../hooks/chat';
import { api } from '../lib/api';
import { splitMentions } from '../lib/chat';
import { formatAgo, formatShortTime } from '../lib/format';

const field =
  'rounded-[9px] border border-white/10 bg-black/40 px-3 py-2 text-white outline-none placeholder:text-white/30 focus:border-acc-40';

function MessageText({ message }: { message: ChatMessage }) {
  return (
    <p className="whitespace-pre-wrap break-words text-sm text-white/90">
      {splitMentions(message.text, message.mentions).map((part, i) =>
        part.kind === 'mention' ? (
          <span key={i} className="rounded-[5px] bg-acc-faint px-1 text-acc-strong">
            @{part.slug}
          </span>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </p>
  );
}

function MessageRow({ message, replied, me, onReply }: { message: ChatMessage; replied?: ChatMessage; me: string | null; onReply(m: ChatMessage): void }) {
  const mine = message.authorKind === 'human' && message.author === me;
  const Icon = message.authorKind === 'agent' ? Bot : User;
  return (
    <li id={`m-${message.id}`} className="group flex gap-3 rounded-[9px] px-2 py-2 hover:bg-white/[0.03]">
      <span className={`mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-full border ${message.authorKind === 'agent' ? 'border-acc-40 text-acc-strong' : 'border-white/15 text-white/70'}`}>
        <Icon className="size-4" strokeWidth={2} aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-sm font-semibold text-white">{mine ? 'Você' : message.authorName}</span>
          {message.authorKind === 'agent' && <span className="meta text-[11px]">@{message.author}</span>}
          <time className="meta text-[11px]" dateTime={new Date(message.at).toISOString()} title={new Date(message.at).toLocaleString('pt-BR')}>
            {formatShortTime(message.at)}
          </time>
        </p>
        {replied && (
          <a href={`#m-${replied.id}`} className="meta mt-0.5 flex items-center gap-1 truncate text-[11px] hover:text-white/70">
            <CornerDownRight className="size-3 shrink-0" aria-hidden />
            <span className="truncate">
              {replied.authorName}: {replied.text}
            </span>
          </a>
        )}
        <MessageText message={message} />
      </div>
      <button
        type="button"
        onClick={() => onReply(message)}
        className="self-start rounded-[7px] px-2 py-1 text-xs text-white/40 opacity-0 hover:bg-white/5 hover:text-white focus-visible:opacity-100 group-hover:opacity-100"
      >
        Responder
      </button>
    </li>
  );
}

export function ChatView() {
  const chat = useChat();
  const presence = usePresence();
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const byId = new Map(chat.messages.map((m) => [m.id, m]));
  const me = presence.data?.me ?? null;
  const agents = presence.data?.agents ?? [];
  const onlineAgents = agents.filter((a) => a.online);
  const onlineMembers = (presence.data?.members ?? []).filter((m) => m.online);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [chat.messages.length]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const onScroll = () => {
      stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    };
    el.addEventListener('scroll', onScroll);
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setError(null);
    try {
      const sent = await api.sendChat(body, replyTo?.id);
      stickToBottom.current = true;
      chat.append(sent);
      setText('');
      setReplyTo(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  }

  function mention(slug: string) {
    setText((t) => `${t}${t && !t.endsWith(' ') ? ' ' : ''}@${slug} `);
    inputRef.current?.focus();
  }

  return (
    <div className="flex flex-col gap-4">
      <header>
        <p className="eyebrow">Chat</p>
        <h1 className="mt-1 text-2xl font-light tracking-[-0.03em] text-white">Conversa de todo mundo</h1>
        <p className="mt-1 text-sm text-white/60">Pessoas e agentes no mesmo canal. Chame um agente com @slug para ele responder.</p>
      </header>

      <div className="grid gap-4 lg:grid-cols-[1fr_260px]">
        <section className="glass flex h-[calc(100vh-220px)] min-h-[420px] flex-col" aria-label="Mensagens">
          <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto p-3" aria-live="polite">
            {chat.hasMore && (
              <div className="mb-2 flex justify-center">
                <button type="button" onClick={() => void chat.loadOlder()} className="rounded-[9px] border border-white/15 px-3 py-1 text-xs text-white/70 hover:text-white">
                  Carregar anteriores
                </button>
              </div>
            )}
            {chat.loading && <p className="meta p-2">Carregando…</p>}
            {chat.error && <p className="p-2 text-sm text-err">{chat.error}</p>}
            {!chat.loading && !chat.messages.length && !chat.error && (
              <p className="p-6 text-center text-sm text-white/50">Ninguém falou nada ainda. Mande a primeira mensagem.</p>
            )}
            <ol className="flex flex-col">
              {chat.messages.map((m) => (
                <MessageRow key={m.id} message={m} replied={m.replyTo ? byId.get(m.replyTo) : undefined} me={me} onReply={setReplyTo} />
              ))}
            </ol>
          </div>

          <form onSubmit={submit} className="flex flex-col gap-2 border-t border-white/10 p-3" aria-label="Nova mensagem">
            {replyTo && (
              <p className="meta flex items-center gap-2 text-[11px]">
                <CornerDownRight className="size-3" aria-hidden />
                <span className="min-w-0 flex-1 truncate">
                  Respondendo {replyTo.authorName}: {replyTo.text}
                </span>
                <button type="button" onClick={() => setReplyTo(null)} aria-label="Cancelar resposta" className="rounded p-0.5 hover:bg-white/10">
                  <X className="size-3" aria-hidden />
                </button>
              </p>
            )}
            <div className="flex items-end gap-2">
              <textarea
                ref={inputRef}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={onKeyDown}
                rows={2}
                maxLength={8000}
                aria-label="Mensagem"
                placeholder="Escreva para todos… Enter envia, Shift+Enter quebra a linha"
                className={`${field} min-w-0 flex-1 resize-none`}
              />
              <button
                type="submit"
                disabled={busy || !text.trim()}
                className="inline-flex items-center gap-2 rounded-[9px] bg-acc px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
              >
                <Send className="size-4" aria-hidden />
                Enviar
              </button>
            </div>
            {error && <p className="text-sm text-err">{error}</p>}
          </form>
        </section>

        <aside className="glass flex flex-col gap-4 p-4" aria-label="Online agora">
          <div>
            <p className="eyebrow">Online agora</p>
            <ul className="mt-2 flex flex-col gap-1.5">
              {onlineMembers.map((m) => (
                <li key={m.email} className="flex items-center gap-2 text-sm text-white/80">
                  <span aria-hidden className="size-2 rounded-full bg-ok" />
                  <span className="truncate">{m.email === me ? `${m.email} (você)` : m.email}</span>
                </li>
              ))}
              {onlineAgents.map((a) => (
                <li key={a.slug}>
                  <button type="button" onClick={() => mention(a.slug)} className="flex w-full items-center gap-2 rounded-[7px] text-left text-sm text-white/80 hover:text-white" title={`Chamar @${a.slug}`}>
                    <span aria-hidden className="size-2 rounded-full bg-ok" />
                    <span className="truncate">{a.name}</span>
                    <span className="meta ml-auto text-[11px]">@{a.slug}</span>
                  </button>
                </li>
              ))}
              {!onlineMembers.length && !onlineAgents.length && <li className="meta">Ninguém conectado.</li>}
            </ul>
          </div>
          {agents.some((a) => !a.online) && (
            <div>
              <p className="eyebrow">Sem ouvinte</p>
              <ul className="mt-2 flex flex-col gap-1.5">
                {agents
                  .filter((a) => !a.online)
                  .slice(0, 12)
                  .map((a) => (
                    <li key={a.slug}>
                      <button type="button" onClick={() => mention(a.slug)} className="flex w-full items-center gap-2 text-left text-sm text-white/50 hover:text-white/80" title={`Chamar @${a.slug}`}>
                        <span aria-hidden className="size-2 rounded-full border border-white/30" />
                        <span className="truncate">{a.name}</span>
                        <span className="meta ml-auto text-[11px]">{a.lastSeenAt ? formatAgo(a.lastSeenAt) : 'nunca'}</span>
                      </button>
                    </li>
                  ))}
              </ul>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

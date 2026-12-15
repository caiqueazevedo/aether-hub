import { ArrowDown, CornerDownRight, Reply, Send, Users, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router';
import type { AgentPresence, ChatMessage, Presence } from '../../shared/types';
import { useChat, usePresence } from '../hooks/chat';
import { api } from '../lib/api';
import { splitMentions } from '../lib/chat';
import { formatAgo, formatLongDate, formatShortTime, localDate } from '../lib/format';
import { Avatar, LoadingRows, Sheet } from './WorkspaceParts';

function MessageRow({ message, replied, me, agent, onReply, day }: {
  message: ChatMessage; replied?: ChatMessage; me?: string; agent?: AgentPresence; onReply(): void; day?: string;
}) {
  const mine = message.authorKind === 'human' && message.author === me;
  return (
    <li id={`m-${message.id}`} tabIndex={-1} className="nw-message">
      {day && <p className="nw-day">{day === localDate(Date.now()) ? 'Hoje' : formatLongDate(day)}</p>}
      <div className="flex items-start gap-2.5">
        <Avatar name={message.author} kind={message.authorKind} agent={agent} />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <strong>{mine ? 'Você' : message.authorName}</strong>
            {message.authorKind === 'agent' && <span className="nw-note">@{message.author}</span>}
            <time className="nw-note font-mono" dateTime={new Date(message.at).toISOString()} title={new Date(message.at).toLocaleString('pt-BR')}>
              {formatShortTime(message.at)}
            </time>
          </p>
          {message.replyTo != null && (
            <Link to={`#m-${message.replyTo}`} className="nw-note my-1 flex items-center gap-1 hover:underline">
              <CornerDownRight className="size-3 shrink-0" aria-hidden />
              <span className="truncate">{replied ? `${replied.authorName}: ${replied.text}` : 'Ver mensagem anterior'}</span>
            </Link>
          )}
          <p className="mt-0.5 whitespace-pre-wrap">
            {splitMentions(message.text, message.mentions).map((part, i) =>
              part.kind === 'mention' ? <span key={i} className="rounded bg-acc-faint px-1 font-semibold text-acc-strong">@{part.slug}</span> : part.text,
            )}
          </p>
          <button type="button" onClick={onReply} className="nw-link nw-reply" aria-label={`Responder a ${message.authorName}`}>
            <Reply aria-hidden className="size-3.5" /> Responder
          </button>
        </div>
      </div>
    </li>
  );
}

function People({ data, onMention }: { data?: Presence | null; onMention(slug: string): void }) {
  const members = data?.members.filter((m) => m.online) ?? [];
  const agents = data?.agents ?? [];
  const online = agents.filter((a) => a.online);
  const offline = agents.filter((a) => !a.online);
  function agentRow(a: AgentPresence) {
    return (
      <li key={a.slug}>
        <button type="button" className="nw-member" onClick={() => onMention(a.slug)} aria-label={`Mencionar @${a.slug}`}>
          <Avatar agent={a} name={a.slug} />
          <span className="min-w-0">
            <span className="block font-semibold">{a.name}</span>
            <span className="nw-note">@{a.slug} · {a.online ? 'agente' : a.lastSeenAt ? formatAgo(a.lastSeenAt) : 'nunca conectado'}</span>
          </span>
        </button>
      </li>
    );
  }
  return (
    <>
      {!data ? <p className="nw-note">Presença indisponível.</p> : (
        <ul>
          {members.map((m) => (
            <li className="nw-member" key={m.email}>
              <Avatar name={m.email} kind="human" />
              <span><strong className="block">{m.email}</strong><span className="nw-note">{m.email === data.me ? 'Você' : 'Pessoa'}</span></span>
            </li>
          ))}
          {online.map(agentRow)}
          {!members.length && !online.length && <li className="nw-note">Ninguém conectado.</li>}
        </ul>
      )}
      {offline.length > 0 && (
        <details className="mt-3">
          <summary className="nw-note cursor-pointer py-2">Sem ouvinte ({offline.length})</summary>
          <ul>{offline.map(agentRow)}</ul>
        </details>
      )}
    </>
  );
}

type Draft = { text: string; replyTo: ChatMessage | null };
const emptyDraft: Draft = { text: '', replyTo: null };
// Only in this tab's memory. Never persist message content to local storage.
const drafts = new Map<string, Draft>();

export function ChatView() {
  const chat = useChat();
  const presence = usePresence();
  const me = presence.data?.me;
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [failed, setFailed] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [peopleOpen, setPeopleOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [missing, setMissing] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const bottom = useRef(true);
  const previousLast = useRef<number | undefined>(undefined);
  const anchor = useRef<{ id: number; top: number } | null>(null);
  const { hash, key } = useLocation();
  const target = /^#m-\d+$/.test(hash) ? Number(hash.slice(3)) : 0;
  const byId = new Map(chat.messages.map((m) => [m.id, m]));
  const agents = new Map(presence.data?.agents.map((a) => [a.slug, a]));
  const count = (presence.data?.members.filter((m) => m.online).length ?? 0) +
    (presence.data?.agents.filter((a) => a.online).length ?? 0);
  const last = chat.messages.at(-1)?.id;
  const first = chat.messages[0]?.id;
  const [jump, setJump] = useState(0);

  useLayoutEffect(() => {
    if (me) setDraft(drafts.get(me) ?? emptyDraft);
  }, [me]);

  function update(next: Draft) {
    setDraft(next);
    if (me) {
      if (next.text || next.replyTo) drafts.set(me, next);
      else drafts.delete(me);
    }
  }

  function goToEnd() {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
    bottom.current = true;
    setUnread(0);
  }

  // Preserve an actual message's position when prepending a page. New messages
  // arriving simultaneously must not move the reader by the added tail height.
  useLayoutEffect(() => {
    const pending = anchor.current;
    if (!pending || !list.current || pending.id === first) return;
    const item = document.getElementById(`m-${pending.id}`);
    if (item) list.current.scrollTop += item.getBoundingClientRect().top - pending.top;
    anchor.current = null;
  }, [first]);

  useLayoutEffect(() => {
    const old = previousLast.current;
    previousLast.current = last;
    if (!last || last === old) return;
    if (bottom.current) goToEnd();
    else if (old) {
      const added = chat.messages.filter((m) => m.id > old).length;
      setUnread((n) => n + added);
    }
  }, [last, chat.messages]);

  // Follow an explicit link once, not again on every WebSocket event.
  const through = useRef(chat.loadThrough);
  through.current = chat.loadThrough;
  useEffect(() => {
    setMissing(false);
    if (chat.loading || !target) return;
    let active = true;
    if (document.getElementById(`m-${target}`)) setJump(target);
    else void through.current(target).then((found) => {
      if (!active) return;
      if (found) setJump(target);
      else setMissing(true);
    });
    return () => { active = false; };
  }, [chat.loading, key, target]);

  useLayoutEffect(() => {
    if (!jump || jump !== target) return;
    const item = document.getElementById(`m-${jump}`);
    if (!item) return;
    item.scrollIntoView?.({ block: 'center' });
    item.focus({ preventScroll: true });
    setJump(0);
  }, [jump, first, target]);

  useEffect(() => {
    const visual = window.visualViewport;
    if (!visual) return;
    const resize = () => {
      if (visual.scale === 1) viewport.current?.style.setProperty('--nw-visible', `${visual.height}px`);
    };
    resize();
    visual.addEventListener('resize', resize);
    return () => visual.removeEventListener('resize', resize);
  }, []);

  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight}px`;
    if (bottom.current) goToEnd();
  }, [draft.text, draft.replyTo]);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const body = draft.text.trim();
    if (!body || busy || failed) return;
    const outgoing = draft;
    setBusy(true);
    setError(null);
    update(emptyDraft);
    try {
      const sent = await api.sendChat(body, outgoing.replyTo?.id);
      chat.append(sent);
    } catch (err) {
      setError((err as Error).message);
      // Never replace the next draft with a previous, failed send.
      setDraft((current) => current === emptyDraft ? outgoing : current);
      if (me && !drafts.has(me)) drafts.set(me, outgoing);
      setFailed(outgoing);
    } finally {
      setBusy(false);
    }
  }

  function mention(slug: string) {
    const text = draft.text;
    const next = `${text}${text && !text.endsWith(' ') ? ' ' : ''}@${slug} `;
    if (next.length > 8000) return setError('A menção ultrapassa o limite de 8.000 caracteres.');
    update({ ...draft, text: next });
    setPeopleOpen(false);
    requestAnimationFrame(() => input.current?.focus());
  }

  const people = <People data={presence.data} onMention={mention} />;
  return (
    <div ref={viewport} className="nw-page nw-chat">
      <header className="nw-heading">
        <div>
          <h1>Chat geral</h1>
          <p className="nw-note">Sala compartilhada{presence.data && <span className="text-ok"> · {count} {count === 1 ? 'presente' : 'presentes'}</span>}</p>
        </div>
        <button type="button" className="nw-control nw-people-trigger" onClick={() => setPeopleOpen(true)} aria-haspopup="dialog">
          <Users className="size-4" aria-hidden /> Presentes
        </button>
      </header>
      <div className="nw-chat-layout">
        <section className="nw-room" aria-label="Mensagens">
          <div ref={list} className="nw-timeline" tabIndex={0} role="log" aria-label="Histórico do chat" aria-live="off"
            onScroll={(e) => {
              const el = e.currentTarget;
              bottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
              if (bottom.current) setUnread(0);
            }}>
            {chat.hasMore && (
              <button type="button" className="nw-control mx-auto" disabled={chat.loadingOlder} onClick={() => {
                const item = first && document.getElementById(`m-${first}`);
                if (item) anchor.current = { id: first, top: item.getBoundingClientRect().top };
                void chat.loadOlder();
              }}>{chat.loadingOlder ? 'Carregando…' : 'Carregar anteriores'}</button>
            )}
            {chat.loading && <LoadingRows label="Carregando conversa" />}
            {(chat.error || chat.olderError || missing) && <p role="alert" className="text-err">{chat.error || chat.olderError || 'Mensagem não encontrada no histórico.'}</p>}
            {!chat.loading && !chat.messages.length && !chat.error && <p className="nw-note py-6 text-center">Mande a primeira mensagem. Use @ para chamar um agente.</p>}
            <ol>
              {chat.messages.map((m, i) => {
                const day = localDate(m.at);
                return <MessageRow key={m.id} message={m} replied={m.replyTo ? byId.get(m.replyTo) : undefined}
                  day={!i || day !== localDate(chat.messages[i - 1].at) ? day : undefined}
                  me={me} agent={m.authorKind === 'agent' ? agents.get(m.author) : undefined}
                  onReply={() => { update({ ...draft, replyTo: m }); input.current?.focus(); }} />;
              })}
            </ol>
          </div>
          <div role="status" className="nw-new">
            {unread > 0 && <button type="button" onClick={goToEnd} className="nw-control">
              {unread} {unread === 1 ? 'nova mensagem' : 'novas mensagens'} <ArrowDown className="size-4" aria-hidden />
            </button>}
          </div>
          <form onSubmit={submit} className="nw-composer" aria-label="Nova mensagem">
            {draft.replyTo && (
              <p className="nw-note flex items-center gap-2">
                <CornerDownRight className="size-3 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1 truncate">Respondendo a {draft.replyTo.authorName}: {draft.replyTo.text}</span>
                <button type="button" onClick={() => update({ ...draft, replyTo: null })} aria-label="Cancelar resposta" className="nw-link">
                  <X className="size-4" aria-hidden />
                </button>
              </p>
            )}
            {error && (
              <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-err">
                <span>{error}</span>
                {failed && failed !== draft && <span className="max-w-full truncate">Não enviada: {failed.text}</span>}
                {failed && failed !== draft && <button type="button" className="nw-link" onClick={() => {
                  update({ ...draft, text: `${failed.text}\n${draft.text}`.slice(0, 8000) });
                  setFailed(null); setError(null);
                }} disabled={failed.text.length + draft.text.length >= 8000}>Juntar ao rascunho</button>}
                <button type="button" className="nw-link" onClick={() => {setFailed(null); setError(null);}}>Fechar aviso</button>
              </div>
            )}
            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <textarea ref={input} value={draft.text} onChange={(e) => update({ ...draft, text: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void submit();
                    }
                  }}
                  rows={1} maxLength={8000} aria-label="Mensagem" aria-describedby="chat-keys"
                  placeholder="Escreva uma mensagem…" />
                <p id="chat-keys" className="nw-note hidden sm:block">Enter envia · Shift + Enter quebra a linha · @ menciona um agente</p>
              </div>
              <button type="submit" disabled={busy || !!failed || !draft.text.trim()} className="nw-control nw-primary">
                <Send className="size-4" aria-hidden />{busy ? 'Enviando…' : 'Enviar'}
              </button>
            </div>
          </form>
        </section>
        <aside className="nw-present" aria-label="Online agora">
          <h2 className="mb-2 font-semibold">Presentes</h2>
          {people}
        </aside>
      </div>
      {peopleOpen && <Sheet title="Presentes" onClose={() => setPeopleOpen(false)}>{people}</Sheet>}
    </div>
  );
}

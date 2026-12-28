import { ArrowDown, ChevronDown, ChartBar, ListChecks, CornerDownRight, Film, Hash, ListTodo, Mic, Music, PencilLine, Paperclip, Reply, Send, Square, Users, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import type { AgentPresence, ChatAttachment, ChatCardDraft, ChatDecision, ChatIssue, ChatIssueAttachment, ChatMediaKind, ChatMessage, ChatRoom, NewChatIssueInput, Presence } from '../../shared/types';
import { useChat, usePresence } from '../hooks/chat';
import { api } from '../lib/api';
import {
  CHAT_ACCEPT, chatLink, checkChatFile, formatBytes, kindLabel, MAX_CHAT_FILES, pickedChatKind, previewText, recorderType,
} from '../lib/chat';
import { formatAgo, formatLongDate, formatShortTime, localDate } from '../lib/format';
import { Avatar, LoadingRows, Sheet } from './WorkspaceParts';
import { ChatRooms } from './ChatRooms';
import { ChatMarkdown, ChatMarkdownTools } from './ChatMarkdown';
import { ChatCardEditor } from './ChatCards';
import { ChatCardMessage } from './ChatCardMessage';
import { ChatAttachmentDialog, ChatAttachments } from './ChatAttachments';
import { IssueCreateDialog, IssueDetailDialog } from './ChatIssueDialogs';
import { IssueDraftReferences, IssueReferenceProvider } from './IssueReferences';
import { useChatAgentPlans } from './ChatAgentPlans';
import { AgentProfileDialog } from './AgentProfileDialog';
import { useReducedMotion } from '../hooks/reduced-motion';
import { ChatAgentPortrait, useChatAgentProfiles } from './ChatAgentPortrait';
import type { AgentProfile } from '../../shared/agent-profile';
import { ChatDecisionMessage } from './ChatDecisionMessage';
import { ChatDecisionTabs } from './ChatDecisionTabs';
import { useChatDecisions } from '../hooks/chat-decisions';
import { useFleetSignal } from '../hooks/fleet-socket';

function MessageRow({ message, replied, me, agent, onReply, day, onOpenAttachment, decision, onAnswer, onOpenProfile, profile, animate }: {
  message: ChatMessage; replied?: ChatMessage; me?: string; agent?: AgentPresence; onReply(): void; day?: string;
  profile?: AgentProfile; animate: boolean;
  onOpenAttachment(file: ChatAttachment, trigger: HTMLButtonElement): void;
  onOpenProfile(slug: string, trigger: HTMLButtonElement): void;
  decision?: ChatDecision; onAnswer(id: string, selection: number[]): Promise<void>;
}) {
  const mine = message.authorKind === 'human' && message.author === me;
  return (
    <li id={`m-${message.id}`} tabIndex={-1} className="nw-message">
      {day && <p className="nw-day">{day === localDate(Date.now()) ? 'Hoje' : formatLongDate(day)}</p>}
      <div className="flex items-start gap-2.5">
        {message.authorKind === 'agent'
          ? <button type="button" className="nw-agent-profile-trigger" aria-haspopup="dialog"
            aria-label={`Abrir perfil de ${message.authorName}`} onClick={e => onOpenProfile(message.author, e.currentTarget)}>
            <ChatAgentPortrait key={message.author} slug={message.author} agent={agent} profile={profile} animate={animate} />
          </button>
          : <Avatar name={message.author} kind={message.authorKind} agent={agent} />}
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <strong>{mine ? 'Você' : message.authorName}</strong>
            {message.authorKind === 'agent' && <span className="nw-note">@{message.author}</span>}
            <time className="nw-note font-mono" dateTime={new Date(message.at).toISOString()} title={new Date(message.at).toLocaleString('pt-BR')}>
              {formatShortTime(message.at)}
            </time>
          </p>
          {message.replyTo != null && (
            <Link to={chatLink(message.roomId, message.replyTo)} className="nw-note my-1 flex items-center gap-1 hover:underline">
              <CornerDownRight className="size-3 shrink-0" aria-hidden />
              <span className="truncate">{replied ? `${replied.authorName}: ${previewText(replied)}` : 'Ver mensagem anterior'}</span>
            </Link>
          )}
          {decision ? <ChatDecisionMessage key={decision.id} item={decision} onAnswer={onAnswer} />
            : message.text && <ChatMarkdown text={message.text} mentions={message.mentions} />}
          {message.card && <ChatCardMessage messageId={message.id} roomId={message.roomId} card={message.card} />}
          <ChatAttachments list={message.attachments} roomId={message.roomId} onOpen={onOpenAttachment} />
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

/** A file picked for the next message: it goes up at once, so sending only waits for what is still uploading. */
type PendingFile = {
  id: string;
  name: string;
  kind: ChatMediaKind;
  size: number;
  /** A local preview of a picked image, only in this tab. */
  preview?: string;
  status: 'uploading' | 'ready' | 'error';
  attachment?: ChatAttachment;
  error?: string;
};
type Draft = { text: string; replyTo: ChatMessage | null; files: PendingFile[] };
const emptyDraft: Draft = { text: '', replyTo: null, files: [] };
const hasContent = (d: Draft) => !!(d.text || d.replyTo || d.files.length);

function PendingFiles({ files, onRemove }: { files: PendingFile[]; onRemove(id: string): void }) {
  if (!files.length) return null;
  return (
    <ul className="nw-pending" aria-label="Anexos da mensagem">
      {files.map((f) => (
        <li key={f.id} className={f.status === 'error' ? 'is-error' : undefined}>
          {f.preview ? <img src={f.preview} alt="" /> : f.kind === 'video' ? <Film className="size-5" aria-hidden /> : <Music className="size-5" aria-hidden />}
          <span className="min-w-0 flex-1">
            <span className="block truncate">{f.name}</span>
            <span className={f.status === 'error' ? 'text-err text-xs' : 'nw-note'}>
              {f.status === 'uploading' ? 'Enviando…' : f.status === 'error' ? f.error : `${kindLabel(f.kind)} · ${formatBytes(f.size)}`}
            </span>
          </span>
          <button type="button" className="nw-link" onClick={() => onRemove(f.id)} aria-label={`Remover ${f.name}`}>
            <X className="size-4" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}

function useClock(running: boolean) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!running) return setSeconds(0);
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 500);
    return () => clearInterval(timer);
  }, [running]);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
// Only in this tab's memory. Never persist message content to local storage.
const drafts = new Map<string, Draft>();

export function ChatView() {
  return <ChatRooms>{(room, toolbar, rename) =>
    <Conversation key={room?.id ?? 'general'} room={room} toolbar={toolbar} onRename={rename} />}
  </ChatRooms>;
}

function Conversation({ room, toolbar, onRename }: { room?: ChatRoom; toolbar: ReactNode; onRename(): void }) {
  const roomId = room?.id;
  const chat = useChat(roomId);
  const agentPlans = useChatAgentPlans(roomId);
  const decisions = useChatDecisions(roomId);
  const presence = usePresence();
  const me = presence.data?.me;
  const draftKey = me ? JSON.stringify([me, roomId ?? null]) : undefined;
  const localDraft = useRef<Draft>(emptyDraft);
  const mounted = useRef(true);
  const activeStream = useRef<MediaStream | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [failed, setFailed] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openAttachment, setOpenAttachment] = useState<{ file: ChatAttachment; trigger: HTMLButtonElement }>();
  const [openProfile, setOpenProfile] = useState<{ slug: string; trigger: HTMLButtonElement }>();
  const [cardEditor, setCardEditor] = useState<ChatCardDraft['kind'] | null>(null);
  const [issueCreateOpen, setIssueCreateOpen] = useState(false);
  const [issueProjects, setIssueProjects] = useState<{ id: string; name: string }[]>([]);
  const [issueId, setIssueId] = useState<number>();
  const [issue, setIssue] = useState<ChatIssue>();
  const [issueError, setIssueError] = useState<string>();
  const [uploadFailures, setUploadFailures] = useState<{ issueId: number; message: string }>();
  const [issueVersion, setIssueVersion] = useState(0);
  const readIssue = useCallback((id: number) => api.chatIssue(id, roomId), [roomId]);
  const showIssue = useCallback((id: number) => {
    setIssueError(undefined);
    setIssueId(id);
  }, []);
  useEffect(() => {
    if (!issueCreateOpen) return;
    let active = true;
    api.issueProjects().then((projects) => { if (active) setIssueProjects(projects); }).catch(() => {
      if (active) setIssueProjects([]);
    });
    return () => { active = false; };
  }, [issueCreateOpen]);
  useEffect(() => {
    if (issueId === undefined) return;
    const request = new AbortController();
    api.chatIssue(issueId, roomId, request.signal).then(
      (data) => { if (!request.signal.aborted) { setIssue(data); setIssueError(undefined); } },
      (error: Error) => { if (!request.signal.aborted) setIssueError(error.message); },
    );
    return () => request.abort();
  }, [issueId, roomId, issueVersion]);
  useFleetSignal((signal) => {
    if (issueId !== undefined && (signal.kind === 'resync' || (signal.kind === 'chat-decisions' && (signal.roomId === roomId || !signal.roomId)))) {
      setIssueVersion((version) => version + 1);
    }
  });
  const [plansOpen, setPlansOpen] = useState(false);
  const peopleMenu = useRef<HTMLDetailsElement>(null);
  const peopleTrigger = useRef<HTMLElement>(null);
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && peopleMenu.current?.open && !peopleMenu.current.contains(event.target)) {
        peopleMenu.current.open = false;
      }
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, []);
  const [unread, setUnread] = useState(0);
  const [missing, setMissing] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const bottom = useRef(true);
  const previousLast = useRef<number | undefined>(undefined);
  const anchor = useRef<{ id: number; top: number } | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const [recording, setRecording] = useState(false);
  const [dragging, setDragging] = useState(false);
  const clock = useClock(recording);
  const canRecord = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && !!recorderType();
  const { hash, key } = useLocation();
  const target = /^#m-\d+$/.test(hash) ? Number(hash.slice(3)) : 0;
  // Play at most one video per agent, on their latest message in this room.
  const latestAuthorMessage = new Map<string, number>();
  for (const m of chat.messages) if (m.authorKind === 'agent') latestAuthorMessage.set(m.author, m.id);
  const { profiles: portraits, pageVisible } = useChatAgentProfiles([...latestAuthorMessage.keys()]);
  const reducePortraitMotion = useReducedMotion();
  const byId = new Map(chat.messages.map((m) => [m.id, m]));
  const visiblePresence = room && presence.data ? {
    ...presence.data,
    members: presence.data.members.filter((m) => m.email === me),
    agents: presence.data.agents.filter((a) => room.agents.includes(a.slug)),
  } : presence.data;
  const agents = new Map(visiblePresence?.agents.map((a) => [a.slug, a]));
  const count = (visiblePresence?.members.filter((m) => m.online).length ?? 0) +
    (visiblePresence?.agents.filter((a) => a.online).length ?? 0);
  const last = chat.messages.at(-1)?.id;
  const first = chat.messages[0]?.id;
  const [jump, setJump] = useState(0);

  useLayoutEffect(() => {
    if (!draftKey) return;
    const sync = () => {
      localDraft.current = drafts.get(draftKey) ?? emptyDraft;
      setDraft(localDraft.current);
    };
    // A pending upload can finish while a different conversation is open.
    window.addEventListener('hub-chat-draft:' + draftKey, sync);
    sync();
    return () => window.removeEventListener('hub-chat-draft:' + draftKey, sync);
  }, [draftKey]);

  function patch(change: (current: Draft) => Draft) {
    const next = change(draftKey ? drafts.get(draftKey) ?? emptyDraft : localDraft.current);
    localDraft.current = next;
    if (draftKey) {
      if (hasContent(next)) drafts.set(draftKey, next);
      else drafts.delete(draftKey);
      window.dispatchEvent(new Event('hub-chat-draft:' + draftKey));
    } else if (mounted.current) setDraft(next);
  }

  function update(next: Draft) {
    patch(() => next);
  }

  function setFile(id: string, change: Partial<PendingFile>) {
    patch((d) => ({ ...d, files: d.files.map((f) => (f.id === id ? { ...f, ...change } : f)) }));
  }

  function removeFile(id: string) {
    patch((d) => {
      const gone = d.files.find((f) => f.id === id);
      if (gone?.preview) URL.revokeObjectURL(gone.preview);
      return { ...d, files: d.files.filter((f) => f.id !== id) };
    });
  }

  function addFiles(picked: File[]) {
    if (!picked.length) return;
    const room = MAX_CHAT_FILES - draft.files.length;
    if (room <= 0) return setError(`No máximo ${MAX_CHAT_FILES} anexos por mensagem.`);
    if (picked.length > room) setError(`No máximo ${MAX_CHAT_FILES} anexos por mensagem: ficaram os ${room} primeiros.`);
    const problems: string[] = [];
    const pending: { item: PendingFile; file: File }[] = [];
    for (const file of picked.slice(0, room)) {
      const problem = checkChatFile(file);
      if (problem) {
        problems.push(problem);
        continue;
      }
      const kind = pickedChatKind(file)!;
      pending.push({
        file,
        item: {
          id: crypto.randomUUID(), name: file.name, kind, size: file.size, status: 'uploading',
          preview: kind === 'image' && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : undefined,
        },
      });
    }
    if (problems.length) setError(problems.join(' '));
    if (!pending.length) return;
    patch((d) => ({ ...d, files: [...d.files, ...pending.map((p) => p.item)] }));
    for (const { item, file } of pending) {
      api.uploadChatFile(file, roomId).then(
        (attachment) => setFile(item.id, { status: 'ready', attachment }),
        (err: Error) => setFile(item.id, { status: 'error', error: err.message }),
      );
    }
  }

  async function startRecording() {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current) { stream.getTracks().forEach((t) => t.stop()); return; }
      activeStream.current = stream;
      const type = recorderType();
      const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        activeStream.current = null;
        recorder.current = null;
        setRecording(false);
        const mime = (rec.mimeType || type || 'audio/webm').split(';')[0];
        const ext = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm';
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
        if (chunks.length) addFiles([new File(chunks, `audio-${stamp}.${ext}`, { type: mime })]);
      };
      recorder.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      setError('Não consegui usar o microfone. Confira a permissão do navegador.');
    }
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const rec = recorder.current;
      if (rec && rec.state !== 'inactive') {
        rec.onstop = null;
        rec.ondataavailable = null;
        rec.stop();
      }
      activeStream.current?.getTracks().forEach((t) => t.stop());
      activeStream.current = null;
    };
  }, []);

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

  const uploading = draft.files.some((f) => f.status === 'uploading');
  const broken = draft.files.some((f) => f.status === 'error');
  const readyFiles = draft.files.filter((f) => f.status === 'ready' && f.attachment);
  const canSend = !busy && !failed && !uploading && !broken && !recording && (!!draft.text.trim() || readyFiles.length > 0);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const body = draft.text.trim();
    if (!canSend) {
      if (broken) setError('Remova os anexos que falharam antes de enviar.');
      return;
    }
    const outgoing = draft;
    setBusy(true);
    setError(null);
    update(emptyDraft);
    try {
      const sent = await api.sendChat(body, outgoing.replyTo?.id, readyFiles.map((f) => f.attachment!.key), roomId);
      outgoing.files.forEach((f) => f.preview && URL.revokeObjectURL(f.preview));
      chat.append(sent);
      if (outgoing.replyTo) decisions.reload();
    } catch (err) {
      setError((err as Error).message);
      // Never replace the next draft with a previous, failed send.
      patch((current) => current === emptyDraft ? outgoing : current);
      setFailed(outgoing);
    } finally {
      setBusy(false);
    }
  }

  function issueFileUrl(item: ChatIssueAttachment) {
    return '/api/chat/issues/' + issueId + '/files/' + encodeURIComponent(item.id) +
      (roomId ? '?roomId=' + encodeURIComponent(roomId) : '');
  }

  async function attachToIssue(id: number, files: File[]) {
    const failed: string[] = [];
    for (const file of files) {
      try {
        const attachment = await api.uploadIssueFile(id, file, roomId);
        setIssue((current) => current?.id === id && !current.attachments.some((f) => f.id === attachment.id)
          ? { ...current, attachments: [...current.attachments, attachment], updatedAt: Math.max(current.updatedAt, attachment.createdAt) } : current);
      } catch (error) {
        failed.push(file.name + ': ' + (error as Error).message);
      }
    }
    setUploadFailures(failed.length ? { issueId: id, message: 'Não foi possível anexar: ' + failed.join('; ') } : undefined);
    setIssueVersion((n) => n + 1);
  }

  async function makeIssue(value: NewChatIssueInput, files: File[]) {
    const created = await api.createChatIssue(value, roomId);
    const tag = '#ISS-' + created.id;
    patch((current) => {
      const start = current.text.trimEnd();
      const text = (start ? start + ' ' : '') + tag + ' ';
      return text.length <= 8000 ? { ...current, text } : current;
    });
    setIssueCreateOpen(false);
    setIssue(created);
    showIssue(created.id);
    if (files.length) await attachToIssue(created.id, files);
  }

  async function answerPanelDecision(id: string, selection: number[]) {
    const question = decisions.data?.questions.find((entry) => entry.id === id);
    if (!question) throw new Error('Essa pergunta não está mais disponível.');
    const result = await api.answerChatDecision(id, selection, question.roomId).catch((error: unknown) => {
      decisions.reload();
      throw error;
    });
    decisions.record(result.decision);
    if (result.message && result.message.roomId === roomId) chat.append(result.message);
    decisions.reload();
  }

  async function sendCard(card: ChatCardDraft) {
    const reply = localDraft.current.replyTo;
    const sent = await api.sendChat('', reply?.id, [], roomId, card);
    if (reply) patch((current) => current.replyTo?.id === reply.id ? { ...current, replyTo: null } : current);
    chat.append(sent);
  }

  function mention(slug: string) {
    const text = draft.text;
    const next = `${text}${text && !text.endsWith(' ') ? ' ' : ''}@${slug} `;
    if (next.length > 8000) return setError('A menção ultrapassa o limite de 8.000 caracteres.');
    update({ ...draft, text: next });
    if (peopleMenu.current) peopleMenu.current.open = false;
    requestAnimationFrame(() => input.current?.focus());
  }

  const byQuestionMessage = new Map<number, ChatDecision>();
  for (const item of decisions.data?.questions ?? []) {
    if (item.roomId === roomId && item.questionMessageId !== undefined) byQuestionMessage.set(item.questionMessageId, item);
  }

  const panelProps = {
    plans: agentPlans.plans, data: decisions.data, roster: visiblePresence?.agents ?? [], roomId,
    onAnswer: answerPanelDecision, error: decisions.error ?? agentPlans.error,
    onRetry: () => { decisions.reload(); agentPlans.reload(); },
  };
  return (
    <IssueReferenceProvider readIssue={readIssue} openIssue={showIssue}>
    <div ref={viewport} className="nw-page nw-chat">
      <header className="nw-heading">
        <div>
          <h1 tabIndex={-1} data-chat-title>{room?.title ?? 'Chat geral'}</h1>
          <p className="nw-note">{room ? 'Só você e ' + room.agents.map((a) => agents.get(a)?.name ?? '@' + a).join(', ') : 'Sala compartilhada'}{presence.data && <span className="text-ok"> · {count} {count === 1 ? 'presente' : 'presentes'}</span>}</p>
        </div>
        <div className="nw-chat-actions">
        {toolbar}
        {room && <button type="button" className="nw-control" onClick={onRename}><PencilLine className="size-4" aria-hidden /> Renomear</button>}
        <button type="button" className="nw-control nw-people-trigger" onClick={() => setPlansOpen(true)} aria-haspopup="dialog">
          <ListTodo className="size-4" aria-hidden /> Tarefas
        </button>
        <details ref={peopleMenu} className="nw-presence-menu"
          onBlur={(event) => {
            if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && event.currentTarget.open) {
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.open = false;
              peopleTrigger.current?.focus();
            }
          }}>
          <summary ref={peopleTrigger} className="nw-control">
            <Users className="size-4" aria-hidden /> Presentes
            <ChevronDown className="size-3.5" aria-hidden />
          </summary>
          <div className="nw-presence-panel" role="region" aria-label="Presentes nesta conversa">
            <People data={visiblePresence} onMention={mention} />
          </div>
        </details>
        </div>
      </header>
      <div className="nw-chat-layout">
        <section className={`nw-room${dragging ? ' is-dragging' : ''}`} aria-label="Mensagens"
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes('Files')) return;
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
          onDrop={(e) => {
            if (!e.dataTransfer.files.length) return;
            e.preventDefault();
            setDragging(false);
            addFiles([...e.dataTransfer.files]);
          }}>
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
            {!chat.loading && !chat.messages.length && !chat.error && <p className="nw-note py-6 text-center">{room?.agents.length === 1 ? 'Mande a primeira mensagem.' : 'Mande a primeira mensagem. Use @ para chamar um agente.'}</p>}
            <ol>
              {chat.messages.map((m, i) => {
                const day = localDate(m.at);
                return <MessageRow key={m.id} message={m} replied={m.replyTo ? byId.get(m.replyTo) : undefined}
                  day={!i || day !== localDate(chat.messages[i - 1].at) ? day : undefined}
                  decision={byQuestionMessage.get(m.id)} onAnswer={answerPanelDecision}
                  me={me} agent={m.authorKind === 'agent' ? agents.get(m.author) : undefined}
                  profile={portraits.get(m.author)} animate={pageVisible && !reducePortraitMotion && !openProfile && !openAttachment && latestAuthorMessage.get(m.author) === m.id}
                  onOpenAttachment={(file, trigger) => setOpenAttachment({ file, trigger })}
                  onOpenProfile={(slug, trigger) => setOpenProfile({ slug, trigger })}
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
                <span className="min-w-0 flex-1 truncate">Respondendo a {draft.replyTo.authorName}: {previewText(draft.replyTo)}</span>
                <button type="button" onClick={() => update({ ...draft, replyTo: null })} aria-label="Cancelar resposta" className="nw-link">
                  <X className="size-4" aria-hidden />
                </button>
              </p>
            )}
            {error && (
              <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-err">
                <span>{error}</span>
                {failed && failed !== draft && <span className="max-w-full truncate">Não enviada: {failed.text || previewText({ text: '', attachments: failed.files.flatMap((f) => (f.attachment ? [f.attachment] : [])) })}</span>}
                {failed && failed !== draft && <button type="button" className="nw-link" onClick={() => {
                  update({ ...draft, text: [failed.text, draft.text].filter(Boolean).join('\n').slice(0, 8000), files: [...failed.files, ...draft.files].slice(0, MAX_CHAT_FILES) });
                  setFailed(null); setError(null);
                }} disabled={failed.text.length + draft.text.length >= 8000}>Juntar ao rascunho</button>}
                <button type="button" className="nw-link" onClick={() => {setFailed(null); setError(null);}}>Fechar aviso</button>
              </div>
            )}
            <PendingFiles files={draft.files} onRemove={removeFile} />
            <input ref={picker} type="file" multiple accept={CHAT_ACCEPT} hidden aria-hidden tabIndex={-1}
              onChange={(e) => { addFiles([...(e.target.files ?? [])]); e.target.value = ''; }} />
            <div className="nw-compose-tools" role="group" aria-label="Ferramentas da mensagem">
              <ChatMarkdownTools value={draft.text} onChange={(text) => patch((current) => ({ ...current, text }))} inputRef={input}>
                <button type="button" className="nw-control" onClick={() => setCardEditor('poll')} disabled={recording} aria-haspopup="dialog">
                  <ChartBar className="size-4" aria-hidden /> Enquete
                </button>
                <button type="button" className="nw-control" onClick={() => setCardEditor('checklist')} disabled={recording} aria-haspopup="dialog">
                  <ListChecks className="size-4" aria-hidden /> Lista
                </button>
                <button type="button" className="nw-control" onClick={() => setIssueCreateOpen(true)} disabled={recording} aria-haspopup="dialog">
                  <Hash className="size-4" aria-hidden /> Nova issue
                </button>
                <button type="button" className="nw-control nw-icon" onClick={() => picker.current?.click()} disabled={recording}
                  aria-label="Anexar arquivo" title="Anexar arquivo">
                  <Paperclip className="size-4" aria-hidden />
                </button>
                {canRecord && (recording ? (
                  <button type="button" className="nw-control nw-icon nw-recording" onClick={() => recorder.current?.stop()} aria-label={`Parar gravação (${clock})`}>
                    <Square className="size-4" aria-hidden /><span className="font-mono text-xs">{clock}</span>
                  </button>
                ) : (
                  <button type="button" className="nw-control nw-icon" onClick={() => void startRecording()} aria-label="Gravar áudio" title="Gravar áudio">
                    <Mic className="size-4" aria-hidden />
                  </button>
                ))}
              </ChatMarkdownTools>
            </div>
            <IssueDraftReferences text={draft.text} />
            <div className="nw-compose-entry">
              <div className="nw-compose-field min-w-0 flex-1">
                <textarea ref={input} value={draft.text} onChange={(e) => update({ ...draft, text: e.target.value })}
                  onPaste={(e) => {
                    const files = [...e.clipboardData.files];
                    if (!files.length) return;
                    e.preventDefault();
                    addFiles(files);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void submit();
                    }
                  }}
                  rows={1} maxLength={8000} aria-label="Mensagem"
                  placeholder="Escreva uma mensagem…" />
              </div>
              <button type="submit" disabled={!canSend} className="nw-control nw-primary nw-compose-send">
                <Send className="size-4" aria-hidden />{busy ? 'Enviando…' : uploading ? 'Subindo…' : 'Enviar'}
              </button>
            </div>
          </form>
        </section>
        <aside className="nw-present" aria-label="Tarefas dos agentes">
          <ChatDecisionTabs {...panelProps} />
        </aside>
      </div>
      {openProfile && <AgentProfileDialog key={openProfile.slug} slug={openProfile.slug} onClose={() => {
        const { trigger } = openProfile;
        setOpenProfile(undefined);
        requestAnimationFrame(() => { if (trigger.isConnected) trigger.focus(); });
      }} />}
      {cardEditor && <ChatCardEditor kind={cardEditor} onSubmit={sendCard} onClose={() => setCardEditor(null)} />}
      {openAttachment && <ChatAttachmentDialog key={openAttachment.file.key} file={openAttachment.file} roomId={roomId} onClose={() => {
        const { trigger } = openAttachment;
        setOpenAttachment(undefined);
        requestAnimationFrame(() => { if (trigger.isConnected) trigger.focus(); });
      }} />}
      {issueCreateOpen && <IssueCreateDialog projects={issueProjects} assignees={[
        ...(visiblePresence?.members ?? []).map((person) => ({ id: person.email, name: person.email })),
        ...(visiblePresence?.agents ?? []).map((agent) => ({ id: '@' + agent.slug, name: agent.name })),
      ]} onCreate={makeIssue} onClose={() => setIssueCreateOpen(false)} />}
      {issueId !== undefined && <IssueDetailDialog key={issueId} issue={issue?.id === issueId ? issue : undefined}
        error={issueError} onRetry={() => { setIssueError(undefined); setIssueVersion((n) => n + 1); }}
        onClose={() => setIssueId(undefined)} onAttach={(files) => attachToIssue(issueId, files)}
        attachmentUrl={issueFileUrl} uploadError={uploadFailures?.issueId === issueId ? uploadFailures.message : undefined} />}
      {plansOpen && <Sheet title="Tarefas dos agentes" onClose={() => setPlansOpen(false)}><ChatDecisionTabs {...panelProps} nested /></Sheet>}
    </div>
    </IssueReferenceProvider>
  );
}

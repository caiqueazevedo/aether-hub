import { CHAT_DOCUMENT_ACCEPT, chatDocumentType } from '../../shared/chat-documents';
import type { ChatAttachment, ChatMediaKind, ChatMessage } from '../../shared/types';

export function mergeMessages(current: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

export type TextPart = { kind: 'text'; text: string } | { kind: 'mention'; slug: string };

/** Splits a message so the mentions that resolved to an agent can be highlighted. */
export function splitMentions(text: string, mentions: string[]): TextPart[] {
  if (!mentions.length) return [{ kind: 'text', text }];
  const known = new Set(mentions);
  const parts: TextPart[] = [];
  let last = 0;
  for (const m of text.matchAll(/@([a-z0-9][a-z0-9-]{1,48})\b/gi)) {
    const slug = m[1].toLowerCase();
    if (!known.has(slug)) continue;
    if (m.index > last) parts.push({ kind: 'text', text: text.slice(last, m.index) });
    parts.push({ kind: 'mention', slug });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ kind: 'text', text: text.slice(last) });
  return parts;
}

export function hubOrigin(): string {
  return typeof location === 'undefined' ? 'http://localhost:5178' : location.origin;
}

export function mcpCommand(origin: string, token: string): string {
  return `claude mcp add --scope user --transport http agent-hub ${origin}/ingest/mcp --header "Authorization: Bearer ${token}"`;
}

export function listenerCommand(origin: string, token: string, agent: string): string {
  return `node scripts/chat-listener.mjs --hub ${origin} --token ${token} --agent ${agent}`;
}

export const MAX_CHAT_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_CHAT_FILES = 10;
export const CHAT_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/avif,video/mp4,video/webm,video/quicktime,audio/*,' + CHAT_DOCUMENT_ACCEPT;

export const chatRoomQuery = (roomId?: string) => roomId ? '?roomId=' + encodeURIComponent(roomId) : '';
export const chatLink = (roomId?: string, messageId?: number) => '/chat' + chatRoomQuery(roomId) + (messageId ? '#m-' + messageId : '');
export const fileUrl = (a: Pick<ChatAttachment, 'key'>, roomId?: string) =>
  `/api/chat/files/${a.key.split('/').map(encodeURIComponent).join('/')}${chatRoomQuery(roomId)}`;

const KIND_LABEL: Record<ChatMediaKind, string> = { image: 'Imagem', video: 'Vídeo', audio: 'Áudio', file: 'Arquivo' };
export const kindLabel = (kind: ChatMediaKind) => KIND_LABEL[kind];

/** A line that stands for a message where there is no room for it: a reply, a notice. */
export function previewText(m: Pick<ChatMessage, 'text' | 'attachments' | 'card'>): string {
  if (m.text) return m.text;
  if (m.card) return m.card.title;
  const files = m.attachments ?? [];
  if (!files.length) return '';
  return files.length === 1 ? `[${kindLabel(files[0].kind)}]` : `[${files.length} anexos]`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

/** Checks a picked file before it goes up, so the person hears at once what the hub would refuse. */
export function pickedChatKind(file: Pick<File, 'name' | 'type'>): ChatMediaKind | null {
  if (chatDocumentType(file.name)) return 'file';
  const kind = file.type.split('/')[0];
  return kind === 'image' || kind === 'video' || kind === 'audio' ? kind : null;
}

export function checkChatFile(file: File): string | null {
  if (!pickedChatKind(file)) return `${file.name}: tipo de anexo não aceito.`;
  if (file.type === 'image/svg+xml') return `${file.name}: SVG não é aceito.`;
  if (file.size > MAX_CHAT_FILE_BYTES) return `${file.name}: passa de 50 MB.`;
  return null;
}

/** The recording format this browser can make: webm in Chrome and Firefox, mp4 in Safari. */
export function recorderType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported?.(t));
}

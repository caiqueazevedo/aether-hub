import { z } from 'zod';
import type { ChatAttachment, ChatAuthorKind, ChatCardDraft, ChatMessage } from '../shared/types';
import { ChatCard, parseCard } from './chat-cards';
import { RoomId } from './chat-rooms';
import { MAX_ATTACHMENTS, resolveAttachments } from './chat-media';

export interface ChatMessageRow {
  id: number;
  room_id: string | null;
  author_kind: ChatAuthorKind;
  author: string;
  author_name: string;
  text: string;
  mentions: string;
  reply_to: number | null;
  attachments: string;
  card?: string | null;
  at: number;
}

export interface ChatAuthor {
  kind: ChatAuthorKind;
  id: string;
  name: string;
}

export const NewChatMessage = z
  .object({
    roomId: RoomId.optional(),
    text: z.string().trim().max(8000).default(''),
    replyTo: z.number().int().positive().nullable().optional(),
    /** Keys returned by an upload (chat/<uuid>/<name>). */
    attachments: z.array(z.string()).max(MAX_ATTACHMENTS).default([]),
    card: ChatCard.optional(),
  })
  .refine((m) => m.text.length > 0 || m.attachments.length > 0 || !!m.card, { message: 'Escreva algo, anexe um arquivo ou crie um cartão', path: ['text'] });

export const ChatQuery = z.object({
  roomId: RoomId.optional(),
  after: z.coerce.number().int().min(0).optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const MENTION = /(?:^|[^\w@])@([a-z0-9][a-z0-9-]{1,48})\b/gi;

export function toChat(row: ChatMessageRow): ChatMessage {
  const card = parseCard(row.card);
  return {
    ...(card ? { card } : {}),
    id: row.id,
    ...(row.room_id ? { roomId: row.room_id } : {}),
    authorKind: row.author_kind,
    author: row.author,
    authorName: row.author_name,
    text: row.text,
    mentions: JSON.parse(row.mentions) as string[],
    replyTo: row.reply_to,
    attachments: JSON.parse(row.attachments ?? '[]') as ChatAttachment[],
    at: row.at,
  };
}

export function mentionCandidates(text: string): string[] {
  // Commands and sample code are often shared in chat; @slugs there are not calls.
  const prose = text.replace(/\r\n?/g, '\n').split('\n');
  let fence: string | undefined;
  for (let i = 0; i < prose.length; i++) {
    if (fence) {
      if (new RegExp('^ {0,3}' + fence[0] + '{' + fence.length + ',}\\s*$').test(prose[i])) fence = undefined;
      prose[i] = '';
    } else {
      const open = prose[i].match(/^ {0,3}(`{3,}|~{3,})[^\n]*$/);
      if (open) { fence = open[1]; prose[i] = ''; }
      else prose[i] = prose[i].replace(/(`+)[^`\n]+\1/g, ' ');
    }
  }
  return [...new Set([...prose.join('\n').matchAll(MENTION)].map((m) => m[1].toLowerCase()))];
}

/** Only slugs of agents that exist count as mentions; the rest is just text. */
export async function resolveMentions(db: D1Database, text: string): Promise<string[]> {
  const candidates = mentionCandidates(text);
  if (!candidates.length) return [];
  const { results } = await db
    .prepare(`SELECT slug FROM agents WHERE archived_at IS NULL AND slug IN (${candidates.map(() => '?').join(', ')})`)
    .bind(...candidates)
    .all<{ slug: string }>();
  const known = new Set(results.map((r) => r.slug));
  return candidates.filter((c) => known.has(c));
}

export async function postChat(
  db: D1Database,
  author: ChatAuthor,
  input: { text: string; replyTo?: number | null; roomId?: string; card?: ChatCardDraft },
  now: number,
  attachments: ChatAttachment[] = [],
): Promise<ChatMessage> {
  const mentions = await resolveMentions(db, input.text);
  const row = await db
    .prepare(
      `INSERT INTO chat_messages (author_kind, author, author_name, text, mentions, reply_to, attachments, at, room_id, card)
       VALUES (?, ?, ?, ?, ?, (SELECT id FROM chat_messages WHERE id = ? AND room_id IS ?), ?, ?, ?, ?) RETURNING *`,
    )
    .bind(author.kind, author.id, author.name, input.text, JSON.stringify(mentions), input.replyTo ?? null, input.roomId ?? null, JSON.stringify(attachments), now, input.roomId ?? null, input.card ? JSON.stringify(input.card) : null)
    .first<ChatMessageRow>();
  return toChat(row!);
}

/** A new message with its attachments checked against storage first. */
export async function sendChat(
  env: { DB: D1Database; DESIGNS: R2Bucket },
  author: ChatAuthor,
  input: z.infer<typeof NewChatMessage>,
  now: number,
): Promise<{ message: ChatMessage } | { error: string }> {
  if (input.replyTo &&
      !await env.DB.prepare('SELECT 1 FROM chat_messages WHERE id = ? AND room_id IS ?').bind(input.replyTo, input.roomId ?? null).first()) {
    return { error: 'Mensagem de referência não encontrada neste chat' };
  }
  const attachments = await resolveAttachments(env.DESIGNS, input.attachments, input.roomId);
  if (!Array.isArray(attachments)) return attachments;
  return { message: await postChat(env.DB, author, input, now, attachments) };
}

/** Newest page by default; `after` reads forward (a listener catching up), `before` reads back. */
export async function listChat(db: D1Database, q: z.infer<typeof ChatQuery>, feedAgentId?: string): Promise<{ messages: ChatMessage[]; hasMore: boolean }> {
  const take = q.limit + 1;
  const scope = feedAgentId
    ? '(room_id IS NULL OR room_id IN (SELECT room_id FROM chat_room_agents WHERE agent_id = ?))'
    : 'room_id IS ?';
  const scopeValue = feedAgentId ?? q.roomId ?? null;
  let rows: ChatMessageRow[];
  if (q.after !== undefined) {
    rows = (await db.prepare(`SELECT * FROM chat_messages WHERE ${scope} AND id > ? ORDER BY id ASC LIMIT ?`).bind(scopeValue, q.after, take).all<ChatMessageRow>()).results;
    const hasMore = rows.length > q.limit;
    return { messages: rows.slice(0, q.limit).map(toChat), hasMore };
  }
  rows = (
    await db
      .prepare(`SELECT * FROM chat_messages WHERE ${scope} AND id < ? ORDER BY id DESC LIMIT ?`)
      .bind(scopeValue, q.before ?? Number.MAX_SAFE_INTEGER, take)
      .all<ChatMessageRow>()
  ).results;
  const hasMore = rows.length > q.limit;
  return { messages: rows.slice(0, q.limit).reverse().map(toChat), hasMore };
}

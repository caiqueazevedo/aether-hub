import { z } from 'zod';
import type { ChatAttachment, ChatAuthorKind, ChatMessage } from '../shared/types';
import { MAX_ATTACHMENTS, resolveAttachments } from './chat-media';

export interface ChatMessageRow {
  id: number;
  author_kind: ChatAuthorKind;
  author: string;
  author_name: string;
  text: string;
  mentions: string;
  reply_to: number | null;
  attachments: string;
  at: number;
}

export interface ChatAuthor {
  kind: ChatAuthorKind;
  id: string;
  name: string;
}

export const NewChatMessage = z
  .object({
    text: z.string().trim().max(8000).default(''),
    replyTo: z.number().int().positive().nullable().optional(),
    /** Keys returned by an upload (chat/<uuid>/<name>). */
    attachments: z.array(z.string()).max(MAX_ATTACHMENTS).default([]),
  })
  .refine((m) => m.text.length > 0 || m.attachments.length > 0, { message: 'Escreva algo ou anexe um arquivo', path: ['text'] });

export const ChatQuery = z.object({
  after: z.coerce.number().int().min(0).optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const MENTION = /(?:^|[^\w@])@([a-z0-9][a-z0-9-]{1,48})\b/gi;

export function toChat(row: ChatMessageRow): ChatMessage {
  return {
    id: row.id,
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
  return [...new Set([...text.matchAll(MENTION)].map((m) => m[1].toLowerCase()))];
}

/** Only slugs of agents that exist count as mentions; the rest is just text. */
export async function resolveMentions(db: D1Database, text: string): Promise<string[]> {
  const candidates = mentionCandidates(text);
  if (!candidates.length) return [];
  const { results } = await db
    .prepare(`SELECT slug FROM agents WHERE slug IN (${candidates.map(() => '?').join(', ')})`)
    .bind(...candidates)
    .all<{ slug: string }>();
  const known = new Set(results.map((r) => r.slug));
  return candidates.filter((c) => known.has(c));
}

export async function postChat(
  db: D1Database,
  author: ChatAuthor,
  input: { text: string; replyTo?: number | null },
  now: number,
  attachments: ChatAttachment[] = [],
): Promise<ChatMessage> {
  const mentions = await resolveMentions(db, input.text);
  const row = await db
    .prepare(
      `INSERT INTO chat_messages (author_kind, author, author_name, text, mentions, reply_to, attachments, at)
       VALUES (?, ?, ?, ?, ?, (SELECT id FROM chat_messages WHERE id = ?), ?, ?) RETURNING *`,
    )
    .bind(author.kind, author.id, author.name, input.text, JSON.stringify(mentions), input.replyTo ?? null, JSON.stringify(attachments), now)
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
  const attachments = await resolveAttachments(env.DESIGNS, input.attachments);
  if (!Array.isArray(attachments)) return attachments;
  return { message: await postChat(env.DB, author, input, now, attachments) };
}

/** Newest page by default; `after` reads forward (a listener catching up), `before` reads back. */
export async function listChat(db: D1Database, q: z.infer<typeof ChatQuery>): Promise<{ messages: ChatMessage[]; hasMore: boolean }> {
  const take = q.limit + 1;
  let rows: ChatMessageRow[];
  if (q.after !== undefined) {
    rows = (await db.prepare('SELECT * FROM chat_messages WHERE id > ? ORDER BY id ASC LIMIT ?').bind(q.after, take).all<ChatMessageRow>()).results;
    const hasMore = rows.length > q.limit;
    return { messages: rows.slice(0, q.limit).map(toChat), hasMore };
  }
  rows = (
    await db
      .prepare('SELECT * FROM chat_messages WHERE id < ? ORDER BY id DESC LIMIT ?')
      .bind(q.before ?? Number.MAX_SAFE_INTEGER, take)
      .all<ChatMessageRow>()
  ).results;
  const hasMore = rows.length > q.limit;
  return { messages: rows.slice(0, q.limit).reverse().map(toChat), hasMore };
}

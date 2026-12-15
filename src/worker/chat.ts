import { z } from 'zod';
import type { ChatAuthorKind, ChatMessage } from '../shared/types';

export interface ChatMessageRow {
  id: number;
  author_kind: ChatAuthorKind;
  author: string;
  author_name: string;
  text: string;
  mentions: string;
  reply_to: number | null;
  at: number;
}

export interface ChatAuthor {
  kind: ChatAuthorKind;
  id: string;
  name: string;
}

export const NewChatMessage = z.object({
  text: z.string().trim().min(1).max(8000),
  replyTo: z.number().int().positive().nullable().optional(),
});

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

export async function postChat(db: D1Database, author: ChatAuthor, input: z.infer<typeof NewChatMessage>, now: number): Promise<ChatMessage> {
  const mentions = await resolveMentions(db, input.text);
  const row = await db
    .prepare(
      `INSERT INTO chat_messages (author_kind, author, author_name, text, mentions, reply_to, at)
       VALUES (?, ?, ?, ?, ?, (SELECT id FROM chat_messages WHERE id = ?), ?) RETURNING *`,
    )
    .bind(author.kind, author.id, author.name, input.text, JSON.stringify(mentions), input.replyTo ?? null, now)
    .first<ChatMessageRow>();
  return toChat(row!);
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

import { z } from 'zod';
import type { ChatCardAction, ChatCardDraft, ChatCardState } from '../shared/types';

const title = z.string().trim().min(1).max(160);
const label = z.string().trim().min(1).max(120);

export const ChatCard = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('poll'), title, multiple: z.boolean(), options: z.array(label).min(2).max(10),
  }).refine(({ options }) => new Set(options.map((o) => o.normalize('NFKC').toLocaleLowerCase('pt-BR'))).size === options.length,
    { message: 'As opções precisam ser diferentes', path: ['options'] }),
  z.object({
    kind: z.literal('checklist'), title, items: z.array(z.object({
      text: title, subtasks: z.array(title).max(20),
    })).min(1).max(20),
  }).refine(({ items }) => items.reduce((n, item) => n + 1 + item.subtasks.length, 0) <= 100,
    { message: 'A lista aceita até 100 itens, incluindo subtarefas', path: ['items'] }),
]);

export const CardAction = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('poll'), selection: z.array(z.number().int().min(0).max(9)).max(10) }),
  z.object({ kind: z.literal('checklist'), key: z.string().regex(/^(0|[1-9]\d?)(\.(0|[1-9]\d?))?$/), checked: z.boolean() }),
]);

export function parseCard(data: string | null | undefined): ChatCardDraft | undefined {
  if (!data) return;
  try {
    const parsed = ChatCard.safeParse(JSON.parse(data));
    if (parsed.success) return parsed.data;
  } catch { /* Ignore unreadable legacy values. */ }
}

/** Call only after checking the actor's access to the requested room. */
export async function getCard(db: D1Database, messageId: number, roomId?: string) {
  const row = await db.prepare('SELECT card FROM chat_messages WHERE id = ? AND room_id IS ?')
    .bind(messageId, roomId ?? null).first<{ card: string | null }>();
  return parseCard(row?.card);
}

export async function getCardState(db: D1Database, id: number, card: ChatCardDraft, actor: string): Promise<ChatCardState> {
  if (card.kind === 'checklist') {
    const { results } = await db.prepare('SELECT item_key FROM chat_checklist_marks WHERE message_id = ? ORDER BY item_key')
      .bind(id).all<{ item_key: string }>();
    return { kind: 'checklist', checked: results.map((r) => r.item_key) };
  }
  const { results } = await db.prepare(
    `SELECT j.value AS option, COUNT(*) AS total, NULL AS selection
       FROM chat_poll_votes AS v, json_each(v.selection) AS j
       WHERE v.message_id = ? GROUP BY j.value
     UNION ALL
     SELECT NULL, NULL, selection FROM chat_poll_votes WHERE message_id = ? AND actor = ?`,
  ).bind(id, id, actor).all<{ option: number | null; total: number | null; selection: string | null }>();
  const countByOption = new Map(results.map((row) => [row.option, row.total] as const));
  const selection = results.find((row) => row.selection !== null)?.selection ?? '[]';
  return { kind: 'poll', counts: card.options.map((_, i) => countByOption.get(i) ?? 0), selection: JSON.parse(selection) as number[] };
}

/** Immutable card structure, atomic writes by individual voter or checklist item. */
export async function applyCardAction(db: D1Database, id: number, card: ChatCardDraft, actor: string, action: ChatCardAction): Promise<string | undefined> {
  if (card.kind === 'poll' && action.kind === 'poll') {
    const selection = [...new Set(action.selection)].sort((a, b) => a - b);
    if (selection.length !== action.selection.length || (!card.multiple && selection.length > 1) ||
      selection.some((i) => i >= card.options.length)) return 'Selecione opções válidas para esta enquete';
    if (!selection.length) {
      await db.prepare('DELETE FROM chat_poll_votes WHERE message_id = ? AND actor = ?').bind(id, actor).run();
    } else {
      await db.prepare('INSERT INTO chat_poll_votes (message_id, actor, selection) VALUES (?, ?, ?) ON CONFLICT (message_id, actor) DO UPDATE SET selection = excluded.selection')
        .bind(id, actor, JSON.stringify(selection)).run();
    }
    return;
  }
  if (card.kind === 'checklist' && action.kind === 'checklist') {
    const [i, j] = action.key.split('.').map(Number);
    const item = card.items[i];
    if (!item || (j !== undefined && j >= item.subtasks.length)) return 'Tarefa não encontrada na lista';
    if (action.checked) {
      await db.prepare('INSERT INTO chat_checklist_marks (message_id, item_key) VALUES (?, ?) ON CONFLICT (message_id, item_key) DO NOTHING')
        .bind(id, action.key).run();
    } else {
      await db.prepare('DELETE FROM chat_checklist_marks WHERE message_id = ? AND item_key = ?').bind(id, action.key).run();
    }
    return;
  }
  return 'Ação incompatível com esta mensagem';
}

export const cardActor = (actor: { kind: 'human' | 'agent'; id: string }) =>
  actor.kind + ':' + (actor.kind === 'human' ? actor.id.toLowerCase() : actor.id);

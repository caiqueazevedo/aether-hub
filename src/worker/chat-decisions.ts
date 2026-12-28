import { z } from 'zod';
import type { ChatDecision, ChatDecisionBlocker, ChatDecisionPanel } from '../shared/types';
import { toChat, type ChatMessageRow } from './chat';
import { RoomId } from './chat-rooms';

const recipientId = (email: string) => email.trim().toLowerCase();
const decisionId = z.string().uuid();
export const NewChatDecision = z.object({
  roomId: RoomId.optional(),
  recipient: z.string().trim().max(254).email().optional(),
  issueId: z.number().int().positive().optional(),
  question: z.string().trim().min(1).max(400),
  options: z.array(z.string().trim().min(1).max(120)).min(2).max(10)
    .refine((values) => new Set(values.map((v) => v.normalize('NFKC').toLowerCase())).size === values.length),
  multiple: z.boolean().default(false),
});
export const AnswerChatDecision = z.object({
  roomId: RoomId.optional(),
  id: decisionId,
  selection: z.array(z.number().int().min(0).max(9)).min(1).max(10)
    .refine((values) => new Set(values).size === values.length),
});

interface DecisionRow {
  id: string;
  room_id: string | null;
  question: string;
  options: string;
  multiple: number;
  selection: string | null;
  issue_id: number | null;
  issue_title: string | null;
  agent_slug: string;
  agent_name: string;
  created_at: number;
  answered_at: number | null;
  question_message_id: number | null;
  answer_message_id: number | null;
}

const fields = `SELECT d.*, i.title AS issue_title, a.slug AS agent_slug, a.name AS agent_name,
  q.id AS question_message_id, m.id AS answer_message_id FROM chat_decisions d JOIN agents a ON a.id = d.agent_id
  LEFT JOIN chat_issues i ON i.id = d.issue_id
  LEFT JOIN chat_messages q ON q.decision_asked = d.id
  LEFT JOIN chat_messages m ON m.decision_answered = d.id`;

function toDecision(row: DecisionRow): ChatDecision {
  return {
    id: row.id, ...(row.room_id ? { roomId: row.room_id } : {}), question: row.question,
    options: JSON.parse(row.options) as string[], multiple: row.multiple === 1,
    selection: row.selection === null ? null : JSON.parse(row.selection) as number[],
    issue: row.issue_id && row.issue_title ? { id: row.issue_id, title: row.issue_title } : null,
    askedBy: { slug: row.agent_slug, name: row.agent_name },
    createdAt: row.created_at, answeredAt: row.answered_at, answerMessageId: row.answer_message_id,
    ...(row.question_message_id !== null ? { questionMessageId: row.question_message_id } : {}),
  };
}

export const listAgentDecisions = async (db: D1Database, agentId: string, roomId?: string) => {
  const { results } = await db.prepare(`${fields} WHERE d.agent_id = ? AND d.room_id IS ?
    ORDER BY d.answered_at IS NOT NULL, d.created_at DESC, d.id LIMIT 100`).bind(agentId, roomId ?? null).all<DecisionRow>();
  return results.map(toDecision);
};

/** Personal inbox across visible chats; blockers are from the active chat only. */
export async function readDecisionPanel(db: D1Database, user: string, roomId?: string): Promise<ChatDecisionPanel> {
  const owner = recipientId(user);
  const [questions, blocks] = await db.batch([
    db.prepare(`${fields} WHERE d.recipient = ? AND (d.room_id IS NULL OR EXISTS
      (SELECT 1 FROM chat_rooms r WHERE r.id = d.room_id AND r.owner = ?))
      ORDER BY d.answered_at IS NOT NULL, d.created_at DESC, d.id LIMIT 100`).bind(owner, owner),
    db.prepare(`SELECT d.issue_id AS issueId, i.title, a.slug AS agentSlug, COUNT(*) AS pending
      FROM chat_decisions d JOIN chat_issues i ON i.id = d.issue_id JOIN agents a ON a.id = d.agent_id
      WHERE d.room_id IS ? AND i.room_id IS d.room_id AND d.answered_at IS NULL
      GROUP BY d.issue_id, i.title, a.slug ORDER BY d.issue_id, a.slug`).bind(roomId ?? null),
  ]);
  return {
    questions: (questions.results as DecisionRow[]).map(toDecision),
    blockers: blocks.results as ChatDecisionBlocker[],
  };
}

type DecisionError = { error: string; status: 400 | 404 | 409 };
const noDecision: DecisionError = { error: 'Pergunta não encontrada', status: 404 };

export async function askChatDecision(db: D1Database, agent: { id: string; slug: string; name: string },
  input: z.infer<typeof NewChatDecision>, now = Date.now()) {
  const target = input.roomId
    ? (await db.prepare('SELECT owner FROM chat_rooms WHERE id = ?').bind(input.roomId).first<string>('owner'))
    : input.recipient && recipientId(input.recipient);
  if (!target || (input.recipient && recipientId(input.recipient) !== target)) {
    return { error: 'Informe o destinatário válido da pergunta', status: 400 } as const;
  }
  if (!input.roomId && !await db.prepare('SELECT 1 FROM members WHERE email = ? COLLATE NOCASE').bind(target).first()) {
    return { error: 'Destinatário não encontrado no chat', status: 404 } as const;
  }
  if (input.issueId && !await db.prepare('SELECT 1 FROM chat_issues WHERE id = ? AND room_id IS ? AND status <> ?')
    .bind(input.issueId, input.roomId ?? null, 'done').first()) {
    return { error: 'Vincule uma issue aberta da própria conversa', status: 404 } as const;
  }
  const id = crypto.randomUUID();
  const introduction = input.issueId ? `Decisão pendente para #ISS-${input.issueId}\n\n` : 'Decisão pendente\n\n';
  const text = introduction + input.question + '\n\n' + input.options.map((v, i) => (i + 1) + '. ' + v).join('\n');
  const [, message] = await db.batch([
    db.prepare(`INSERT INTO chat_decisions
      (id, room_id, issue_id, agent_id, recipient, question, options, multiple, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
      id, input.roomId ?? null, input.issueId ?? null, agent.id, target, input.question, JSON.stringify(input.options), input.multiple ? 1 : 0, now),
    db.prepare(`INSERT INTO chat_messages (author_kind, author, author_name, text, at, room_id, decision_asked)
      VALUES ('agent', ?, ?, ?, ?, ?, ?) RETURNING *`).bind(agent.slug, agent.name, text, now, input.roomId ?? null, id),
  ]);
  const row = await db.prepare(`${fields} WHERE d.id = ?`).bind(id).first<DecisionRow>();
  return { decision: toDecision(row!), message: toChat(message.results[0] as ChatMessageRow) };
}

export async function answerChatDecision(db: D1Database, person: string, input: z.infer<typeof AnswerChatDecision>, now = Date.now()) {
  const user = recipientId(person);
  const atRoom = input.roomId ?? null;
  const row = await db.prepare(`${fields} WHERE d.id = ? AND d.room_id IS ? AND d.recipient = ?`)
    .bind(input.id, atRoom, user).first<DecisionRow>();
  if (!row) return noDecision;
  const answer = [...input.selection].sort((a, b) => a - b);
  const decision = toDecision(row);
  if ((!decision.multiple && answer.length !== 1) || answer.some((i) => i >= decision.options.length)) {
    return { error: 'Selecione opções válidas', status: 400 } as const;
  }
  const sameAnswer = (current: ChatDecision) => JSON.stringify(current.selection) === JSON.stringify(answer);
  if (decision.answeredAt !== null) return sameAnswer(decision)
    ? { decision }
    : { error: 'Esta pergunta já foi respondida', status: 409 } as const;
  const nonce = crypto.randomUUID();
  const issue = decision.issue ? ` de #ISS-${decision.issue.id}` : '';
  const text = `@${decision.askedBy.slug} **Decisão${issue}:** ${decision.question}\n\n` +
    answer.map((i) => '- ' + decision.options[i]).join('\n');
  const [, added] = await db.batch([
    db.prepare(`UPDATE chat_decisions SET selection = ?, answered_at = ?, answer_nonce = ?
      WHERE id = ? AND room_id IS ? AND recipient = ? AND answered_at IS NULL`)
      .bind(JSON.stringify(answer), now, nonce, input.id, atRoom, user),
    db.prepare(`INSERT INTO chat_messages (author_kind, author, author_name, text, mentions, reply_to, at, room_id, decision_answered)
      SELECT 'human', ?, ?, ?, ?, (SELECT id FROM chat_messages WHERE decision_asked = d.id), ?, d.room_id, d.id
      FROM chat_decisions d WHERE d.id = ? AND d.answer_nonce = ? RETURNING *`)
      .bind(person, person, text, JSON.stringify([decision.askedBy.slug]), now, input.id, nonce),
  ]);
  const fresh = await db.prepare(`${fields} WHERE d.id = ? AND d.room_id IS ? AND d.recipient = ?`)
    .bind(input.id, atRoom, user).first<DecisionRow>();
  if (!fresh) return noDecision;
  const updated = toDecision(fresh);
  if (!added.results[0] && !sameAnswer(updated)) return { error: 'Esta pergunta já foi respondida', status: 409 } as const;
  return { decision: updated, ...(added.results[0] ? { message: toChat(added.results[0] as ChatMessageRow) } : {}) };
}

const plainAnswer = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/\s+/g, ' ').trim().replace(/[\s.!)]+$/, '');

function matchOption(text: string, options: string[]): number | null {
  const wanted = plainAnswer(text);
  if (!wanted) return null;
  const found = new Set(options.flatMap((option, i) => plainAnswer(option) === wanted ? [i] : []));
  const number = /^(?:opcao )?(\d{1,2})$/.exec(wanted);
  const position = number ? Number(number[1]) - 1 : -1;
  if (position >= 0 && position < options.length) found.add(position);
  return found.size === 1 ? [...found][0] : null;
}

/** The options a written reply names, by text or number; null when it says anything else or is ambiguous. */
export function readTextAnswer(text: string, options: string[], multiple: boolean): number[] | null {
  const whole = matchOption(text, options);
  if (whole !== null) return [whole];
  if (!multiple) return null;
  const picked = text.split(/[,;\n]|\se\s/i).map((part) => matchOption(part, options));
  return picked.some((i) => i === null) ? null : [...new Set(picked as number[])];
}

/** Settles the pending question a person replied to; null leaves the reply as an ordinary message. */
export async function answerDecisionByReply(db: D1Database, person: string,
  input: { text: string; replyTo: number; roomId?: string }, now: number) {
  const row = await db.prepare(`${fields} WHERE q.id = ? AND d.room_id IS ? AND d.recipient = ? AND d.answered_at IS NULL`)
    .bind(input.replyTo, input.roomId ?? null, recipientId(person)).first<DecisionRow>();
  if (!row) return null;
  const { id, options, multiple } = toDecision(row);
  const selection = readTextAnswer(input.text, options, multiple);
  if (!selection) return null;
  const result = await answerChatDecision(db, person, { id, roomId: input.roomId, selection }, now);
  return 'error' in result ? null : result.message ?? null;
}

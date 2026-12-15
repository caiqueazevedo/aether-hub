import { z } from 'zod';
import { CHAT_PLAN_TASK_STATUSES, type ChatAgentPlan, type ChatPlanTaskStatus } from '../shared/types';
import { RoomId } from './chat-rooms';

const MAX_RECENT = 24;
export const PlanUuid = z.string().uuid();
export const PlanScope = z.object({
  roomId: RoomId.optional(),
  mine: z.boolean().optional(),
});

export const NewChatPlan = z.object({
  roomId: RoomId.optional(),
  title: z.string().trim().min(1).max(120),
  tasks: z.array(z.string().trim().min(1).max(160)).min(1).max(25),
});

export const ChatPlanStatus = z.enum(CHAT_PLAN_TASK_STATUSES);
export const ChangeChatPlanTask = z.object({
  roomId: RoomId.optional(),
  planId: PlanUuid,
  taskId: PlanUuid,
  status: ChatPlanStatus,
});

interface PlanRow {
  id: string;
  room_id: string | null;
  title: string;
  slug: string;
  name: string;
  created_at: number;
  updated_at: number;
  task_id: string;
  task_title: string;
  task_status: ChatPlanTaskStatus;
  task_at: number;
}

const selectPlans = `SELECT p.id, p.room_id, p.title, a.slug, a.name, p.created_at, p.updated_at,
  t.id AS task_id, t.title AS task_title, t.status AS task_status, t.updated_at AS task_at
  FROM selected p JOIN agents a ON p.agent_id = a.id JOIN chat_agent_plan_tasks t ON t.plan_id = p.id
  ORDER BY p.updated_at DESC, p.id DESC, t.position`;

function unpack(rows: PlanRow[]): ChatAgentPlan[] {
  const plans = new Map<string, ChatAgentPlan>();
  for (const row of rows) {
    let plan = plans.get(row.id);
    if (!plan) {
      plan = {
        id: row.id, ...(row.room_id ? { roomId: row.room_id } : {}), title: row.title,
        agent: { slug: row.slug, name: row.name }, createdAt: row.created_at, updatedAt: row.updated_at, tasks: [],
      };
      plans.set(row.id, plan);
    }
    plan.tasks.push({ id: row.task_id, title: row.task_title, status: row.task_status, updatedAt: row.task_at });
  }
  return [...plans.values()];
}

/** Call after authorizing the room. Recent plans are ordered by actual status changes. */
export async function listChatPlans(db: D1Database, roomId?: string, agentId?: string): Promise<ChatAgentPlan[]> {
  const where = agentId ? ' AND agent_id = ?' : '';
  const bindings = agentId ? [roomId ?? null, agentId, MAX_RECENT] : [roomId ?? null, MAX_RECENT];
  const { results } = await db.prepare(
    `WITH selected AS (SELECT * FROM chat_agent_plans WHERE room_id IS ?${where} ORDER BY updated_at DESC, id DESC LIMIT ?)
     ${selectPlans}`,
  ).bind(...bindings).all<PlanRow>();
  return unpack(results);
}

async function readChatPlan(db: D1Database, id: string, roomId?: string) {
  const { results } = await db.prepare(
    `WITH selected AS (SELECT * FROM chat_agent_plans WHERE id = ? AND room_id IS ?) ${selectPlans}`,
  ).bind(id, roomId ?? null).all<PlanRow>();
  return unpack(results)[0];
}

export async function createChatPlan(db: D1Database, agentId: string, input: z.infer<typeof NewChatPlan>, now = Date.now()): Promise<ChatAgentPlan> {
  const id = crypto.randomUUID();
  await db.batch([
    db.prepare('INSERT INTO chat_agent_plans (id, room_id, agent_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, input.roomId ?? null, agentId, input.title, now, now),
    ...input.tasks.map((title, i) => db.prepare('INSERT INTO chat_agent_plan_tasks (id, plan_id, position, title, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), id, i, title, now)),
  ]);
  return (await readChatPlan(db, id, input.roomId))!;
}

/** Scope and ownership are also enforced in the write, not just in the route. */
export async function changeChatPlanTask(db: D1Database, agentId: string, input: z.infer<typeof ChangeChatPlanTask>, now = Date.now()) {
  const row = await db.prepare(
    `UPDATE chat_agent_plan_tasks SET status = ?,
       updated_at = CASE WHEN status = ? THEN updated_at ELSE MAX(updated_at, ?) END
     WHERE id = ? AND plan_id IN (SELECT id FROM chat_agent_plans WHERE id = ? AND room_id IS ? AND agent_id = ?)
     RETURNING id`,
  ).bind(input.status, input.status, now, input.taskId, input.planId, input.roomId ?? null, agentId).first();
  return row ? readChatPlan(db, input.planId, input.roomId) : undefined;
}

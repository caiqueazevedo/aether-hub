import { z } from 'zod';
import type { ChatRoom } from '../shared/types';

export type ChatActor = { kind: 'human'; id: string } | { kind: 'agent'; id: string };
export type ChatAudience = { owner: string; agents: string[] };

export const RoomId = z.string().uuid();
export const RoomTitle = z.string().trim().min(1).max(80);
export const NewRoom = z.object({
  title: RoomTitle,
  agents: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{1,48}$/)).min(1).max(25)
    .transform((agents) => [...new Set(agents)]),
});

const human = (id: string) => id.toLowerCase();
export const isPerson = (id: string) => id.length > 0 && !id.startsWith('service:');

interface RoomRow {
  id: string;
  title: string;
  created_at: number;
  agents: string;
}
const roomFields = `SELECT r.id, r.title, r.created_at,
 (SELECT json_group_array(slug) FROM (SELECT a.slug FROM chat_room_agents p
   JOIN agents a ON a.id = p.agent_id WHERE p.room_id = r.id ORDER BY a.slug)) AS agents
 FROM chat_rooms r`;

function fromRow(row: RoomRow): ChatRoom {
  return { id: row.id, title: row.title, createdAt: row.created_at, agents: JSON.parse(row.agents) };
}

export async function listRooms(db: D1Database, actor: ChatActor): Promise<ChatRoom[]> {
  if (actor.kind === 'human' && !isPerson(actor.id)) return [];
  const filter = actor.kind === 'human' ? 'r.owner = ?' :
    'EXISTS (SELECT 1 FROM chat_room_agents WHERE room_id = r.id AND agent_id = ?)';
  const { results } = await db.prepare(`${roomFields} WHERE ${filter} ORDER BY r.created_at DESC, r.id`)
    .bind(actor.kind === 'human' ? human(actor.id) : actor.id).all<RoomRow>();
  return results.map(fromRow);
}

export async function canUseRoom(db: D1Database, actor: ChatActor, roomId: string): Promise<boolean> {
  if (!RoomId.safeParse(roomId).success) return false;
  if (actor.kind === 'human' && !isPerson(actor.id)) return false;
  const sql = actor.kind === 'human'
    ? 'SELECT 1 FROM chat_rooms WHERE id = ? AND owner = ?'
    : 'SELECT 1 FROM chat_room_agents WHERE room_id = ? AND agent_id = ?';
  return !!await db.prepare(sql).bind(roomId, actor.kind === 'human' ? human(actor.id) : actor.id).first();
}

export async function createRoom(db: D1Database, owner: string, input: z.infer<typeof NewRoom>, now: number): Promise<ChatRoom | null> {
  if (!isPerson(owner)) return null;
  const { results } = await db.prepare(`SELECT id, slug FROM agents WHERE archived_at IS NULL AND slug IN (${input.agents.map(() => '?').join(',')})`)
    .bind(...input.agents).all<{ id: string; slug: string }>();
  if (results.length !== input.agents.length) return null;
  const id = crypto.randomUUID();
  await db.batch([
    db.prepare('INSERT INTO chat_rooms (id, owner, title, created_at) VALUES (?, ?, ?, ?)').bind(id, human(owner), input.title, now),
    ...results.map((a) => db.prepare('INSERT INTO chat_room_agents (room_id, agent_id) VALUES (?, ?)').bind(id, a.id)),
  ]);
  return { id, title: input.title, agents: input.agents, createdAt: now };
}

export async function renameRoom(db: D1Database, owner: string, id: string, title: string): Promise<ChatRoom | null> {
  if (!isPerson(owner) || !RoomId.safeParse(id).success) return null;
  const row = await db.prepare('UPDATE chat_rooms SET title = ? WHERE id = ? AND owner = ? RETURNING id')
    .bind(title, id, human(owner)).first();
  if (!row) return null;
  const changed = await db.prepare(`${roomFields} WHERE r.id = ? AND r.owner = ?`).bind(id, human(owner)).first<RoomRow>();
  return changed && fromRow(changed);
}

export async function roomAudience(db: D1Database, id: string): Promise<ChatAudience | null> {
  const row = await db.prepare('SELECT owner FROM chat_rooms WHERE id = ?').bind(id).first<{ owner: string }>();
  if (!row) return null;
  const { results } = await db.prepare('SELECT a.slug FROM chat_room_agents p JOIN agents a ON a.id=p.agent_id WHERE p.room_id=?')
    .bind(id).all<{ slug: string }>();
  return { owner: row.owner, agents: results.map((a) => a.slug) };
}

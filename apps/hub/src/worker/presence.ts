import type { AgentPresence, MemberPresence, OnlineClient, Presence } from '../shared/types';
import { summarizeAll } from './db';
import type { Bindings } from './env';
import { fleetRoom } from './fleet-room';

export function touchMember(db: D1Database, email: string, now: number) {
  return db
    .prepare(
      `INSERT INTO members (email, first_seen_at, last_seen_at) VALUES (?, ?, ?)
       ON CONFLICT (email) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
    )
    .bind(email, now, now)
    .run();
}

export function touchAgent(db: D1Database, agentId: string, now: number) {
  return db.prepare('UPDATE agents SET last_seen_at = ? WHERE id = ?').bind(now, agentId).run();
}

/** Who can get in (members who signed in, agents with a token) and who is connected right now. */
export async function buildPresence(env: Bindings, me: string, now = Date.now()): Promise<Presence> {
  const [online, members, agents] = await Promise.all([
    fleetRoom(env).online() as Promise<OnlineClient[]>,
    env.DB.prepare('SELECT * FROM members ORDER BY last_seen_at DESC').all<{ email: string; first_seen_at: number; last_seen_at: number }>(),
    summarizeAll(env.DB, now),
  ]);
  const onlineHumans = new Set(online.filter((o) => o.kind === 'human').map((o) => o.id));
  const onlineAgents = new Set(online.filter((o) => o.kind === 'agent').map((o) => o.id));

  const memberList: MemberPresence[] = members.results.map((m) => ({
    email: m.email,
    firstSeenAt: m.first_seen_at,
    lastSeenAt: m.last_seen_at,
    online: onlineHumans.has(m.email),
  }));
  const agentList: AgentPresence[] = agents
    .map((a) => ({
      slug: a.slug,
      name: a.name,
      kind: a.kind,
      icon: a.icon,
      status: a.status,
      lastSeenAt: a.lastSeenAt,
      online: onlineAgents.has(a.slug),
    }))
    .sort((x, y) => Number(y.online) - Number(x.online) || (y.lastSeenAt ?? 0) - (x.lastSeenAt ?? 0));

  return { me, members: memberList, agents: agentList };
}

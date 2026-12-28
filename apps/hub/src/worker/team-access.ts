import type { AgentRow, Bindings } from './env';

/** The board and backlog are written only by agents of the team's segment. */
export async function isTeamAgent(env: Bindings, agent: AgentRow): Promise<boolean> {
  if (!env.TEAM_SEGMENT || !agent.segment_id) return false;
  const segment = await env.DB.prepare('SELECT slug FROM segments WHERE id = ?').bind(agent.segment_id).first<{ slug: string }>();
  return segment?.slug === env.TEAM_SEGMENT;
}

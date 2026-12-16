import { z } from 'zod';
import { AGENT_ACTIVITY_STATES } from '../shared/agent-profile';
import type { AgentRow, Bindings } from './env';
import { pushToFleet } from './fleet-room';

export const Activity = z.object({
  state: z.enum(AGENT_ACTIVITY_STATES),
  ttlSeconds: z.number().int().min(5).max(300).default(60),
}).strict();

// Never update heartbeat or presence. Clients expire the report locally, too.
export async function reportActivity(
  ctx: Parameters<typeof pushToFleet>[0], env: Bindings, agent: AgentRow, input: z.infer<typeof Activity>,
) {
  const activity = { state: input.state, expiresAt: Date.now() + input.ttlSeconds * 1000 };
  await env.DB.prepare('UPDATE agents SET activity_state=?, activity_expires_at=? WHERE id=?')
    .bind(activity.state, activity.expiresAt, agent.id).run();
  pushToFleet(ctx, env, async () => [{ kind: 'agent-profile', slug: agent.slug }]);
  return { activity };
}

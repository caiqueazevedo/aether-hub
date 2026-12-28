import { Hono } from 'hono';
import { requireCollector } from '../auth';
import { claimTask, ensureSession, ensureSubagent, HookPayload, mapHook, rememberTask } from '../claude-code';
import { summarize } from '../db';
import type { HubEnv } from '../env';
import { pushToFleet } from '../fleet-room';
import { bumpTalk, ingest } from '../ingest';

export const hookRoutes = new Hono<HubEnv>();

hookRoutes.use('*', requireCollector);

/**
 * Receives Claude Code HTTP hooks. Claude Code waits for this response before
 * the tool call proceeds, so it must be quick, and it must be an empty 2xx: a
 * JSON body would be parsed as a hook decision and a stray one reported as an
 * error in the session.
 */
hookRoutes.post('/claude-code', async (c) => {
  const parsed = HookPayload.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Payload de hook invalido' }, 400);

  const action = mapHook(parsed.data);
  if (action.kind === 'ignore') return c.body(null, 204);

  const collector = c.get('collector');
  const now = Date.now();
  // Every hook is a sign of life from the project's main session.
  const session = await ensureSession(c.env.DB, collector, now);
  // The project's session was removed in the hub: nothing of it is recorded.
  if (!session) return c.body(null, 204);
  if (action.kind === 'pending') {
    await rememberTask(c.env.DB, action.sessionId, action.agentType, action.description);
    pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'agent', agent: await summarize(c.env.DB, session) }]);
    return c.body(null, 204);
  }

  const agent = await ensureSubagent(c.env.DB, action.agentType, collector.project, collector.slug, collector.segment_id ?? null, session.slug);
  if (!agent) return c.body(null, 204);
  const input = action.input;
  // The subagent works for the main session: what it does and says goes back to it.
  input.events = input.events.map((e) => (e.type === 'state' ? e : { ...e, to: session.slug }));
  // Its start is the main session handing it the work.
  const handoff = action.claimTitle ? await bumpTalk(c.env.DB, session.slug, agent.slug, now) : [];
  if (action.claimTitle) {
    input.run.title = (await claimTask(c.env.DB, action.sessionId, action.agentType)) ?? action.agentType;
  }

  const result = await ingest(c.env.DB, agent, input, now);
  const seen = { ...agent, last_seen_at: now };
  const talk = [...handoff, ...result.talk];
  pushToFleet(c.executionCtx, c.env, async () => [
    { kind: 'events', agentSlug: agent.slug, run: result.run, events: result.events },
    { kind: 'agent', agent: await summarize(c.env.DB, seen) },
    { kind: 'agent', agent: await summarize(c.env.DB, session) },
    ...(talk.length ? [{ kind: 'talk' as const, talk }] : []),
  ]);
  return c.body(null, 204);
});

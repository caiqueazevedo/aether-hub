import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTalk } from '../../src/shared/types';
import { mintAccessJwt, mockAccessJwks } from './access';
import { call, postJson, seedAgent } from './helpers';

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
let auth: Record<string, string>;

beforeEach(async () => {
  await mockAccessJwks();
  auth = { 'Cf-Access-Jwt-Assertion': await mintAccessJwt() };
});
afterEach(() => {
  vi.restoreAllMocks();
});

const links = async () => ((await (await call('/api/links', { headers: auth })).json()) as { talk: AgentTalk[] }).talk;

describe('agent talk', () => {
  it('counts the events addressed to another agent, per direction, keeping the latest', async () => {
    const lead = await seedAgent();
    const dev = await seedAgent();
    const res = await postJson(
      '/ingest/events',
      {
        run: { externalId: 'handoff' },
        events: [
          { type: 'message', message: 'Implemente a sidebar', to: dev.slug, ts: 1000 },
          { type: 'message', message: 'Revise depois', to: dev.slug, ts: 2000 },
          { type: 'log', message: 'sozinho' },
          { type: 'message', message: 'eu mesmo', to: lead.slug },
          { type: 'message', message: 'ninguem', to: 'nao-existe' },
        ],
      },
      bearer(lead.token),
    );
    expect(res.status).toBe(202);
    await postJson('/ingest/events', { run: { externalId: 'r2' }, events: [{ type: 'message', message: 'ok', to: dev.slug, ts: 500 }] }, bearer(lead.token));

    const mine = (await links()).filter((t) => t.from === lead.slug || t.to === lead.slug);
    expect(mine).toEqual([{ from: lead.slug, to: dev.slug, lastAt: 2000, count: 3 }]);
  });

  it('refuses a recipient that is not a slug', async () => {
    const a = await seedAgent();
    const res = await postJson('/ingest/events', { run: { externalId: 'x' }, events: [{ type: 'message', message: 'oi', to: 'Não É Slug' }] }, bearer(a.token));
    expect(res.status).toBe(400);
  });
});

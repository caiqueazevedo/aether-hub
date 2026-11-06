import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary } from '../../src/shared/types';
import { mintAccessJwt, mockAccessJwks } from './access';
import { call, seedAgent } from './helpers';

let auth: Record<string, string>;

beforeEach(async () => {
  await mockAccessJwks();
  auth = { 'Cf-Access-Jwt-Assertion': await mintAccessJwt(), 'Content-Type': 'application/json' };
});
afterEach(() => {
  vi.restoreAllMocks();
});

const send = (method: string, path: string, body?: unknown) =>
  call(path, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });

const parentOf = async (slug: string) => ((await (await send('GET', `/api/agents/${slug}`)).json()) as { agent: AgentSummary }).agent.parentSlug;

describe('agent hierarchy', () => {
  it('registers an agent below another and says so in its summary', async () => {
    const lead = await seedAgent();
    const slug = `sub-${crypto.randomUUID().slice(0, 6)}`;
    const res = await send('POST', '/api/agents', { slug, name: 'Sub', kind: 'runtime', parent: lead.slug });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { agent: AgentSummary }).agent.parentSlug).toBe(lead.slug);
    expect((await send('POST', '/api/agents', { slug: `${slug}-2`, name: 'X', kind: 'runtime', parent: 'nao-existe' })).status).toBe(400);
  });

  it('re-parents and detaches an agent, leaving the parent alone when the patch does not name it', async () => {
    const lead = await seedAgent();
    const sub = await seedAgent();
    expect(await parentOf(sub.slug)).toBeNull();

    await send('PATCH', `/api/agents/${sub.slug}`, { parent: lead.slug });
    expect(await parentOf(sub.slug)).toBe(lead.slug);
    await send('PATCH', `/api/agents/${sub.slug}`, { name: 'Renomeado' });
    expect(await parentOf(sub.slug)).toBe(lead.slug);
    await send('PATCH', `/api/agents/${sub.slug}`, { parent: null });
    expect(await parentOf(sub.slug)).toBeNull();
  });

  it('refuses itself, unknown agents and cycles', async () => {
    const a = await seedAgent();
    const b = await seedAgent();
    const c = await seedAgent();
    expect((await send('PATCH', `/api/agents/${a.slug}`, { parent: a.slug })).status).toBe(400);
    expect((await send('PATCH', `/api/agents/${a.slug}`, { parent: 'nao-existe' })).status).toBe(400);

    await send('PATCH', `/api/agents/${b.slug}`, { parent: a.slug });
    await send('PATCH', `/api/agents/${c.slug}`, { parent: b.slug });
    const res = await send('PATCH', `/api/agents/${a.slug}`, { parent: c.slug });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('ja responde');
    expect(await parentOf(a.slug)).toBeNull();
  });

  it('sets and clears the agent icon, refusing unknown ones', async () => {
    const a = await seedAgent();
    const icon = async () => ((await (await send('GET', `/api/agents/${a.slug}`)).json()) as { agent: AgentSummary }).agent.icon;
    expect(await icon()).toBeNull();
    expect((await send('PATCH', `/api/agents/${a.slug}`, { icon: 'server' })).status).toBe(200);
    expect(await icon()).toBe('server');
    expect((await send('PATCH', `/api/agents/${a.slug}`, { icon: 'caveira' })).status).toBe(400);
    await send('PATCH', `/api/agents/${a.slug}`, { icon: null });
    expect(await icon()).toBeNull();
  });
});

describe('token rotation', () => {
  it('issues a new token that works and retires the old one, keeping the agent', async () => {
    const a = await seedAgent();
    const control = (token: string) => call('/ingest/control', { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.status);
    expect(await control(a.token)).toBe(200);

    const res = await send('POST', `/api/agents/${a.slug}/token`);
    expect(res.status).toBe(200);
    const { token } = (await res.json()) as { token: string };
    expect(token).toMatch(/^ah_/);
    expect(await control(token)).toBe(200);
    expect(await control(a.token)).toBe(401);
    expect((await send('GET', `/api/agents/${a.slug}`)).status).toBe(200);
    expect((await send('POST', '/api/agents/nao-existe/token')).status).toBe(404);
  });
});

describe('service token through Access', () => {
  it('lets a service-token JWT (common_name, no email) into the dashboard API', async () => {
    const jwt = await mintAccessJwt({ email: undefined, common_name: 'agent-team' });
    const res = await call('/api/links', { headers: { 'Cf-Access-Jwt-Assertion': jwt } });
    expect(res.status).toBe(200);
    const anon = await mintAccessJwt({ email: undefined });
    expect((await call('/api/links', { headers: { 'Cf-Access-Jwt-Assertion': anon } })).status).toBe(401);
  });
});

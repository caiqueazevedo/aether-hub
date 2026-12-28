import { env } from 'cloudflare:test';
import { exports } from 'cloudflare:workers';
import { sha256Hex } from '../../src/worker/auth';

export async function seedAgent(
  overrides: Partial<{ slug: string; kind: 'runtime' | 'claude-code'; token: string; desired: string; ttl: number | null }> = {},
) {
  const slug = overrides.slug ?? `agent-${crypto.randomUUID().slice(0, 8)}`;
  const token = overrides.token ?? `ah_${crypto.randomUUID()}`;
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO agents (id, slug, name, kind, controllable, desired_state, heartbeat_ttl_s, token_hash, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, slug, slug, overrides.kind ?? 'runtime', overrides.kind === 'claude-code' ? 0 : 1, overrides.desired ?? 'online', overrides.ttl ?? null, await sha256Hex(token), now, now)
    .run();
  return { id, slug, token };
}

export function call(path: string, init: RequestInit = {}) {
  return exports.default.fetch(new Request(`https://hub.test${path}`, init));
}

export function postJson(path: string, body: unknown, headers: Record<string, string> = {}) {
  return call(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
}

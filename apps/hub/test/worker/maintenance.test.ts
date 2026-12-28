import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { PAYLOAD_RETENTION_MS, STALE_RUN_MS, sweep } from '../../src/worker/maintenance';
import { seedAgent } from './helpers';

describe('sweep', () => {
  it('fails silent runs and drops old payloads but keeps the event line', async () => {
    const { id } = await seedAgent();
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO runs (id, agent_id, external_id, started_at, last_event_at) VALUES ('stale', ?, 's', ?, ?)`).bind(
        id,
        now - STALE_RUN_MS * 2,
        now - STALE_RUN_MS - 1,
      ),
      env.DB.prepare(`INSERT INTO runs (id, agent_id, external_id, started_at, last_event_at) VALUES ('alive', ?, 'a', ?, ?)`).bind(id, now, now),
      env.DB.prepare(`INSERT INTO events (run_id, agent_id, ts, type, message, payload) VALUES ('alive', ?, ?, 'log', 'old', '{"x":1}')`).bind(
        id,
        now - PAYLOAD_RETENTION_MS - 1,
      ),
    ]);

    await sweep(env.DB, now);

    expect(await env.DB.prepare(`SELECT status, summary FROM runs WHERE id = 'stale'`).first()).toEqual({
      status: 'failed',
      summary: 'Sem sinal do agente por 30 min',
    });
    expect(await env.DB.prepare(`SELECT status FROM runs WHERE id = 'alive'`).first()).toEqual({ status: 'running' });
    expect(await env.DB.prepare(`SELECT message, payload FROM events WHERE run_id = 'alive'`).first()).toEqual({ message: 'old', payload: null });
  });
});

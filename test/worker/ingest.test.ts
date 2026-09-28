import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { call, postJson, seedAgent } from './helpers';

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('POST /ingest/events', () => {
  it('rejects an unknown token', async () => {
    const res = await postJson('/ingest/events', { run: { externalId: 'x' }, events: [] }, bearer('ah_nope'));
    expect(res.status).toBe(401);
  });

  it('rejects a malformed body', async () => {
    const { token } = await seedAgent();
    const res = await postJson('/ingest/events', { events: [] }, bearer(token));
    expect(res.status).toBe(400);
  });

  it('creates the run on first sight and appends events', async () => {
    const { id, token } = await seedAgent();
    const res = await postJson(
      '/ingest/events',
      {
        run: { externalId: 'job-1', title: 'Importar evento' },
        events: [
          { type: 'stage', message: 'Coletando' },
          { type: 'error', message: 'Falhou', payload: { code: 42 } },
        ],
      },
      bearer(token),
    );
    expect(res.status).toBe(202);
    const body = (await res.json()) as { runId: string; control: { desiredState: string; cancel: boolean } };
    expect(body.control).toEqual({ desiredState: 'online', cancel: false });

    const run = await env.DB.prepare('SELECT * FROM runs WHERE id = ?').bind(body.runId).first<Record<string, unknown>>();
    expect(run).toMatchObject({ agent_id: id, external_id: 'job-1', title: 'Importar evento', status: 'running' });

    const { results } = await env.DB.prepare('SELECT type, level, payload FROM events WHERE run_id = ? ORDER BY id').bind(body.runId).all();
    expect(results).toEqual([
      { type: 'stage', level: 'info', payload: null },
      { type: 'error', level: 'error', payload: '{"code":42}' },
    ]);
  });

  it('reuses the run for the same externalId and accumulates usage', async () => {
    const { token } = await seedAgent();
    const send = (addUsage: object) =>
      postJson('/ingest/events', { run: { externalId: 'job-2', addUsage }, events: [{ type: 'model_call', message: 'claude' }] }, bearer(token));

    const a = (await (await send({ inputTokens: 100, outputTokens: 10, costUsd: 0.5 })).json()) as { runId: string };
    const b = (await (await send({ inputTokens: 50, outputTokens: 5, costUsd: 0.25 })).json()) as { runId: string };
    expect(b.runId).toBe(a.runId);

    const run = await env.DB.prepare('SELECT input_tokens, output_tokens, cost_usd FROM runs WHERE id = ?').bind(a.runId).first();
    expect(run).toEqual({ input_tokens: 150, output_tokens: 15, cost_usd: 0.75 });
  });

  it('closes the run on a terminal status and clears a pending cancel', async () => {
    const { token } = await seedAgent();
    const first = (await (await postJson('/ingest/events', { run: { externalId: 'job-3' }, events: [] }, bearer(token))).json()) as {
      runId: string;
    };
    await env.DB.prepare('UPDATE runs SET cancel_requested = 1 WHERE id = ?').bind(first.runId).run();

    await postJson(
      '/ingest/events',
      { run: { externalId: 'job-3', status: 'cancelled' }, events: [{ type: 'state', message: 'Cancelado' }] },
      bearer(token),
    );
    const run = await env.DB.prepare('SELECT status, ended_at, cancel_requested FROM runs WHERE id = ?')
      .bind(first.runId)
      .first<Record<string, number | string>>();
    expect(run?.status).toBe('cancelled');
    expect(run?.ended_at).toBeTypeOf('number');
    expect(run?.cancel_requested).toBe(0);
  });

  it('clamps event timestamps from the future', async () => {
    const { token } = await seedAgent();
    const future = Date.now() + 3_600_000;
    const { runId } = (await (
      await postJson('/ingest/events', { run: { externalId: 'job-4' }, events: [{ type: 'log', message: 'x', ts: future }] }, bearer(token))
    ).json()) as { runId: string };
    const ev = await env.DB.prepare('SELECT ts FROM events WHERE run_id = ?').bind(runId).first<{ ts: number }>();
    expect(ev!.ts).toBeLessThanOrEqual(Date.now());
  });
});

describe('run status is monotonic', () => {
  const statusOf = (runId: string) =>
    env.DB.prepare('SELECT status, ended_at FROM runs WHERE id = ?').bind(runId).first<{ status: string; ended_at: number | null }>();

  it('a late batch saying "running" does not reopen a finished run', async () => {
    const { token } = await seedAgent();
    const { runId } = (await (
      await postJson('/ingest/events', { run: { externalId: 'job-m1', status: 'done' }, events: [{ type: 'state', message: 'fim' }] }, bearer(token))
    ).json()) as { runId: string };

    const late = await postJson(
      '/ingest/events',
      { run: { externalId: 'job-m1', status: 'running' }, events: [{ type: 'log', message: 'atrasado' }] },
      bearer(token),
    );
    expect(late.status).toBe(202);
    const row = await statusOf(runId);
    expect(row?.status).toBe('done');
    expect(row?.ended_at).toBeTypeOf('number');
    // The late event is still recorded; only the status is protected.
    const { results } = await env.DB.prepare('SELECT message FROM events WHERE run_id = ?').bind(runId).all();
    expect(results.map((e) => e.message)).toContain('atrasado');
  });

  it('a terminal status is not overwritten by another terminal one', async () => {
    const { token } = await seedAgent();
    const { runId } = (await (
      await postJson('/ingest/events', { run: { externalId: 'job-m2', status: 'cancelled' }, events: [] }, bearer(token))
    ).json()) as { runId: string };
    await postJson('/ingest/events', { run: { externalId: 'job-m2', status: 'done' }, events: [] }, bearer(token));
    expect((await statusOf(runId))?.status).toBe('cancelled');
  });

  it('reopen explicitly brings a failed run back to running', async () => {
    const { token } = await seedAgent();
    const { runId } = (await (
      await postJson('/ingest/events', { run: { externalId: 'job-m3', status: 'failed' }, events: [] }, bearer(token))
    ).json()) as { runId: string };

    await postJson('/ingest/events', { run: { externalId: 'job-m3', reopen: true }, events: [{ type: 'state', message: 'Retomado' }] }, bearer(token));
    expect(await statusOf(runId)).toEqual({ status: 'running', ended_at: null });
  });

  it('concurrent batches for the same run end terminal, with one run row', async () => {
    const { id, token } = await seedAgent();
    await Promise.all([
      postJson('/ingest/events', { run: { externalId: 'job-m4', status: 'running' }, events: [{ type: 'log', message: 'a' }] }, bearer(token)),
      postJson('/ingest/events', { run: { externalId: 'job-m4', status: 'done' }, events: [{ type: 'log', message: 'b' }] }, bearer(token)),
      postJson('/ingest/events', { run: { externalId: 'job-m4', status: 'running' }, events: [{ type: 'log', message: 'c' }] }, bearer(token)),
    ]);
    const { results } = await env.DB.prepare(`SELECT status FROM runs WHERE agent_id = ? AND external_id = 'job-m4'`).bind(id).all();
    expect(results).toEqual([{ status: 'done' }]);
  });
});

describe('batch size', () => {
  it('accepts a full batch of 100 events, stored in order', async () => {
    const { token } = await seedAgent();
    const events = Array.from({ length: 100 }, (_, i) => ({ type: 'log', message: `e${i}`, payload: { i } }));
    const res = await postJson('/ingest/events', { run: { externalId: 'job-big' }, events }, bearer(token));
    expect(res.status).toBe(202);
    const { runId } = (await res.json()) as { runId: string };
    const { results } = await env.DB.prepare('SELECT message, payload FROM events WHERE run_id = ? ORDER BY id').bind(runId).all<{ message: string; payload: string }>();
    expect(results).toHaveLength(100);
    expect(results[0]).toEqual({ message: 'e0', payload: '{"i":0}' });
    expect(results[99].message).toBe('e99');
  });

  it('rejects 101 events', async () => {
    const { token } = await seedAgent();
    const events = Array.from({ length: 101 }, (_, i) => ({ type: 'log', message: `e${i}` }));
    expect((await postJson('/ingest/events', { run: { externalId: 'job-huge' }, events }, bearer(token))).status).toBe(400);
  });

  it('truncates an oversized payload on the way into D1', async () => {
    const { token } = await seedAgent();
    const { runId } = (await (
      await postJson('/ingest/events', { run: { externalId: 'job-fat' }, events: [{ type: 'log', message: 'grande', payload: { text: 'x'.repeat(40_000) } }] }, bearer(token))
    ).json()) as { runId: string };
    const row = await env.DB.prepare('SELECT payload FROM events WHERE run_id = ?').bind(runId).first<{ payload: string }>();
    expect(JSON.parse(row!.payload)._truncated).toBe(true);
  });
});

describe('agent bearer parsing', () => {
  it.each([['sem Bearer', 'ah_x'], ['vazio', ''], ['Bearer sem token', 'Bearer '], ['Basic', 'Basic dXNlcjpwYXNz']])('rejects %s', async (_label, header) => {
    const res = await postJson('/ingest/events', { run: { externalId: 'x' }, events: [] }, { Authorization: header });
    expect(res.status).toBe(401);
  });
});

describe('GET /ingest/control', () => {
  it('lists the runs flagged for cancellation', async () => {
    const { id, token } = await seedAgent({ desired: 'off' });
    const { runId } = (await (await postJson('/ingest/events', { run: { externalId: 'job-9' }, events: [] }, bearer(token))).json()) as {
      runId: string;
    };
    await env.DB.prepare('UPDATE runs SET cancel_requested = 1 WHERE id = ? AND agent_id = ?').bind(runId, id).run();

    const res = await call('/ingest/control', { headers: bearer(token) });
    expect(await res.json()).toEqual({ desiredState: 'off', cancelExternalIds: ['job-9'] });
  });
});

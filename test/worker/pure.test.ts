import { describe, expect, it } from 'vitest';
import { encodePayload, MAX_PAYLOAD_CHARS } from '../../src/worker/ingest';
import { deriveStatus } from '../../src/worker/status';
import { dayRange, localDate, monthRange } from '../../src/worker/time';

describe('deriveStatus', () => {
  const base = { kind: 'runtime' as const, desiredState: 'online' as const, hasRunningRun: false, heartbeatTtlS: null, lastSeenAt: null };

  it('is offline when switched off, even mid-run', () => {
    expect(deriveStatus({ ...base, desiredState: 'off', hasRunningRun: true })).toBe('offline');
  });

  it('is working while a run is open, paused or not', () => {
    expect(deriveStatus({ ...base, hasRunningRun: true })).toBe('working');
    expect(deriveStatus({ ...base, desiredState: 'paused', hasRunningRun: true })).toBe('working');
  });

  it('is online when an on-demand runtime agent is idle', () => {
    expect(deriveStatus(base)).toBe('online');
  });

  it('is offline when an idle Claude Code subagent has nothing running', () => {
    expect(deriveStatus({ ...base, kind: 'claude-code' })).toBe('offline');
  });

  it('uses the heartbeat window for always-on agents', () => {
    const now = 1_000_000;
    expect(deriveStatus({ ...base, heartbeatTtlS: 60, lastSeenAt: now - 30_000 }, now)).toBe('online');
    expect(deriveStatus({ ...base, heartbeatTtlS: 60, lastSeenAt: now - 61_000 }, now)).toBe('offline');
    expect(deriveStatus({ ...base, heartbeatTtlS: 60, lastSeenAt: null }, now)).toBe('offline');
  });
});

describe('São Paulo day math', () => {
  it('cuts the day at local midnight, not UTC', () => {
    // 02:00 UTC on the 29th is still 23:00 on the 28th in São Paulo.
    expect(localDate(Date.parse('2026-09-29T02:00:00Z'))).toBe('2026-09-28');
    expect(localDate(Date.parse('2026-09-29T03:00:00Z'))).toBe('2026-09-29');
  });

  it('returns a 24h range starting at 03:00 UTC', () => {
    const [start, end] = dayRange('2026-09-28');
    expect(new Date(start).toISOString()).toBe('2026-09-28T03:00:00.000Z');
    expect(end - start).toBe(86_400_000);
  });

  it('spans the whole month, including December rollover', () => {
    const [start, end] = monthRange('2026-12');
    expect(new Date(start).toISOString()).toBe('2026-12-01T03:00:00.000Z');
    expect(new Date(end).toISOString()).toBe('2027-01-01T03:00:00.000Z');
  });

  it('rejects malformed input', () => {
    expect(() => dayRange('28/09/2026')).toThrow(RangeError);
    expect(() => monthRange('2026-9')).toThrow(RangeError);
  });
});

describe('encodePayload', () => {
  it('keeps small payloads verbatim and nulls absent ones', () => {
    expect(encodePayload({ a: 1 })).toBe('{"a":1}');
    expect(encodePayload(undefined)).toBeNull();
  });

  it('truncates oversized payloads into a readable preview', () => {
    const big = { text: 'x'.repeat(MAX_PAYLOAD_CHARS * 2) };
    const out = JSON.parse(encodePayload(big)!);
    expect(out._truncated).toBe(true);
    expect(out.size).toBeGreaterThan(MAX_PAYLOAD_CHARS);
    expect(out.preview).toHaveLength(MAX_PAYLOAD_CHARS);
  });
});

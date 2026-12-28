import { describe, expect, it } from 'vitest';
import { formatAgo, formatCost, formatDuration, formatLongDate, formatTokens, localDate } from './format';

describe('format', () => {
  it('keys days in São Paulo, not in the browser zone', () => {
    expect(localDate(Date.parse('2026-09-29T02:30:00Z'))).toBe('2026-09-28');
  });

  it('writes long dates in Portuguese', () => {
    expect(formatLongDate('2026-09-28')).toBe('segunda-feira, 28 de setembro');
  });

  it('scales durations', () => {
    expect(formatDuration(450)).toBe('450 ms');
    expect(formatDuration(42_000)).toBe('42s');
    expect(formatDuration(125_000)).toBe('2min 05s');
    expect(formatDuration(3_780_000)).toBe('1h 03min');
  });

  it('formats cost with a comma and hides dust', () => {
    expect(formatCost(0)).toBe('US$ 0');
    expect(formatCost(0.004)).toBe('< US$ 0,01');
    expect(formatCost(1.5)).toBe('US$ 1,50');
  });

  it('abbreviates tokens', () => {
    expect(formatTokens(999)).toBe('999');
    expect(formatTokens(12_345)).toBe('12,3k');
    expect(formatTokens(2_500_000)).toBe('2,5M');
  });

  it('says how long ago', () => {
    const now = 10_000_000;
    expect(formatAgo(now - 3_000, now)).toBe('agora');
    expect(formatAgo(now - 5 * 60_000, now)).toBe('há 5 min');
    expect(formatAgo(now - 3 * 3_600_000, now)).toBe('há 3 h');
  });
});

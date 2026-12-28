import type { StreamMessage, Usage } from './stream-to-events.ts';

/** USD per million tokens; the cache multipliers apply to the input price. */
export interface Price {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

const DEFAULT_CACHE_WRITE = 1.25;
const DEFAULT_CACHE_READ = 0.1;
/** Multiplier of a cache write with a 1h lifetime. */
const CACHE_WRITE_1H = 2;
const CACHE_READ_BY_MODEL: Record<string, number> = { 'claude-fable-5-1': 0.025, 'claude-opus-5-5': 0.05 };

export interface CacheStats {
  readTokens: number;
  createdTokens: number;
  /** cache_read / (cache_read + cache_creation + input); 0 when nothing was sent. */
  hitRate: number;
}

/**
 * Adds up what the API billed while a run streamed. The SDK's own total only
 * arrives with the result, and a run aborted from the hub never gets one: this
 * estimate is what the budget is charged then. Each API response counts once,
 * by id, at its model's price — cache writes at 1.25× input (2× for the 1h
 * kind), cache reads at the model's multiplier — and a model missing from the
 * table at the dearest price in it.
 */
export class UsageMeter {
  private readonly responses = new Map<string, { model: string; usage: Usage }>();

  constructor(private readonly prices: Record<string, Price>) {}

  push(msg: StreamMessage): void {
    const m = msg.message;
    if (msg.type !== 'assistant' || !m?.id || !m.usage) return;
    // A response streams as several messages with the same id; the last one carries the final counts.
    this.responses.set(m.id, { model: m.model ?? '', usage: m.usage });
  }

  estimateUsd(): number {
    const dearest = Object.entries(this.prices).reduce<string>(
      (top, [model, p]) => (p.input > (this.prices[top]?.input ?? -1) ? model : top),
      '',
    );
    let usd = 0;
    for (const { model, usage } of this.responses.values()) {
      const key = model in this.prices ? model : dearest;
      const price = this.prices[key] ?? { input: 0, output: 0 };
      const readRate = price.cacheRead ?? CACHE_READ_BY_MODEL[key] ?? DEFAULT_CACHE_READ;
      const writeRate = price.cacheWrite ?? DEFAULT_CACHE_WRITE;
      const created = usage.cache_creation_input_tokens ?? 0;
      const oneHour = Math.min(created, usage.cache_creation?.ephemeral_1h_input_tokens ?? 0);
      const input =
        (usage.input_tokens ?? 0) +
        writeRate * (created - oneHour) +
        CACHE_WRITE_1H * oneHour +
        readRate * (usage.cache_read_input_tokens ?? 0);
      usd += (input * price.input + (usage.output_tokens ?? 0) * price.output) / 1_000_000;
    }
    return usd;
  }

  cacheStats(): CacheStats {
    let readTokens = 0;
    let createdTokens = 0;
    let input = 0;
    for (const { usage } of this.responses.values()) {
      readTokens += usage.cache_read_input_tokens ?? 0;
      createdTokens += usage.cache_creation_input_tokens ?? 0;
      input += usage.input_tokens ?? 0;
    }
    const total = readTokens + createdTokens + input;
    return { readTokens, createdTokens, hitRate: total ? readTokens / total : 0 };
  }
}

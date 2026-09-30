import type { StreamMessage, Usage } from './stream-to-events.ts';

/** USD per million tokens. */
export interface Price {
  input: number;
  output: number;
}

/**
 * Adds up what the API billed while a run streamed. The SDK's own total only
 * arrives with the result, and a run aborted from the hub never gets one: this
 * estimate is what the budget is charged then. Each API response counts once,
 * by id, at its model's price — cache writes at 1.25× input, cache reads at
 * 0.1× — and a model missing from the table at the dearest price in it.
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
    const fallback = Object.values(this.prices).reduce((top, p) => (p.input > top.input ? p : top), { input: 0, output: 0 });
    let usd = 0;
    for (const { model, usage } of this.responses.values()) {
      const price = this.prices[model] ?? fallback;
      const input =
        (usage.input_tokens ?? 0) + 1.25 * (usage.cache_creation_input_tokens ?? 0) + 0.1 * (usage.cache_read_input_tokens ?? 0);
      usd += (input * price.input + (usage.output_tokens ?? 0) * price.output) / 1_000_000;
    }
    return usd;
  }
}

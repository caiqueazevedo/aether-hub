import Anthropic from '@anthropic-ai/sdk';

export type ApiCheck = { ok: true } | { ok: false; reason: string };

/**
 * One tiny real request: the only way to know the key is accepted *and* the
 * account has credit before a task starts. `count_tokens` would validate the
 * key for free but says nothing about credit, which is what failed the first
 * real run.
 */
export async function checkApi(apiKey: string, model: string): Promise<ApiCheck> {
  const client = new Anthropic({ apiKey, maxRetries: 0, timeout: 30_000 });
  try {
    await client.messages.create({ model, max_tokens: 16, messages: [{ role: 'user', content: 'ping' }] });
    return { ok: true };
  } catch (err) {
    if (err instanceof Anthropic.APIError) return { ok: false, reason: `HTTP ${err.status ?? '?'}: ${err.message.slice(0, 200)}` };
    return { ok: false, reason: (err as Error).message };
  }
}

import { readFile } from 'node:fs/promises';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';

export function createAi(config, log) {
  const setting = config.ai.enabled;
  const hasCredentials = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE);
  const enabled = setting === true || (setting === 'auto' && hasCredentials);
  if (!enabled) {
    return { enabled: false, reason: setting === false ? 'IA desativada na configuração.' : 'Sem credenciais da API da Anthropic (ANTHROPIC_API_KEY ou ant auth login).' };
  }
  const client = new Anthropic();
  return {
    enabled: true,
    async structured({ system, content, schema, maxTokens = 16000 }) {
      try {
        const response = await client.beta.messages.parse({
          model: config.ai.model,
          max_tokens: maxTokens,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          output_config: { effort: 'medium', format: betaZodOutputFormat(schema) },
          system,
          messages: [{ role: 'user', content }]
        });
        if (response.stop_reason === 'refusal') {
          log('  IA recusou a análise; usando só heurísticas.');
          return null;
        }
        return response.parsed_output ?? null;
      } catch (error) {
        if (error instanceof Anthropic.AuthenticationError) log('  IA: credencial inválida; usando só heurísticas.');
        else if (error instanceof Anthropic.RateLimitError) log('  IA: limite de uso atingido; usando só heurísticas.');
        else if (error instanceof Anthropic.APIError) log(`  IA: erro ${error.status}; usando só heurísticas.`);
        else log(`  IA: ${error.message}; usando só heurísticas.`);
        return null;
      }
    }
  };
}

export async function imageBlock(file) {
  const data = (await readFile(file)).toString('base64');
  return { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } };
}

import { defineConfig } from './src/config.ts';

export default defineConfig({
  hub: { url: 'http://localhost:5178', agentSlug: 'team', segment: 'aetherius' },
  apiKeyEnv: 'AGENT_TEAM_ANTHROPIC_API_KEY',
  budget: { perTaskUsd: 10, perDayUsd: 40 },
  maxIterations: 3,
  maxTurns: { planner: 40, dev: 150, reviewer: 60, supervisor: 3 },
  models: {
    fable: 'claude-fable-5-1',
    opus: 'claude-opus-5-5',
    sonnet: 'claude-sonnet-5-5',
  },
  projects: {
    'agent-hub': {
      repo: 'G:/agent-hub',
      base: 'master',
      setup: ['pnpm install --frozen-lockfile'],
      verify: ['typecheck', 'test'],
    },
  },
  bash: {
    allow: [
      '^pnpm (install|test|lint|typecheck|build)( |$)',
      '^pnpm (run [\\w:-]+|exec (vitest|tsc|eslint))( |$)',
      '^pnpm vitest( |$)',
      '^npx (vitest|tsc|eslint)( |$)',
      '^git (status|diff|log|show|add|commit|branch --show-current|rev-parse|ls-files)( |$)',
      '^(ls|pwd|wc|head|tail|cat|grep|rg|find|echo|sort|uniq)( |$)',
      '^node --version$',
      '^graphify (query|affected|path|explain)( |$)',
    ],
    deny: [
      '\\bgit (push|pull|fetch|reset|clean|rebase|merge|checkout|switch|stash|worktree|remote|config)\\b',
      '--no-verify',
      '\\brm\\b',
      '\\b(curl|wget|Invoke-WebRequest|iwr)\\b',
      '\\.env',
      '\\b(wrangler|supabase|gh|vercel|firebase|eas|npm publish|pnpm publish)\\b',
      '\\b(sudo|chmod|chown)\\b',
    ],
  },
  timeouts: { setupMs: 600_000, commandMs: 900_000, graphMs: 300_000 },
});

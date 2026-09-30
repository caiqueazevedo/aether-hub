import { defineConfig } from './src/config.ts';

export default defineConfig({
  hub: { url: 'http://localhost:5178', agentSlug: 'team', segment: 'aetherius' },
  apiKeyEnv: 'AGENT_TEAM_ANTHROPIC_API_KEY',
  budget: { perTaskUsd: 10, perDayUsd: 40, perRequestUsd: 2 },
  refineRounds: 3,
  maxIterations: 3,
  maxTurns: { techLead: 40, implement: 150, review: 60, tasks: 15, documentation: 40 },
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
      areas: {
        'front-end': ['src/web/**', 'index.html', 'public/**'],
        'back-end': ['src/worker/**', 'src/shared/**', 'migrations/**', 'test/worker/**', 'scripts/**'],
        cloud: ['wrangler.jsonc', 'vite.config.ts', 'vitest.config.ts', 'tsconfig*.json', '.github/**', '.graphifyignore'],
      },
      shared: ['package.json', 'pnpm-lock.yaml'],
      workspace: 'G:/ai-workspace/content/projetos/agent-hub',
      stack: 'node-ts',
      preview: { command: 'pnpm exec vite --port {port} --strictPort' },
    },
  },
  bash: {
    allow: [
      '^pnpm (install|test|lint|typecheck|build)( |$)',
      // Scripts by name only; their bodies are judged against the deny list too.
      '^pnpm (run (test|lint|typecheck|build|format)|exec (vitest|tsc|eslint))( |$)',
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
      '\\b(pnpm|npm|yarn)\\s+(run\\s+)?deploy\\b',
      // find reads; with these it writes, deletes or runs anything.
      '\\bfind\\b[^|;&]*\\s-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)\\b',
      '\\b(sudo|chmod|chown)\\b',
    ],
  },
  timeouts: { setupMs: 600_000, commandMs: 900_000, graphMs: 300_000 },
});

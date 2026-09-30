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
    // The team working on its own orchestrator. The running one is always the
    // develop checkout: what the team changes arrives only through a PR.
    'agent-team': {
      repo: 'G:/agent-team',
      base: 'develop',
      setup: ['pnpm install --frozen-lockfile'],
      verify: ['lint', 'typecheck', 'test'],
      areas: {
        'front-end': [],
        'back-end': ['src/**', 'test/**', 'team.config.ts'],
        cloud: ['tsconfig.json', 'vitest.config.ts', 'eslint.config.js', '.github/**'],
      },
      shared: ['package.json', 'pnpm-lock.yaml'],
      // The team's task docs live with the hub's, under projetos/agent-hub/equipe.
      workspace: 'G:/ai-workspace/content/projetos/agent-hub',
      stack: 'node-ts',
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
      // find reads; with these it writes, deletes or runs anything. Judged per command, so across quoted `;` too.
      '\\bfind\\b[\\s\\S]*\\s-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)\\b',
      // Allowed readers that run another program; sort takes any unique prefix of --compress-program.
      '\\brg\\b[\\s\\S]*\\s--pre\\b',
      '\\bsort\\b[\\s\\S]*\\s--com',
      // Skipping the commit hook in its other spellings: -n, in a cluster (-nm), or a prefix git accepts (--no-veri).
      '\\bgit\\s+commit\\b[\\s\\S]*\\s(-[A-Za-z]*n[A-Za-z]*|--no-veri[a-z]*)(\\s|=|$)',
      '\\b(sudo|chmod|chown)\\b',
    ],
  },
  timeouts: { setupMs: 600_000, commandMs: 900_000, graphMs: 300_000 },
});

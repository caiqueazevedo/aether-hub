// Connects a repo's Claude Code subagents to the hub.
//
//   node scripts/connect-claude-code.mjs --repo G:/aetherion-os/external-apps/questlog --project questlog --segment pogo
//
// Registers a collector for the project and writes HTTP hooks into the repo's
// .claude/settings.local.json — local-only (gitignored), so the token stays
// off git. Re-running replaces the hub hooks it wrote before and keeps the rest.
// Hooks in a repo only load when the Claude Code session is opened in that repo.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({
  options: {
    repo: { type: 'string' },
    project: { type: 'string' },
    slug: { type: 'string' },
    /** Subagents this collector creates are born in this hub segment. */
    segment: { type: 'string' },
    hub: { type: 'string', default: process.env.HUB_URL ?? 'http://localhost:5178' },
  },
});
if (!args.repo || !args.project) {
  console.error('Uso: node scripts/connect-claude-code.mjs --repo <caminho do repo> --project <nome> [--segment <slug>] [--slug cc-<nome>] [--hub URL]');
  process.exit(1);
}

const HOOK_URL = `${args.hub}/hooks/claude-code`;
const slug = args.slug ?? `cc-${args.project.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

const res = await fetch(`${args.hub}/api/collectors`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ slug, project: args.project, segment: args.segment }),
}).catch(() => null);
if (!res) {
  console.error(`O hub nao respondeu em ${args.hub}. Rode \`pnpm dev\` antes.`);
  process.exit(1);
}
if (res.status === 409) {
  console.error(`O coletor ${slug} ja existe e o token dele so e mostrado uma vez. Use --slug com outro nome.`);
  process.exit(1);
}
if (!res.ok) {
  console.error(`Registro falhou: ${res.status} ${await res.text()}`);
  process.exit(1);
}
const { token } = await res.json();

// Claude Code waits for each HTTP hook; a short timeout keeps a slow hub from
// stalling tools. A hub that is down is a connection failure, which Claude Code
// treats as non-blocking.
const hook = {
  type: 'http',
  url: HOOK_URL,
  timeout: 5,
  // Literal token rather than $ENV interpolation: this file is local-only, and
  // a literal cannot silently resolve to an empty string.
  headers: { Authorization: `Bearer ${token}` },
};

const HOOKS = {
  // Main session launching a subagent: carries the task description.
  PreToolUse: [{ matcher: 'Agent|Task', hooks: [hook] }],
  SubagentStart: [{ hooks: [hook] }],
  PostToolUse: [{ hooks: [hook] }],
  PostToolUseFailure: [{ hooks: [hook] }],
  SubagentStop: [{ hooks: [hook] }],
};

const dir = join(args.repo, '.claude');
const file = join(dir, 'settings.local.json');
let settings = {};
try {
  settings = JSON.parse(await readFile(file, 'utf8'));
} catch (err) {
  if (err.code !== 'ENOENT') throw new Error(`${file} existe mas nao e JSON valido; corrija antes de rodar.`);
}

const isHubHook = (h) => typeof h?.url === 'string' && h.url.endsWith('/hooks/claude-code');
settings.hooks ??= {};
for (const [event, groups] of Object.entries(HOOKS)) {
  const kept = (settings.hooks[event] ?? [])
    .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isHubHook(h)) }))
    .filter((g) => g.hooks.length > 0);
  settings.hooks[event] = [...kept, ...groups];
}

await mkdir(dir, { recursive: true });
await writeFile(file, `${JSON.stringify(settings, null, 2)}\n`);
console.log(`Coletor ${slug} registrado para o projeto ${args.project}.`);
console.log(`Hooks gravados em ${file}.`);
console.log('Abra uma sessao do Claude Code dentro desse repo para os hooks carregarem.');

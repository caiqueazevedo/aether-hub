import { z } from 'zod';
import { sha256Hex } from './auth';
import type { AgentRow, CollectorRow } from './env';
import type { IngestInput } from './ingest';

// Translates Claude Code hook payloads (https://code.claude.com/docs/en/hooks)
// into hub runs: one run per subagent invocation, keyed by its agent_id.

export const HookPayload = z
  .object({
    hook_event_name: z.string(),
    session_id: z.string().default(''),
    cwd: z.string().optional(),
    agent_id: z.string().optional(),
    agent_type: z.string().optional(),
    tool_name: z.string().optional(),
    tool_input: z.record(z.string(), z.unknown()).optional(),
    tool_response: z.unknown().optional(),
    error: z.unknown().optional(),
    last_assistant_message: z.string().optional(),
  })
  .loose();

export type HookPayload = z.infer<typeof HookPayload>;

export type HookAction =
  | { kind: 'ignore' }
  | { kind: 'pending'; sessionId: string; agentType: string; description: string }
  | { kind: 'ingest'; agentType: string; sessionId: string; claimTitle: boolean; input: IngestInput };

/** The tool that launches a subagent; older Claude Code versions called it Task. */
const AGENT_TOOLS = new Set(['Agent', 'Task']);

const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/**
 * A path as the timeline should show it: relative to the project when it is
 * inside it, otherwise its last segments — full Windows paths are just noise.
 */
function shortPath(path: unknown, cwd?: string): string {
  if (typeof path !== 'string') return '';
  const norm = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '');
  const p = norm(path);
  if (cwd) {
    const root = norm(cwd);
    if (p.toLowerCase().startsWith(`${root.toLowerCase()}/`)) return p.slice(root.length + 1);
  }
  return p.split('/').filter(Boolean).slice(-3).join('/');
}

/** "Read src/data/variations.ts", "Grep pm0025.*shiny", "Bash Run test suite". */
export function describeTool(tool: string, input: Record<string, unknown> = {}, cwd?: string): string {
  const str = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '');
  let detail = '';
  switch (tool) {
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      detail = shortPath(input.file_path ?? input.notebook_path, cwd);
      break;
    case 'Grep':
      detail = [str('pattern'), shortPath(input.path, cwd)].filter(Boolean).join(' em ');
      break;
    case 'Glob':
      detail = str('pattern');
      break;
    case 'Bash':
    case 'PowerShell':
      detail = str('description') || str('command');
      break;
    case 'WebFetch':
      detail = str('url');
      break;
    case 'WebSearch':
      detail = str('query');
      break;
    default:
      if (tool.startsWith('mcp__')) return tool.split('__').slice(1).join(' · ');
  }
  return oneLine(detail ? `${tool} ${detail}` : tool, 200);
}

function errorText(p: HookPayload): string {
  const raw = p.error ?? p.tool_response;
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object' && 'error' in raw && typeof raw.error === 'string') return raw.error;
  return 'erro sem detalhe';
}

export function mapHook(p: HookPayload): HookAction {
  const event = p.hook_event_name;

  // Main session launching a subagent: remember the task for its SubagentStart.
  if (event === 'PreToolUse' && !p.agent_id && p.tool_name && AGENT_TOOLS.has(p.tool_name)) {
    const input = p.tool_input ?? {};
    const agentType = typeof input.subagent_type === 'string' && input.subagent_type ? input.subagent_type : 'general-purpose';
    const description =
      (typeof input.description === 'string' && input.description) || (typeof input.prompt === 'string' ? input.prompt : '');
    if (!description) return { kind: 'ignore' };
    return { kind: 'pending', sessionId: p.session_id, agentType, description: oneLine(description, 300) };
  }

  // Everything else is only about subagents; the main session is not an agent here.
  if (!p.agent_id || !p.agent_type) return { kind: 'ignore' };
  const base = { agentType: p.agent_type, sessionId: p.session_id };
  const run = { externalId: p.agent_id };

  switch (event) {
    case 'SubagentStart':
      return {
        kind: 'ingest',
        ...base,
        claimTitle: true,
        input: { run: { ...run, status: 'running' }, events: [{ type: 'state', message: 'Subagente iniciado', payload: { session_id: p.session_id, cwd: p.cwd } }] },
      };
    case 'PostToolUse':
      return {
        kind: 'ingest',
        ...base,
        claimTitle: false,
        input: {
          run,
          events: [
            {
              type: 'tool_call',
              message: describeTool(p.tool_name ?? 'ferramenta', p.tool_input, p.cwd),
              payload: { tool_name: p.tool_name, tool_input: p.tool_input, tool_response: p.tool_response },
            },
          ],
        },
      };
    case 'PostToolUseFailure':
      return {
        kind: 'ingest',
        ...base,
        claimTitle: false,
        input: {
          run,
          events: [
            {
              type: 'error',
              message: oneLine(`${describeTool(p.tool_name ?? 'ferramenta', p.tool_input, p.cwd)} falhou: ${errorText(p)}`, 500),
              payload: { tool_name: p.tool_name, tool_input: p.tool_input, error: p.error ?? p.tool_response },
            },
          ],
        },
      };
    case 'SubagentStop': {
      const last = p.last_assistant_message?.trim() ?? '';
      return {
        kind: 'ingest',
        ...base,
        claimTitle: false,
        input: {
          run: { ...run, status: 'done', ...(last ? { summary: oneLine(last, 300) } : {}) },
          events: [
            ...(last ? [{ type: 'message' as const, message: oneLine(last, 2000), payload: { text: last } }] : []),
            { type: 'state', message: 'Subagente terminou' },
          ],
        },
      };
    }
    default:
      return { kind: 'ignore' };
  }
}

export function agentSlug(agentType: string, project: string): string {
  const clean = (s: string) =>
    s
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
  return `${clean(agentType)}-${clean(project)}`.slice(0, 80);
}

/** How long a project's main session reads as online after its last hook. */
export const SESSION_TTL_S = 900;

/**
 * The project's main Claude Code session as a hub agent: the one that launches
 * the subagents, so the segment graph hangs them below it and shows it talking
 * to them. Created on the collector's first hook; it adopts the project's
 * subagents that have no superior yet, once, so a later choice in the hub stands.
 */
export async function ensureSession(db: D1Database, collector: CollectorRow, now = Date.now()): Promise<AgentRow | null> {
  const slug = agentSlug('claude-code', collector.project);
  const created = await db
    .prepare(
      `INSERT INTO agents (id, slug, name, kind, project, description, controllable, heartbeat_ttl_s, token_hash, segment_id, icon, last_seen_at, created_at, updated_at)
       VALUES (?, ?, ?, 'claude-code', ?, ?, 0, ?, ?, ?, 'terminal', ?, ?, ?)
       ON CONFLICT (slug) DO NOTHING
       RETURNING *`,
    )
    .bind(
      crypto.randomUUID(),
      slug,
      `Claude Code · ${collector.project}`,
      collector.project,
      `Sessão principal do Claude Code no projeto ${collector.project}: lança os subagentes. Registrada pelo coletor ${collector.slug}.`,
      SESSION_TTL_S,
      await sha256Hex(crypto.randomUUID()),
      collector.segment_id ?? null,
      now,
      now,
      now,
    )
    .first<AgentRow>();
  if (created) {
    await db
      .prepare(`UPDATE agents SET parent_slug = ? WHERE kind = 'claude-code' AND project = ? AND parent_slug IS NULL AND slug <> ?`)
      .bind(slug, collector.project, slug)
      .run();
    return created;
  }
  const row = await db.prepare('UPDATE agents SET last_seen_at = ? WHERE slug = ? AND archived_at IS NULL RETURNING *').bind(now, slug).first<AgentRow>();
  if (row) return row;
  // Removed in the hub: its hooks are dropped instead of bringing it back.
  if (await db.prepare('SELECT 1 FROM agents WHERE slug = ? AND archived_at IS NOT NULL').bind(slug).first()) return null;
  throw new Error(`Agente ${slug} sumiu entre o INSERT e o UPDATE`);
}

/**
 * The hub agent behind a subagent type, created on first sight. It is
 * watch-only and gets a token nobody holds: it reports through the collector.
 * Null once it was removed in the hub.
 */
export async function ensureSubagent(
  db: D1Database,
  agentType: string,
  project: string,
  collectorSlug: string,
  segmentId: string | null = null,
  /** The main session it is born below. */
  parentSlug: string | null = null,
): Promise<AgentRow | null> {
  const slug = agentSlug(agentType, project);
  const now = Date.now();
  const created = await db
    .prepare(
      `INSERT INTO agents (id, slug, name, kind, project, description, controllable, token_hash, segment_id, parent_slug, created_at, updated_at)
       VALUES (?, ?, ?, 'claude-code', ?, ?, 0, ?, ?, ?, ?, ?)
       ON CONFLICT (slug) DO NOTHING
       RETURNING *`,
    )
    .bind(
      crypto.randomUUID(),
      slug,
      agentType,
      project,
      `Subagente do Claude Code, registrado pelo coletor ${collectorSlug}.`,
      await sha256Hex(crypto.randomUUID()),
      // Born where the collector points; moving it later is the Caique's call, not the collector's.
      segmentId,
      parentSlug,
      now,
      now,
    )
    .first<AgentRow>();
  if (created) return created;
  const existing = await db.prepare('SELECT * FROM agents WHERE slug = ?').bind(slug).first<AgentRow>();
  if (!existing) throw new Error(`Agente ${slug} sumiu entre o INSERT e o SELECT`);
  // Removed in the hub: null, so the hook is dropped.
  return existing.archived_at == null ? existing : null;
}

export function rememberTask(db: D1Database, sessionId: string, agentType: string, description: string) {
  return db
    .prepare('INSERT INTO cc_pending_tasks (session_id, agent_type, description, created_at) VALUES (?, ?, ?, ?)')
    .bind(sessionId, agentType, description, Date.now())
    .run();
}

/** Takes the oldest task waiting for this session and agent type, if any. */
export async function claimTask(db: D1Database, sessionId: string, agentType: string): Promise<string | null> {
  const row = await db
    .prepare(
      `DELETE FROM cc_pending_tasks
        WHERE id = (SELECT id FROM cc_pending_tasks WHERE session_id = ? AND agent_type = ? ORDER BY id LIMIT 1)
        RETURNING description`,
    )
    .bind(sessionId, agentType)
    .first<{ description: string }>();
  return row?.description ?? null;
}

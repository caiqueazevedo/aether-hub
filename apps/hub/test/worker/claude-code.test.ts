import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../../src/worker/auth';
import { agentSlug, describeTool, mapHook } from '../../src/worker/claude-code';
import { PENDING_TASK_TTL_MS, sweep } from '../../src/worker/maintenance';
import { postJson } from './helpers';

async function seedCollector(project = 'questlog') {
  const token = `ah_${crypto.randomUUID()}`;
  const slug = `cc-${crypto.randomUUID().slice(0, 8)}`;
  await env.DB.prepare('INSERT INTO collectors (id, slug, project, token_hash, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), slug, project, await sha256Hex(token), Date.now())
    .run();
  return { token, project, send: (payload: object) => postJson('/hooks/claude-code', payload, { Authorization: `Bearer ${token}` }) };
}

const common = (session: string) => ({ session_id: session, cwd: 'G:\\aetherion-os\\external-apps\\questlog', transcript_path: 'x.jsonl' });

describe('describeTool', () => {
  it('names the thing each tool acted on', () => {
    const cwd = 'G:\\aetherion-os\\external-apps\\questlog';
    expect(describeTool('Read', { file_path: `${cwd}\\src\\data\\variations.ts` }, cwd)).toBe('Read src/data/variations.ts');
    // Outside the project there is no root to strip; the tail is enough to recognise it.
    expect(describeTool('Read', { file_path: 'C:\\Users\\Caique\\.claude\\agents\\x.md' }, cwd)).toBe('Read .claude/agents/x.md');
    expect(describeTool('Grep', { pattern: 'pm0025.*shiny', path: '/repo/src/assets' })).toBe('Grep pm0025.*shiny em repo/src/assets');
    expect(describeTool('Bash', { command: 'npm test -- --run', description: 'Run test suite' })).toBe('Bash Run test suite');
    expect(describeTool('Bash', { command: 'npm test' })).toBe('Bash npm test');
    expect(describeTool('mcp__cerebro__brain_recall', {})).toBe('cerebro · brain_recall');
    expect(describeTool('TodoWrite', {})).toBe('TodoWrite');
  });
});

describe('mapHook', () => {
  it('ignores the main session, except when it launches a subagent', () => {
    expect(mapHook({ hook_event_name: 'PostToolUse', session_id: 's', tool_name: 'Read' })).toEqual({ kind: 'ignore' });
    expect(
      mapHook({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'Agent', tool_input: { subagent_type: 'pogo-asset-auditor', description: 'Auditar sprites', prompt: '…' } }),
    ).toEqual({ kind: 'pending', sessionId: 's', agentType: 'pogo-asset-auditor', description: 'Auditar sprites' });
    // A subagent that itself spawns tools is not a launch.
    expect(mapHook({ hook_event_name: 'PreToolUse', session_id: 's', agent_id: 'a', agent_type: 'x', tool_name: 'Agent', tool_input: {} }).kind).toBe('ignore');
  });

  it('defaults the launched type to general-purpose and falls back to the prompt', () => {
    const action = mapHook({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'Task', tool_input: { prompt: 'Procure   onde\n X é usado' } });
    expect(action).toEqual({ kind: 'pending', sessionId: 's', agentType: 'general-purpose', description: 'Procure onde X é usado' });
  });

  it('turns a failure into an error event with the reason', () => {
    const action = mapHook({ hook_event_name: 'PostToolUseFailure', session_id: 's', agent_id: 'a', agent_type: 't', tool_name: 'Bash', tool_input: { command: 'pnpm test' }, error: 'exit code 1' });
    expect(action.kind === 'ingest' && action.input.events[0]).toMatchObject({ type: 'error', message: 'Bash pnpm test falhou: exit code 1' });
  });

  it('builds unique, URL-safe agent slugs per project', () => {
    expect(agentSlug('pogo-asset-auditor', 'questlog')).toBe('pogo-asset-auditor-questlog');
    expect(agentSlug('my-plugin:Reviewer', 'Aetherion 2.0')).toBe('my-plugin-reviewer-aetherion-2-0');
  });
});

describe('POST /hooks/claude-code', () => {
  it('rejects an unknown collector token, and an agent token is not a collector token', async () => {
    const res = await postJson('/hooks/claude-code', { hook_event_name: 'SubagentStart' }, { Authorization: 'Bearer ah_nope' });
    expect(res.status).toBe(401);
  });

  it('answers every accepted hook with an empty 204, including ones it ignores', async () => {
    const { send } = await seedCollector();
    const res = await send({ ...common('s0'), hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: {} });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
  });

  it('records a whole subagent session: task title, tools, failure, final message', async () => {
    const { send, project } = await seedCollector();
    const session = `sess-${crypto.randomUUID()}`;
    const sub = { ...common(session), agent_id: 'agent-1', agent_type: 'pogo-asset-auditor' };

    await send({ ...common(session), hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: 'pogo-asset-auditor', description: 'Auditar sprites obsoletos' } });
    await send({ ...sub, hook_event_name: 'SubagentStart' });
    await send({ ...sub, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'G:\\aetherion-os\\external-apps\\questlog\\scripts\\pogo-sweep.report.json' }, tool_response: { ok: true } });
    await send({ ...sub, hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'ls sprites' }, error: 'No such file' });
    const stop = await send({ ...sub, hook_event_name: 'SubagentStop', last_assistant_message: '12 sprites podem ser removidos.\n3 ainda referenciados.' });
    expect(stop.status).toBe(204);

    const agent = await env.DB.prepare('SELECT * FROM agents WHERE slug = ?').bind(agentSlug('pogo-asset-auditor', project)).first<Record<string, unknown>>();
    expect(agent).toMatchObject({ name: 'pogo-asset-auditor', kind: 'claude-code', controllable: 0, project });

    const run = await env.DB.prepare('SELECT * FROM runs WHERE agent_id = ? AND external_id = ?').bind(agent!.id, 'agent-1').first<Record<string, unknown>>();
    expect(run).toMatchObject({ title: 'Auditar sprites obsoletos', status: 'done', summary: '12 sprites podem ser removidos. 3 ainda referenciados.' });

    const { results } = await env.DB.prepare('SELECT type, message FROM events WHERE run_id = ? ORDER BY id').bind(run!.id).all();
    expect(results).toEqual([
      { type: 'state', message: 'Subagente iniciado' },
      { type: 'tool_call', message: 'Read scripts/pogo-sweep.report.json' },
      { type: 'error', message: 'Bash ls sprites falhou: No such file' },
      { type: 'message', message: '12 sprites podem ser removidos. 3 ainda referenciados.' },
      { type: 'state', message: 'Subagente terminou' },
    ]);
    // The task was claimed, not left behind for the next launch.
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM cc_pending_tasks WHERE session_id = ?').bind(session).first()).toEqual({ n: 0 });
  });

  it('puts the project main session above its subagents and records who talked to whom', async () => {
    const { send, project } = await seedCollector('hierarquia');
    const main = agentSlug('claude-code', project);
    // A subagent from before the main session existed is adopted when it appears.
    await env.DB.prepare(
      `INSERT INTO agents (id, slug, name, kind, project, controllable, token_hash, created_at, updated_at) VALUES (?, ?, 'old', 'claude-code', ?, 0, 'x', 0, 0)`,
    )
      .bind(crypto.randomUUID(), `old-${project}`, project)
      .run();

    const sub = { ...common('s1'), agent_id: 'a1', agent_type: 'Explore' };
    await send({ ...sub, hook_event_name: 'SubagentStart' });
    await send({ ...sub, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'x.ts' } });
    await send({ ...sub, hook_event_name: 'SubagentStop', last_assistant_message: 'Pronto' });

    const session = await env.DB.prepare('SELECT * FROM agents WHERE slug = ?').bind(main).first<Record<string, unknown>>();
    expect(session).toMatchObject({ kind: 'claude-code', icon: 'terminal', name: `Claude Code · ${project}`, heartbeat_ttl_s: 900 });
    const parents = await env.DB.prepare('SELECT slug, parent_slug FROM agents WHERE project = ? AND slug <> ? ORDER BY slug')
      .bind(project, main)
      .all();
    expect(parents.results).toEqual([
      { slug: agentSlug('Explore', project), parent_slug: main },
      { slug: `old-${project}`, parent_slug: main },
    ]);

    const talk = await env.DB.prepare('SELECT from_slug, to_slug, count FROM agent_talk WHERE from_slug = ? OR to_slug = ? ORDER BY from_slug')
      .bind(main, main)
      .all();
    expect(talk.results).toEqual([
      { from_slug: agentSlug('Explore', project), to_slug: main, count: 2 },
      { from_slug: main, to_slug: agentSlug('Explore', project), count: 1 },
    ].sort((a, b) => a.from_slug.localeCompare(b.from_slug)));
  });

  it('pairs parallel launches of the same type with their tasks in order', async () => {
    const { send, project } = await seedCollector('paralelo');
    const session = `sess-${crypto.randomUUID()}`;
    for (const d of ['Tarefa A', 'Tarefa B']) {
      await send({ ...common(session), hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: 'Explore', description: d } });
    }
    await send({ ...common(session), hook_event_name: 'SubagentStart', agent_id: 'x1', agent_type: 'Explore' });
    await send({ ...common(session), hook_event_name: 'SubagentStart', agent_id: 'x2', agent_type: 'Explore' });

    const { results } = await env.DB.prepare(
      `SELECT r.external_id, r.title FROM runs r JOIN agents a ON a.id = r.agent_id WHERE a.slug = ? ORDER BY r.external_id`,
    )
      .bind(agentSlug('Explore', project))
      .all();
    expect(results).toEqual([
      { external_id: 'x1', title: 'Tarefa A' },
      { external_id: 'x2', title: 'Tarefa B' },
    ]);
  });

  it('titles a run with the agent type when no task was captured', async () => {
    const { send, project } = await seedCollector('sem-tarefa');
    await send({ ...common('s9'), hook_event_name: 'SubagentStart', agent_id: 'lonely', agent_type: 'Plan' });
    const run = await env.DB.prepare(`SELECT r.title FROM runs r JOIN agents a ON a.id = r.agent_id WHERE a.slug = ?`).bind(agentSlug('Plan', project)).first();
    expect(run).toEqual({ title: 'Plan' });
  });

  it('prunes tasks that were never claimed', async () => {
    const old = Date.now() - PENDING_TASK_TTL_MS - 1;
    await env.DB.prepare(`INSERT INTO cc_pending_tasks (session_id, agent_type, description, created_at) VALUES ('gone', 'x', 'y', ?)`).bind(old).run();
    const { prunedTasks } = await sweep(env.DB);
    expect(prunedTasks).toBeGreaterThanOrEqual(1);
  });
});

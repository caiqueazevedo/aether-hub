import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBuffer, describeTool, toEvents } from '../src/agents/stream-to-events.ts';
import { agentEnv } from '../src/agents/runner.ts';
import { Budget, localDay } from '../src/infra/budget.ts';
import { exec, tail } from '../src/infra/exec.ts';
import { slugify } from '../src/infra/git.ts';
import { HttpHub, MAX_BATCH } from '../src/infra/hub.ts';
import { symbolsIn, gatherContext } from '../src/pipeline/context.ts';
import { failureReport, verify } from '../src/pipeline/verifier.ts';
import { listTasks, nextTask, nextTaskId, parseTask, serializeTask } from '../src/tasks/task-file.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'team-test-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const ok = (stdout = '') => Promise.resolve({ code: 0, stdout, stderr: '', timedOut: false, durationMs: 5 });
const fail = (stdout = 'boom') => Promise.resolve({ code: 1, stdout, stderr: '', timedOut: false, durationMs: 5 });

describe('task files', () => {
  const text = `---\nid: T-007\ntitle: Mostrar custo\nproject: agent-hub\ncomplexity: 2\n---\n\nFaça \`AgentView\` mostrar o custo.\n`;

  it('parses frontmatter with defaults and keeps the brief', () => {
    const t = parseTask('x.md', text);
    expect(t.meta).toMatchObject({ id: 'T-007', complexity: 2, priority: 3, status: 'backlog', branch: null, cost_usd: 0 });
    expect(t.brief).toBe('Faça `AgentView` mostrar o custo.');
    expect(parseTask('x.md', serializeTask(t))).toEqual(t);
  });

  it('resumes an in-progress task before picking from the backlog by priority', () => {
    for (const [id, priority, status] of [['T-001', 3, 'backlog'], ['T-002', 1, 'backlog'], ['T-003', 1, 'done']] as const) {
      writeFileSync(join(dir, `${id}.md`), `---\nid: ${id}\ntitle: tarefa ${id}\nproject: p\npriority: ${priority}\nstatus: ${status}\n---\nx`);
    }
    const tasks = listTasks(dir);
    expect(nextTask(tasks)?.meta.id).toBe('T-002');
    expect(nextTaskId(tasks)).toBe('T-004');
    writeFileSync(join(dir, 'T-004.md'), `---\nid: T-004\ntitle: em curso\nproject: p\nstatus: in_progress\n---\nx`);
    expect(nextTask(listTasks(dir))?.meta.id).toBe('T-004');
  });

  it('rejects a file without frontmatter or with a bad id', () => {
    expect(() => parseTask('x.md', 'sem nada')).toThrow();
    expect(() => parseTask('x.md', '---\nid: 7\ntitle: abc\nproject: p\n---\n')).toThrow();
  });
});

describe('budget', () => {
  it('counts the day in São Paulo and caps by the smaller remainder', () => {
    let now = Date.parse('2026-09-30T02:00:00Z'); // still the 29th in São Paulo
    const b = new Budget(dir, { perTaskUsd: 10, perDayUsd: 40 }, () => now);
    expect(localDay(now)).toBe('2026-09-29');
    b.record(35);
    expect(b.available(0)).toBe(5);
    expect(b.available(8)).toBe(2);
    expect(b.exhausted(10)).toContain('tarefa');
    b.record(5);
    expect(b.exhausted(0)).toContain('dia');
    now = Date.parse('2026-09-30T04:00:00Z'); // the 30th: a new day, a new cap
    expect(b.available(0)).toBe(10);
  });
});

describe('hub client', () => {
  it('splits big batches and puts status and usage only on the last one', async () => {
    const bodies: { run: Record<string, unknown>; events: unknown[] }[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: 202 });
    });
    const events = Array.from({ length: MAX_BATCH + 20 }, (_, i) => ({ type: 'log' as const, message: `e${i}` }));
    await new HttpHub('http://hub', 't').send({ externalId: 'T-1:dev:0', status: 'done', addUsage: { costUsd: 1 } }, events);
    expect(bodies.map((b) => b.events.length)).toEqual([100, 20]);
    expect(bodies[0].run).toEqual({ externalId: 'T-1:dev:0' });
    expect(bodies[1].run).toMatchObject({ status: 'done', addUsage: { costUsd: 1 } });
  });

  it('never throws when the hub is down, and reads control as online', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));
    const logs: string[] = [];
    const hub = new HttpHub('http://hub', 't', (m) => logs.push(m));
    await expect(hub.send({ externalId: 'x' }, [{ type: 'log', message: 'm' }])).resolves.toBeUndefined();
    expect(await hub.control()).toEqual({ desiredState: 'online', cancelExternalIds: [] });
    expect(logs).toHaveLength(2);
  });
});

describe('stream to events', () => {
  const cwd = 'G:\\agent-hub\\.worktrees\\T-001';

  it('turns tool calls into readable lines, marking subagent ones', () => {
    const main = toEvents({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: `${cwd}\\src\\web\\App.tsx` } }] } }, cwd);
    expect(main[0]).toMatchObject({ type: 'tool_call', message: 'Edit src/web/App.tsx' });
    const sub = toEvents({ type: 'assistant', parent_tool_use_id: 'toolu_1', message: { content: [{ type: 'tool_use', name: 'Grep', input: { pattern: 'costUsd' } }, { type: 'text', text: 'found it' }] } }, cwd);
    expect(sub).toEqual([expect.objectContaining({ message: '↳ Grep costUsd' })]);
  });

  it('reports failed tool results and the final result', () => {
    expect(toEvents({ type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: 'exit 1' }] } }, cwd)[0]).toMatchObject({ type: 'error' });
    expect(toEvents({ type: 'result', subtype: 'error_max_turns', total_cost_usd: 1.2, num_turns: 150 }, cwd)[0]).toMatchObject({ type: 'error', message: 'Encerrado: error_max_turns' });
    expect(toEvents({ type: 'system', subtype: 'init' }, cwd)).toEqual([]);
  });

  it('turns an API refusal into an error event', () => {
    const ev = toEvents({ type: 'assistant', error: 'billing_error', message: { content: [{ type: 'text', text: 'Credit balance is too low' }] } }, cwd);
    expect(ev).toEqual([expect.objectContaining({ type: 'error', message: 'API recusou (billing_error): Credit balance is too low' })]);
  });

  it('describes the subagent launch with its type and task', () => {
    expect(describeTool('Agent', { subagent_type: 'explorer', description: 'Find cost fields' })).toBe('Agent explorer: Find cost fields');
  });

  it('buffers events and flushes on size and on close', async () => {
    const flushed: number[] = [];
    const buf = new EventBuffer(async (e) => void flushed.push(e.length), 3, 0);
    buf.push({ type: 'log', message: '1' }, { type: 'log', message: '2' }, { type: 'log', message: '3' });
    buf.push({ type: 'log', message: '4' });
    await buf.close();
    expect(flushed).toEqual([3, 1]);
  });
});

describe('slugify', () => {
  it('drops accents and cuts long titles at a word boundary', () => {
    expect(slugify('Mostrar custo de hoje no cabeçalho do agente')).toBe('mostrar-custo-de-hoje-no-cabecalho-do');
    expect(slugify('Ação rápida')).toBe('acao-rapida');
    expect(slugify('a'.repeat(50))).toHaveLength(40);
  });
});

describe('agent environment', () => {
  it('passes the system basics and the key, and nothing else from the host', () => {
    const env = agentEnv('sk-test', 'S:/sandbox', { PATH: '/bin', USERPROFILE: 'C:/u', SUPABASE_SERVICE_ROLE_KEY: 'secret', GEMINI_API_KEY: 'g' });
    expect(env).toMatchObject({ PATH: '/bin', USERPROFILE: 'C:/u', ANTHROPIC_API_KEY: 'sk-test', CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '1' });
    expect(env).not.toHaveProperty('SUPABASE_SERVICE_ROLE_KEY');
    expect(env).not.toHaveProperty('GEMINI_API_KEY');
  });

  it('hides the logins of wrangler, gh and git from anything an agent runs', () => {
    const env = agentEnv('sk-test', 'S:/sandbox', { APPDATA: 'C:/u/AppData/Roaming', XDG_CONFIG_HOME: 'C:/u/.config' });
    expect(env.XDG_CONFIG_HOME).toBe(join('S:/sandbox', 'config'));
    expect(env.GH_CONFIG_DIR).toBe(join('S:/sandbox', 'gh'));
    expect(env).toMatchObject({ GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '' });
  });

  it('really leaves git with no credential helper', async () => {
    const env = { ...process.env, ...agentEnv('sk-test', dir, process.env) };
    const r = await exec('git config --get-all credential.helper', { cwd: dir, timeoutMs: 30_000, env });
    // An empty value resets every helper configured before it (system, global), and the env's comes last.
    const values = r.stdout.replace(/\r/g, '').split('\n').slice(0, -1);
    expect(values.at(-1)).toBe('');
  });
});

describe('verifier', () => {
  const quality = (commands: object) => {
    const claude = join(dir, '.claude');
    rmSync(claude, { recursive: true, force: true });
    mkdirSync(claude, { recursive: true });
    writeFileSync(join(claude, 'quality.json'), JSON.stringify({ commands }));
  };

  it('runs the configured steps, skips null ones and reports failures with their tail', async () => {
    quality({ lint: null, typecheck: 'pnpm typecheck', test: 'pnpm test' });
    const run = vi.fn((cmd: string) => (cmd === 'pnpm test' ? fail('1 failed') : ok()));
    const result = await verify(dir, ['lint', 'typecheck', 'test'], 1000, run);
    expect(result.ok).toBe(false);
    expect(result.skipped).toEqual(['lint']);
    expect(result.steps.map((s) => [s.name, s.ok])).toEqual([['typecheck', true], ['test', false]]);
    expect(run).toHaveBeenCalledTimes(3); // the failing step was retried once
    expect(failureReport(result)).toContain('1 failed');
  });

  it('records a step that passes on the retry as flaky, not as a failure', async () => {
    quality({ test: 'pnpm test' });
    let calls = 0;
    const result = await verify(dir, ['test'], 1000, () => (++calls === 1 ? fail() : ok()));
    expect(result).toMatchObject({ ok: true, flaky: ['test'] });
  });

  it('never passes when nothing was actually run', async () => {
    quality({ lint: null });
    expect((await verify(dir, ['lint'], 1000, ok)).ok).toBe(false);
  });

  it('keeps only the tail of long output', () => {
    const long = Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n');
    expect(tail(long, 3)).toBe('line 497\nline 498\nline 499');
  });
});

describe('context from the graph', () => {
  it('picks code spans as symbols to trace', () => {
    expect(symbolsIn('Mudar `AgentView` e `summarize()` e `x`')).toEqual(['AgentView']);
    expect(symbolsIn('`a.b.c` `AgentView` `AgentView`')).toEqual(['a.b.c', 'AgentView']);
  });

  it('builds the dossier from query and affected, and carries on without a graph', async () => {
    const run = vi.fn((cmd: string) => (cmd.startsWith('graphify update') ? ok() : cmd.startsWith('graphify query') ? ok('AgentView -> useAgent') : ok('Controls')));
    const ctx = await gatherContext(dir, 'Custo', 'Mudar `AgentView`', 1000, run);
    expect(ctx.dossier).toContain('AgentView -> useAgent');
    expect(ctx.dossier).toContain('Impacted by `AgentView`');

    const none = await gatherContext(dir, 'Custo', 'x', 1000, () => fail('not installed'));
    expect(none).toMatchObject({ dossier: null, notes: [expect.stringContaining('graphify update falhou')] });
  });
});

import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain .mjs script without types
import { buildPrompt, buildResumePrompt } from '../../scripts/chat-listener-lib.mjs';
import {
  askWithSession, claudeArgs, conversationKey, createKeyedQueue, createSessionStore, isIssueKey, noteThread, parseClaudeJson,
  // @ts-expect-error plain .mjs script without types
} from '../../scripts/chat-listener-sessions.mjs';

type Msg = { id: number; text: string; roomId?: string | null; replyTo: number | null; [k: string]: unknown };
type Result = { text: string; sessionId: string | null; isError: boolean };

const msg = (over: Partial<Msg> = {}): Msg => ({
  id: 10, authorKind: 'human', author: 'caique@example.com', authorName: 'Caique', text: 'oi',
  mentions: [], replyTo: null, roomId: null, at: Date.UTC(2026, 11, 16, 1, 0), ...over,
});

describe('conversation key', () => {
  it('uses the issue in the text, keeps the room, and falls back to the room', () => {
    expect(conversationKey(msg({ text: '@claude olha a #ISS-42' }))).toBe('room:geral|issue:42');
    expect(conversationKey(msg({ text: 'olha #iss-7', roomId: 'sala' }))).toBe('room:sala|issue:7');
    expect(conversationKey(msg({ text: 'sem issue', roomId: 'sala' }))).toBe('room:sala');
    expect(conversationKey(msg({ text: 'sem issue' }))).toBe('room:geral');
    expect(isIssueKey('room:sala|issue:7')).toBe(true);
    expect(isIssueKey('room:sala')).toBe(false);
  });

  it('lets a reply inherit the issue of the message it answers', () => {
    const threads = new Map();
    noteThread(threads, msg({ id: 1, text: 'abre #ISS-9', roomId: 'sala' }));
    noteThread(threads, msg({ id: 2, text: 'feito', roomId: 'sala', replyTo: 1 }));
    expect(noteThread(threads, msg({ id: 3, text: '@claude e agora?', roomId: 'sala', replyTo: 2 }))).toBe('room:sala|issue:9');
    expect(noteThread(threads, msg({ id: 4, text: 'outra coisa', roomId: 'sala' }))).toBe('room:sala');
    expect(threads.has(4)).toBe(false);
  });
});

describe('claude command and output', () => {
  it('builds fresh and resumed rounds', () => {
    expect(claudeArgs({ agent: 'hub-claude', allow: ['A', 'B'] }))
      .toEqual(['-p', '--output-format', 'json', '--agent', 'hub-claude', '--allowedTools', 'A,B']);
    expect(claudeArgs({ agent: 'hub-claude', resume: 'abc-1', permissionMode: 'acceptEdits' }))
      .toEqual(['-p', '--output-format', 'json', '--resume', 'abc-1', '--agent', 'hub-claude', '--permission-mode', 'acceptEdits']);
  });

  it('reads the result object, an event array, or a last JSON line', () => {
    expect(parseClaudeJson('{"type":"result","subtype":"success","is_error":false,"result":"ok","session_id":"s-1"}'))
      .toEqual({ text: 'ok', sessionId: 's-1', isError: false });
    expect(parseClaudeJson(JSON.stringify([{ type: 'system', session_id: 's-2' }, { type: 'result', result: 'r', session_id: 's-2' }])))
      .toEqual({ text: 'r', sessionId: 's-2', isError: false });
    expect(parseClaudeJson('aviso qualquer\n{"result":"x","session_id":"s-3","is_error":true}'))
      .toEqual({ text: 'x', sessionId: 's-3', isError: true });
    expect(parseClaudeJson('{"result":"x","session_id":"s & del"}').sessionId).toBeNull();
    expect(() => parseClaudeJson('nada')).toThrow();
  });
});

describe('session per conversation', () => {
  it('opens a session on the first mention and resumes it on the next', async () => {
    const store = createSessionStore();
    const exec = vi.fn(async (_prompt: string, resume: string | null): Promise<Result> =>
      ({ text: resume ? 'de novo' : 'primeira', sessionId: 'sess-1', isError: false }));
    const first = await askWithSession({ key: 'k', store, exec, resumePrompt: 'curto', freshPrompt: 'completo' });
    expect(first).toMatchObject({ text: 'primeira', resumed: false });
    expect(exec).toHaveBeenLastCalledWith('completo', null);
    const second = await askWithSession({ key: 'k', store, exec, resumePrompt: 'curto', freshPrompt: 'completo' });
    expect(second).toMatchObject({ text: 'de novo', resumed: true });
    expect(exec).toHaveBeenLastCalledWith('curto', 'sess-1');
    expect(store.toJSON().k.sessionId).toBe('sess-1');
  });

  it('opens a new session and logs when the resume fails', async () => {
    const store = createSessionStore({ k: { sessionId: 'apagada' } });
    const log = vi.fn();
    const exec = vi.fn(async (_p: string, resume: string | null): Promise<Result> => {
      if (resume) throw new Error('No conversation found with session ID: apagada');
      return { text: 'nova', sessionId: 'sess-2', isError: false };
    });
    const result = await askWithSession({ key: 'k', store, exec, resumePrompt: 'curto', freshPrompt: 'completo', log });
    expect(result).toMatchObject({ text: 'nova', resumed: false });
    expect(exec.mock.calls.map((c) => c[1])).toEqual(['apagada', null]);
    expect(exec).toHaveBeenLastCalledWith('completo', null);
    expect(log.mock.calls[0][0]).toContain('apagada');
    expect(store.get('k').sessionId).toBe('sess-2');
  });

  it('treats an error result on resume as a failed resume', async () => {
    const store = createSessionStore({ k: { sessionId: 'velha' } });
    const exec = vi.fn(async (_p: string, resume: string | null): Promise<Result> =>
      resume ? { text: 'sessão inválida', sessionId: null, isError: true } : { text: 'ok', sessionId: 'nova', isError: false });
    await expect(askWithSession({ key: 'k', store, exec, resumePrompt: 'a', freshPrompt: 'b' })).resolves.toMatchObject({ text: 'ok' });
    expect(store.get('k').sessionId).toBe('nova');
  });

  it('does not rerun a round that timed out', async () => {
    const store = createSessionStore({ k: { sessionId: 's' } });
    const exec = vi.fn(async () => { throw Object.assign(new Error('passou de 600s'), { timeout: true }); });
    await expect(askWithSession({ key: 'k', store, exec, resumePrompt: 'a', freshPrompt: 'b' })).rejects.toThrow('600s');
    expect(exec).toHaveBeenCalledTimes(1);
    expect(store.get('k').sessionId).toBe('s');
  });

  it('keeps extra fields when updating and survives a save/load', () => {
    const store = createSessionStore();
    store.set('k', { sessionId: 's' });
    store.set('k', { lastMessageId: 12 });
    const loaded = createSessionStore(JSON.parse(JSON.stringify(store.toJSON())));
    expect(loaded.get('k')).toMatchObject({ sessionId: 's', lastMessageId: 12 });
  });
});

describe('queue per conversation', () => {
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => { resolve = r; });
    return { promise, resolve };
  };

  it('queues a mention that arrives during a round and runs it after, never in parallel', async () => {
    const gates = [deferred(), deferred()];
    const order: string[] = [];
    let active = 0;
    let maxActive = 0;
    const queue = createKeyedQueue({
      async run(key: string, item: number) {
        active++;
        maxActive = Math.max(maxActive, active);
        order.push(`start ${key}:${item}`);
        await gates[item].promise;
        order.push(`end ${key}:${item}`);
        active--;
      },
      concurrency: 3,
    });
    queue.push('issue', 0);
    await Promise.resolve();
    queue.push('issue', 1);
    expect(queue.isRunning('issue')).toBe(true);
    expect(queue.pending('issue')).toBe(1);
    gates[0].resolve();
    gates[1].resolve();
    await queue.idle();
    expect(order).toEqual(['start issue:0', 'end issue:0', 'start issue:1', 'end issue:1']);
    expect(maxActive).toBe(1);
  });

  it('runs different conversations side by side up to the limit and reports busy', async () => {
    const busy: boolean[] = [];
    const gate = deferred();
    const started: string[] = [];
    const queue = createKeyedQueue({
      async run(key: string) { started.push(key); await gate.promise; },
      concurrency: 2,
      onBusy: (b: boolean) => busy.push(b),
    });
    queue.push('a', 1);
    queue.push('b', 1);
    queue.push('c', 1);
    await Promise.resolve();
    expect(started).toEqual(['a', 'b']);
    gate.resolve();
    await queue.idle();
    expect(started).toEqual(['a', 'b', 'c']);
    expect(busy).toEqual([true, false]);
  });

  it('keeps going after a failed round', async () => {
    const done: number[] = [];
    const queue = createKeyedQueue({
      async run(_key: string, item: number) {
        if (item === 1) throw new Error('falhou');
        done.push(item);
      },
    });
    queue.push('k', 1);
    queue.push('k', 2);
    await queue.idle();
    expect(done).toEqual([2]);
  });
});

describe('prompts with sessions', () => {
  it('sends only the new messages of the room when resuming', () => {
    const history = [
      msg({ id: 5, text: 'já visto', roomId: 'sala' }),
      msg({ id: 7, text: 'novo na sala', roomId: 'sala' }),
      msg({ id: 8, text: 'de outra sala', roomId: 'outra' }),
    ];
    const message = msg({ id: 9, text: '@claude segue #ISS-3', roomId: 'sala' });
    const prompt = buildResumePrompt({ me: 'claude', history, message, sinceId: 5, key: 'room:sala|issue:3' });
    expect(prompt).toContain('novo na sala');
    expect(prompt).not.toContain('já visto');
    expect(prompt).not.toContain('de outra sala');
    expect(prompt).toContain('roomId "sala"');
    expect(prompt).toContain('room:sala|issue:3');
    expect(prompt.trim().endsWith('@claude segue #ISS-3')).toBe(true);
  });

  it('names the conversation in the first prompt of a session', () => {
    const message = msg({ text: '@claude #ISS-3' });
    expect(buildPrompt({ me: 'claude', name: 'Claude', history: [], message, key: 'room:geral|issue:3' }))
      .toContain('room:geral|issue:3');
  });
});

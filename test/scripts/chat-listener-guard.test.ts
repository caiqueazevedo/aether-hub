import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without types
import { createLoopGuard, findOwnReply, isSilent, pauseNotice } from '../../scripts/chat-listener-guard.mjs';
// @ts-expect-error plain .mjs script without types
import { buildPrompt, buildResumePrompt, shouldAnswer } from '../../scripts/chat-listener-lib.mjs';

const msg = (over: Record<string, unknown> = {}) => ({
  id: 10, authorKind: 'human', author: 'caique@example.com', authorName: 'Caique', text: 'oi',
  mentions: [] as string[], replyTo: null as number | null, roomId: null as string | null,
  at: Date.UTC(2026, 11, 16, 11, 0), ...over,
});
const fromAgent = (over: Record<string, unknown> = {}) =>
  msg({ authorKind: 'agent', author: 'muse', authorName: 'Muse', ...over });

describe('silent answers are not posted', () => {
  it('treats empty, punctuation and symbols as silence', () => {
    for (const t of ['', '   ', '.', '…', '...', ' - ', '👍', '\n.\n', null, undefined]) expect(isSilent(t)).toBe(true);
    for (const t of ['ok', 'Ignorando.', 'feito: PR #12', '1']) expect(isSilent(t)).toBe(false);
  });

  it('tells the agent to stay silent instead of posting filler', () => {
    const message = fromAgent({ text: '@claude valeu', mentions: ['claude'] });
    expect(buildPrompt({ me: 'claude', name: 'Claude', history: [], message })).toContain('resposta vazia');
    expect(buildResumePrompt({ me: 'claude', history: [], message })).toContain('resposta vazia');
  });
});

describe('agents wake agents only with an explicit mention', () => {
  it('ignores an agent reply to our message unless it @mentions us', () => {
    expect(shouldAnswer(fromAgent({ replyTo: 3 }), 'claude', new Set([3]))).toBe(false);
    expect(shouldAnswer(fromAgent({ replyTo: 3, text: '@claude e o teste?', mentions: ['claude'] }), 'claude', new Set([3]))).toBe(true);
    expect(shouldAnswer(msg({ replyTo: 3 }), 'claude', new Set([3]))).toBe(true);
  });

  it('never answers an undirected agent message in a direct room', () => {
    expect(shouldAnswer(fromAgent({ roomId: 'sala' }), 'claude', new Set(), true)).toBe(false);
  });
});

describe('limit of rounds between agents', () => {
  it('answers 3 agent messages in a row, then pauses once and skips until a person writes', () => {
    const guard = createLoopGuard({ limit: 3 });
    const key = 'room:geral|issue:7';
    const decisions = [1, 2, 3, 4, 5].map((id) => guard.admit(fromAgent({ id }), key));
    expect(decisions).toEqual(['answer', 'answer', 'answer', 'pause', 'skip']);
    guard.noteHuman(msg({ id: 6 }));
    expect(guard.admit(fromAgent({ id: 7 }), key)).toBe('answer');
  });

  it('never limits people and only resets the room where the person wrote', () => {
    const guard = createLoopGuard({ limit: 1 });
    expect(guard.admit(msg({ id: 1 }), 'room:geral')).toBe('answer');
    expect(guard.admit(msg({ id: 2 }), 'room:geral')).toBe('answer');
    guard.admit(fromAgent({ id: 3, roomId: 'a' }), 'room:a');
    guard.admit(fromAgent({ id: 4, roomId: 'b' }), 'room:b');
    guard.noteHuman(msg({ id: 5, roomId: 'a' }));
    expect(guard.admit(fromAgent({ id: 6, roomId: 'a' }), 'room:a')).toBe('answer');
    expect(guard.admit(fromAgent({ id: 7, roomId: 'b' }), 'room:b')).toBe('pause');
  });

  it('keeps the pause across a restart', () => {
    const guard = createLoopGuard({ limit: 1 });
    guard.admit(fromAgent({ id: 1 }), 'k');
    guard.admit(fromAgent({ id: 2 }), 'k');
    const restored = createLoopGuard({ limit: 1, initial: JSON.parse(JSON.stringify(guard.toJSON())) });
    expect(restored.admit(fromAgent({ id: 3 }), 'k')).toBe('skip');
  });

  it('calls the owner by name, names the issue and mentions no agent', () => {
    const text = pauseNotice({ owner: 'Caique', key: 'room:sala|issue:42', limit: 3 });
    expect(text).toContain('Caique');
    expect(text).toContain('#ISS-42');
    expect(text).toContain('3 trocas');
    expect(text).not.toContain('@');
    expect(pauseNotice({ owner: '@Caique', key: 'room:geral', limit: 3 })).not.toContain('@');
  });
});

describe('each message is answered once', () => {
  it('remembers handled messages across a restart', () => {
    const guard = createLoopGuard();
    guard.markHandled(509);
    const restored = createLoopGuard({ initial: JSON.parse(JSON.stringify(guard.toJSON())) });
    expect(restored.isHandled(509)).toBe(true);
    expect(restored.isHandled(510)).toBe(false);
  });

  it('keeps a bounded list of handled ids', () => {
    const guard = createLoopGuard();
    for (let id = 1; id <= 2100; id++) guard.markHandled(id);
    expect(guard.isHandled(1)).toBe(false);
    expect(guard.isHandled(2100)).toBe(true);
    expect(guard.toJSON().handled).toHaveLength(2000);
  });

  it('finds an answer of ours already saved, with or without attachments, in the same room only', () => {
    const target = msg({ id: 20, roomId: 'sala' });
    const ours = fromAgent({ id: 21, author: 'claude', roomId: 'sala', replyTo: 20, text: 'Ignorando.' });
    expect(findOwnReply([ours], target, 'claude')).toBe(ours);
    expect(findOwnReply([{ ...ours, author: 'muse' }], target, 'claude')).toBeUndefined();
    expect(findOwnReply([{ ...ours, roomId: 'outra' }], target, 'claude')).toBeUndefined();
    expect(findOwnReply([{ ...ours, replyTo: 19 }], target, 'claude')).toBeUndefined();
    expect(findOwnReply([{ ...ours, roomId: undefined }], msg({ id: 20 }), 'claude')).toBeDefined();
  });
});

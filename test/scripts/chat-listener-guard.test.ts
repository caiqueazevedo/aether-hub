import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without types
import { createLoopGuard, findOwnReply, isAckOnly, isNearDuplicate, isSilent, pauseNotice } from '../../scripts/chat-listener-guard.mjs';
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

// Each agent message says something new unless a test wants a repeat.
const say = (id: number, over: Record<string, unknown> = {}) =>
  fromAgent({ id, text: `@claude página ${id}: inventário com ${id * 7} itens, falta revisar o bloco ${id}`, mentions: ['claude'], ...over });

describe('agents keep talking while there is something new', () => {
  it('answers a long working exchange between agents without pausing', () => {
    const guard = createLoopGuard();
    const key = 'room:geral|issue:64';
    for (let id = 1; id <= 12; id++) {
      expect(guard.admit(say(id), key)).toBe('answer');
      expect(guard.review(say(id), key, `Feito o item ${id}: ${id * 3} links revisados, próximo é o bloco ${id + 1}.`)).toBe('post');
    }
  });

  it('drops a thanks-only or near-identical answer to an agent without pausing on the first one', () => {
    const guard = createLoopGuard();
    const key = 'k';
    guard.admit(say(1), key);
    expect(guard.review(say(1), key, 'Inventário de tools-codes#64 pronto, 18 páginas.')).toBe('post');
    guard.admit(say(2), key);
    expect(guard.review(say(2), key, 'Valeu, @maya! Combinado.')).toBe('drop');
    guard.admit(say(3), key);
    expect(guard.review(say(3), key, 'Inventário de tools-codes #64 pronto: 18 páginas!')).toBe('drop');
    guard.admit(say(4), key);
    expect(guard.review(say(4), key, 'Agora pdf-tools#38: 9 páginas, 2 sem título.')).toBe('post');
  });

  it('always posts answers to people, even short ones', () => {
    const guard = createLoopGuard();
    expect(guard.review(msg(), 'k', 'ok')).toBe('post');
    expect(guard.review(msg(), 'k', '.')).toBe('drop');
  });

  it('tells the agent when to keep going and when to stay silent', () => {
    const message = say(1);
    for (const prompt of [buildPrompt({ me: 'claude', name: 'Claude', history: [], message }), buildResumePrompt({ me: 'claude', history: [], message })]) {
      expect(prompt).toContain('algo novo');
      expect(prompt).toContain('agradecer ou confirmar');
    }
  });
});

describe('the brake only fires on a real loop', () => {
  it('pauses when our answers keep repeating, and skips until a person writes', () => {
    const guard = createLoopGuard();
    const key = 'room:geral|issue:7';
    guard.admit(say(1), key);
    expect(guard.review(say(1), key, 'Ignorando a mensagem anterior, já respondi.')).toBe('post');
    guard.admit(say(2), key);
    expect(guard.review(say(2), key, 'Ignorando a mensagem anterior, já respondi')).toBe('drop');
    guard.admit(say(3), key);
    expect(guard.review(say(3), key, 'ignorando a mensagem anterior já respondi.')).toBe('repeat');
    expect(guard.admit(say(4), key)).toBe('skip');
    guard.noteHuman(msg({ id: 5 }));
    expect(guard.admit(say(6), key)).toBe('answer');
  });

  it('pauses when the other agent keeps sending the same thing', () => {
    const guard = createLoopGuard();
    const same = (id: number) => say(id, { text: '@claude e mais?' });
    expect(guard.admit(same(1), 'k')).toBe('answer');
    expect(guard.admit(same(2), 'k')).toBe('answer');
    expect(guard.admit(same(3), 'k')).toBe('repeat');
    expect(guard.admit(same(4), 'k')).toBe('skip');
  });

  it('has a configurable safety ceiling, 20 by default', () => {
    const guard = createLoopGuard();
    const decisions = Array.from({ length: 22 }, (_, i) => guard.admit(say(i + 1), 'k'));
    expect(decisions.slice(0, 20).every((d: string) => d === 'answer')).toBe(true);
    expect(decisions.slice(20)).toEqual(['limit', 'skip']);
    const small = createLoopGuard({ limit: 2 });
    expect([1, 2, 3].map((id) => small.admit(say(id), 'k'))).toEqual(['answer', 'answer', 'limit']);
  });

  it('never limits people and only resets the room where the person wrote', () => {
    const guard = createLoopGuard({ limit: 1 });
    expect(guard.admit(msg({ id: 1 }), 'room:geral')).toBe('answer');
    expect(guard.admit(msg({ id: 2 }), 'room:geral')).toBe('answer');
    guard.admit(say(3, { roomId: 'a' }), 'room:a');
    guard.admit(say(4, { roomId: 'b' }), 'room:b');
    guard.noteHuman(msg({ id: 5, roomId: 'a' }));
    expect(guard.admit(say(6, { roomId: 'a' }), 'room:a')).toBe('answer');
    expect(guard.admit(say(7, { roomId: 'b' }), 'room:b')).toBe('limit');
  });

  it('keeps the pause and what was said across a restart', () => {
    const guard = createLoopGuard({ limit: 1 });
    guard.admit(say(1), 'k');
    guard.admit(say(2), 'k');
    const restored = createLoopGuard({ limit: 1, initial: JSON.parse(JSON.stringify(guard.toJSON())) });
    expect(restored.admit(say(3), 'k')).toBe('skip');

    const talk = createLoopGuard();
    talk.admit(say(1), 'j');
    talk.review(say(1), 'j', 'Resposta longa com o inventário completo da página.');
    const again = createLoopGuard({ initial: JSON.parse(JSON.stringify(talk.toJSON())) });
    again.admit(say(2), 'j');
    expect(again.review(say(2), 'j', 'Resposta longa com o inventário completo da página!')).toBe('drop');
  });

  it('reads old saved state without the new fields', () => {
    const guard = createLoopGuard({ initial: { handled: [1], streaks: { k: { count: 2, paused: false, room: 'geral' } } } });
    expect(guard.admit(say(2), 'k')).toBe('answer');
    expect(guard.review(say(2), 'k', 'algo novo')).toBe('post');
  });

  it('calls the owner by name, names the issue, says why and mentions no agent', () => {
    const text = pauseNotice({ owner: 'Caique', key: 'room:sala|issue:42', limit: 20 });
    expect(text).toContain('Caique');
    expect(text).toContain('#ISS-42');
    expect(text).toContain('20 trocas');
    expect(text).not.toContain('@');
    expect(pauseNotice({ owner: '@Caique', key: 'room:geral', limit: 20, reason: 'repeat' })).toContain('se repetir');
    expect(pauseNotice({ owner: '@Caique', key: 'room:geral', limit: 20 })).not.toContain('@');
  });
});

describe('thanks and repeats', () => {
  it('recognizes thanks-only replies but not ones with content or a question', () => {
    for (const t of ['Ignorando.', 'Valeu, @maya! Combinado.', 'ok', 'Obrigado!', 'Perfeito, valeu', 'nada a acrescentar', '👍']) expect(isAckOnly(t)).toBe(true);
    for (const t of ['ok, mas e o #30?', 'Perfeito, vou subir o PR agora', 'Valeu! Segue o inventário: 12 páginas', 'Combinado. Faltam pdf-tools#38 e image-compressor#30.']) expect(isAckOnly(t)).toBe(false);
  });

  it('compares what messages say, not punctuation, case, accents or mentions', () => {
    expect(isNearDuplicate('@maya Inventário pronto.', 'inventario pronto')).toBe(true);
    expect(isNearDuplicate('Inventário de tools-codes#64 pronto', 'Inventário de pdf-tools#38 pronto')).toBe(false);
    expect(isNearDuplicate('sim', 'não')).toBe(false);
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

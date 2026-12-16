import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without types
import { buildPrompt, findAttachmentReply, parseCliArgs, shouldAnswer, trimReply } from '../../scripts/chat-listener-lib.mjs';

const msg = (over: Record<string, unknown> = {}) => ({
  id: 10,
  authorKind: 'human',
  author: 'caique@example.com',
  authorName: 'caique@example.com',
  text: 'oi',
  mentions: [] as string[],
  replyTo: null as number | null,
  at: Date.UTC(2026, 11, 14, 20, 0),
  ...over,
});

describe('chat listener', () => {
  it('answers a mention or a reply to its own message, never itself', () => {
    expect(shouldAnswer(msg({ mentions: ['gerente'] }), 'gerente', new Set())).toBe(true);
    expect(shouldAnswer(msg({ replyTo: 3 }), 'gerente', new Set([3]))).toBe(true);
    expect(shouldAnswer(msg({ replyTo: 4 }), 'gerente', new Set([3]))).toBe(false);
    expect(shouldAnswer(msg({ authorKind: 'agent', author: 'gerente', mentions: ['gerente'] }), 'gerente', new Set())).toBe(false);
    expect(shouldAnswer(msg({ authorKind: 'agent', author: 'outro', mentions: ['gerente'] }), 'gerente', new Set())).toBe(true);
  });

  it('describes attachments so the agent can open them', () => {
    const message = msg({ text: '', mentions: ['gerente'], attachments: [{ key: 'chat/x/foto.png', name: 'foto.png', type: 'image/png', size: 4, kind: 'image' }] });
    const prompt = buildPrompt({ me: 'gerente', name: 'Gerente', history: [message], message });
    expect(prompt).toContain('[imagem: foto.png, chave chat/x/foto.png]');
    expect(prompt).toContain('chat_file');
  });

  it('builds a prompt with the history and the message last', () => {
    const history = [msg({ id: 8, text: 'contexto' }), msg({ id: 10, text: '@gerente status?' })];
    const prompt = buildPrompt({ me: 'gerente', name: 'Gerente', history, message: history[1] });
    expect(prompt).toContain('Gerente (@gerente)');
    expect(prompt.indexOf('#8')).toBeLessThan(prompt.indexOf('Mensagem para você'));
    expect(prompt.trim().endsWith('@gerente status?')).toBe(true);
    expect(prompt.match(/#10/g)).toHaveLength(1);
  });

  it('parses flags and trims long replies', () => {
    expect(parseCliArgs(['--hub', 'http://x', '--no-agent', '--token', 'ah_1'])).toEqual({ hub: 'http://x', 'no-agent': true, token: 'ah_1' });
    expect(trimReply('  a  ')).toBe('a');
    expect(trimReply('abcdef', 3)).toBe('abc…');
  });
});

it('restringe o contexto ao chat atual e responde automaticamente só em conversa direta humana', () => {
  const question = { ...msg({ id: 12, text: 'Pode revisar?' }), roomId: 'um', authorKind: 'human' };
  expect(shouldAnswer(question, 'gerente', new Set(), true)).toBe(true);
  expect(shouldAnswer(question, 'gerente', new Set(), false)).toBe(false);
  expect(shouldAnswer({ ...question, authorKind: 'agent' }, 'gerente', new Set(), true)).toBe(false);
  expect(shouldAnswer({ ...question, mentions: ['outro'] }, 'gerente', new Set(), true)).toBe(false);
  const prompt = buildPrompt({
    me: 'gerente', name: 'Gerente', message: question,
    history: [{ ...msg({ id: 9, text: 'da mesma sala' }), roomId: 'um' }, msg({ id: 10, text: 'de outra sala' })],
  });
  expect(prompt).toContain('da mesma sala');
  expect(prompt).not.toContain('de outra sala');
  expect(prompt).toContain('roomId "um"');
});


it('orienta o agente a atualizar o plano da conversa sem inventar progresso', () => {
  const message = msg({ roomId: 'sala-atual', text: 'Liste suas tarefas nesta sala' });
  const prompt = buildPrompt({ me: 'muse', name: 'Muse', history: [], message });
  expect(prompt).toContain('chat_plan_list, chat_plan_create e chat_plan_update_task com o mesmo roomId');
  expect(prompt).toContain('done só depois de concluir');
});

it('não duplica uma resposta já enviada com anexo na mesma sala, pelo próprio agente', () => {
  const target = msg({ roomId: 'sala' });
  const sent = msg({ id: 11, authorKind: 'agent', author: 'muse', roomId: 'sala', replyTo: target.id,
    attachments: [{ key: 'chat/id/notas.txt' }] });
  expect(findAttachmentReply([
    { ...sent, author: 'outro' }, { ...sent, roomId: 'outra' },
    { ...sent, replyTo: 9 }, { ...sent, attachments: [] }, sent,
  ], target, 'muse')).toBe(sent);
  expect(findAttachmentReply([{ ...sent, roomId: undefined }], target, 'muse')).toBeUndefined();
  expect(buildPrompt({ me: 'muse', name: 'Muse', history: [], message: target })).toContain('replyTo 10');
});

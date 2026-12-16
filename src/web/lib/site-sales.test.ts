import { describe, expect, it } from 'vitest';
import type { SalesMessage } from '../../shared/types';
import { avatarTone, dayLabel, formatBrl, groupByDay, initials, listTime, parseBody, previewLine } from './site-sales';

const NOW = new Date('2026-12-16T15:00:00.000Z'); // 12:00 in São Paulo

describe('site-sales helpers', () => {
  it('splits the template buttons off the body', () => {
    const parsed = parseBody('Oi, fiz uma prévia do seu site.\n\n[Botões do template: "Ver minha prévia" (https://demo.test/x), "Não quero receber mais mensagens"]');
    expect(parsed).toEqual({
      text: 'Oi, fiz uma prévia do seu site.',
      template: true,
      buttons: [{ label: 'Ver minha prévia', url: 'https://demo.test/x' }, { label: 'Não quero receber mais mensagens', url: null }],
    });
    expect(parseBody('Só texto')).toEqual({ text: 'Só texto', template: false, buttons: [] });
  });

  it('drops a button address that is not http', () => {
    expect(parseBody('x\n[Botões do template: "Abrir" (javascript:alert(1))]').buttons).toEqual([{ label: 'Abrir', url: null }]);
  });

  it('labels times in São Paulo: hour today, Ontem, then the date', () => {
    expect(listTime('2026-12-16T13:05:00.000Z', NOW)).toBe('10:05');
    expect(listTime('2026-12-16T02:00:00.000Z', NOW)).toBe('Ontem'); // 23:00 on the 15th there
    expect(listTime('2026-12-10T15:00:00.000Z', NOW)).toBe('10/12');
    expect(dayLabel('2026-12-16T13:05:00.000Z', NOW)).toBe('Hoje');
    expect(dayLabel('2026-12-10T15:00:00.000Z', NOW)).toBe('10 de dezembro');
    expect(dayLabel('2025-12-10T15:00:00.000Z', NOW)).toBe('10 de dezembro de 2025');
  });

  it('groups a thread by day', () => {
    const m = (id: string, at: string): SalesMessage => ({ id, at, body: id, author: 'lead', direction: 'inbound' });
    const groups = groupByDay([m('a', '2026-12-15T13:00:00.000Z'), m('b', '2026-12-15T20:00:00.000Z'), m('c', '2026-12-16T13:00:00.000Z')], NOW);
    expect(groups.map((g) => [g.label, g.messages.map((x) => x.id)])).toEqual([['Ontem', ['a', 'b']], ['Hoje', ['c']]]);
  });

  it('builds initials, a steady avatar tone and money', () => {
    expect(initials('Barbearia do Zé')).toBe('BD');
    expect(initials('Kings')).toBe('K');
    expect(avatarTone('lead-1')).toBe(avatarTone('lead-1'));
    expect(avatarTone('lead-1')).toBeGreaterThanOrEqual(0);
    expect(formatBrl(49700).replace(/\s/g, ' ')).toBe('R$ 497,00');
  });

  it('prefixes our side in the list preview', () => {
    expect(previewLine({ body: 'Oi\n[Botões do template: "Ver"]', author: 'bot' })).toBe('Maya: Oi');
    expect(previewLine({ body: 'Pode ser', author: 'owner' })).toBe('Você: Pode ser');
    expect(previewLine({ body: 'Quanto?', author: 'lead' })).toBe('Quanto?');
    expect(previewLine(null)).toBe('sem mensagens');
  });
});

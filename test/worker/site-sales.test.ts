import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SalesConversationDetail, SalesConversationSummary } from '../../src/shared/types';
import { isWithinWindow } from '../../src/worker/site-sales';
import { mintAccessJwt, mockAccessJwks } from './access';
import { call } from './helpers';
import { SITE_SALES_SCHEMA } from './site-sales-schema';

const TABLES = ['payments', 'subscriptions', 'sales', 'site_briefs', 'messages', 'lead_events', 'conversations', 'leads'];
let auth: Record<string, string>;

beforeAll(async () => {
  await env.SITE_SALES.batch(SITE_SALES_SCHEMA.map((sql) => env.SITE_SALES.prepare(sql.replace(/^CREATE (UNIQUE )?(TABLE|INDEX) /, 'CREATE $1$2 IF NOT EXISTS '))));
});

beforeEach(async () => {
  await mockAccessJwks();
  auth = { 'Cf-Access-Jwt-Assertion': await mintAccessJwt() };
  await env.SITE_SALES.batch(TABLES.map((t) => env.SITE_SALES.prepare(`DELETE FROM ${t}`)));
});
afterEach(() => {
  vi.restoreAllMocks();
});

const get = (path: string) => call(path, { headers: auth });
const post = (path: string) => call(path, { method: 'POST', headers: auth });

async function seedLead(n: number, over: { name?: string; stage?: string; paused?: boolean; handoff?: string; lastInboundAt?: string | null } = {}) {
  const leadId = `lead-${n}`;
  const convId = `conv-${n}`;
  const phone = `55119999900${n}`;
  const at = '2026-12-10T12:00:00.000Z';
  await env.SITE_SALES.batch([
    env.SITE_SALES.prepare(
      `INSERT INTO leads (id, slug, code, business_name, niche, neighborhood, phone, stage, created_at, updated_at, demo_url, demo_theme, demo_layout, site_data)
       VALUES (?, ?, ?, ?, 'barbershop', 'Pinheiros', ?, ?, ?, ?, ?, 'classic', 'landing', '{}')`,
    ).bind(leadId, `slug-${n}`, `C${n}`, over.name ?? `Barbearia ${n}`, phone, over.stage ?? 'first_message_sent', at, at, `https://demo.test/${n}`),
    env.SITE_SALES.prepare(
      `INSERT INTO conversations (id, lead_id, wa_phone, bot_paused, last_inbound_at, created_at, handoff_reason, handoff_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(convId, leadId, phone, over.paused || over.handoff ? 1 : 0, over.lastInboundAt ?? null, at, over.handoff ?? null, over.handoff ? at : null),
  ]);
  return { leadId, convId, phone };
}

async function seedMessage(convId: string, leadId: string, id: string, author: 'lead' | 'bot' | 'owner', body: string, at: string) {
  await env.SITE_SALES.prepare('INSERT INTO messages (id, conversation_id, lead_id, direction, author, body, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, convId, leadId, author === 'lead' ? 'inbound' : 'outbound', author, body, at)
    .run();
}

describe('site-sales conversations', () => {
  it('needs Access', async () => {
    expect((await call('/api/site-sales/conversations')).status).toBe(401);
    expect((await call('/api/site-sales/conversations/conv-1/pause', { method: 'POST' })).status).toBe(401);
  });

  it('lists conversations newest first with the last message, and filters and searches', async () => {
    const a = await seedLead(1, { name: 'Barbearia Alfa' });
    const b = await seedLead(2, { name: 'Studio 100% Beta', handoff: 'pediu desconto' });
    await seedLead(3, { name: 'Gama Cortes' });
    await seedMessage(a.convId, a.leadId, 'm1', 'bot', 'Olá!', '2026-12-11T10:00:00.000Z');
    await seedMessage(a.convId, a.leadId, 'm2', 'lead', 'Quanto custa?', '2026-12-11T10:05:00.000Z');
    await seedMessage(b.convId, b.leadId, 'm3', 'lead', 'Tem desconto?', '2026-12-12T09:00:00.000Z');

    const all = (await (await get('/api/site-sales/conversations')).json()) as { conversations: SalesConversationSummary[] };
    expect(all.conversations.map((c) => c.id)).toEqual(['conv-2', 'conv-1', 'conv-3']);
    expect(all.conversations[1]).toMatchObject({ businessName: 'Barbearia Alfa', lastMessage: { body: 'Quanto custa?', author: 'lead' }, botPaused: false, paid: false });
    expect(all.conversations[2]?.lastMessage).toBeNull();

    const waiting = (await (await get('/api/site-sales/conversations?filter=waiting')).json()) as { conversations: SalesConversationSummary[] };
    expect(waiting.conversations.map((c) => c.id)).toEqual(['conv-2']);
    expect(waiting.conversations[0]?.handoffReason).toBe('pediu desconto');

    const byName = (await (await get(`/api/site-sales/conversations?q=${encodeURIComponent('100%')}`)).json()) as { conversations: SalesConversationSummary[] };
    expect(byName.conversations.map((c) => c.id)).toEqual(['conv-2']);
    const byPhone = (await (await get('/api/site-sales/conversations?q=99999003')).json()) as { conversations: SalesConversationSummary[] };
    expect(byPhone.conversations.map((c) => c.id)).toEqual(['conv-3']);
  });

  it('opens one conversation with its messages, sales, payments and brief', async () => {
    const a = await seedLead(1, { stage: 'paid', lastInboundAt: new Date(Date.now() - 60_000).toISOString() });
    await seedMessage(a.convId, a.leadId, 'm1', 'bot', 'Oi\n\n[Botões do template: "Ver minha prévia" (https://demo.test/1)]', '2026-12-11T10:00:00.000Z');
    await seedMessage(a.convId, a.leadId, 'm2', 'lead', 'Gostei', '2026-12-11T10:05:00.000Z');
    await env.SITE_SALES.batch([
      env.SITE_SALES.prepare(
        `INSERT INTO sales (id, lead_id, product, list_price_cents, discount_cents, method, installments, paid_at, delivery_status, created_at)
         VALUES ('s1', ?, 'landing', 49700, 5000, 'pix', 1, '2026-12-11T11:00:00.000Z', 'collecting_data', '2026-12-11T10:30:00.000Z')`,
      ).bind(a.leadId),
      env.SITE_SALES.prepare(
        `INSERT INTO payments (id, lead_id, sale_id, kind, status, method, installments, base_amount_cents, charged_amount_cents, order_nsu, created_at)
         VALUES ('p1', ?, 's1', 'sale', 'paid', 'pix', 1, 44700, 44700, 'nsu-1', '2026-12-11T10:31:00.000Z')`,
      ).bind(a.leadId),
      env.SITE_SALES.prepare(`INSERT INTO site_briefs (lead_id, data, updated_at) VALUES (?, '{"horario":"9h às 19h"}', '2026-12-11T12:00:00.000Z')`).bind(a.leadId),
    ]);

    const res = await get('/api/site-sales/conversations/conv-1');
    expect(res.status).toBe(200);
    const detail = (await res.json()) as SalesConversationDetail;
    expect(detail.lead).toMatchObject({ businessName: 'Barbearia 1', stage: 'paid', demoUrl: 'https://demo.test/1', code: 'C1' });
    expect(detail.messages.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(detail.sales[0]).toMatchObject({ product: 'landing', listPriceCents: 49700, discountCents: 5000 });
    expect(detail.payments[0]).toMatchObject({ status: 'paid', method: 'pix', chargedAmountCents: 44700 });
    expect(detail.brief).toEqual({ horario: '9h às 19h' });
    expect(detail.windowOpen).toBe(true);
    expect(detail.adminUrl).toBe('https://site-sales.caiqueazevedo.com.br/admin/c/conv-1');

    const list = (await (await get('/api/site-sales/conversations')).json()) as { conversations: SalesConversationSummary[] };
    expect(list.conversations[0]?.paid).toBe(true);
  });

  it('answers 404 for a conversation that does not exist', async () => {
    expect((await get('/api/site-sales/conversations/nope')).status).toBe(404);
    expect((await post('/api/site-sales/conversations/nope/pause')).status).toBe(404);
  });

  it('pauses and resumes the bot, clearing the handoff and logging each change on the lead', async () => {
    await seedLead(1, { handoff: 'pediu humano' });
    const resumed = (await (await post('/api/site-sales/conversations/conv-1/resume')).json()) as SalesConversationDetail;
    expect(resumed.conversation).toMatchObject({ botPaused: false, handoff: null });

    const paused = (await (await post('/api/site-sales/conversations/conv-1/pause')).json()) as SalesConversationDetail;
    expect(paused.conversation.botPaused).toBe(true);

    const row = await env.SITE_SALES.prepare('SELECT bot_paused, handoff_reason FROM conversations WHERE id = ?').bind('conv-1').first();
    expect(row).toEqual({ bot_paused: 1, handoff_reason: null });
    const events = await env.SITE_SALES.prepare('SELECT description FROM lead_events WHERE lead_id = ? ORDER BY at, rowid').bind('lead-1').all<{ description: string }>();
    expect(events.results.map((e) => e.description)).toEqual(['Bot retomado pelo Caique no agent-hub', 'Bot pausado pelo Caique no agent-hub']);
  });

  it('keeps the WhatsApp window to 24 hours after the last inbound message', () => {
    const now = Date.parse('2026-12-16T12:00:00.000Z');
    expect(isWithinWindow(null, now)).toBe(false);
    expect(isWithinWindow('2026-12-15T12:00:01.000Z', now)).toBe(true);
    expect(isWithinWindow('2026-12-15T11:59:59.000Z', now)).toBe(false);
  });
});

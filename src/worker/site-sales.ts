import type {
  SalesConversationDetail,
  SalesConversationSummary,
  SalesMessage,
  SalesMessageAuthor,
  SalesPayment,
  SalesSale,
  SalesStage,
} from '../shared/types';

/**
 * Reads and pauses the site-sales pilot's WhatsApp conversations straight from its D1
 * (binding `SITE_SALES`). The schema is the site-sales repo's (apps/bot/migrations);
 * these queries follow its own `db/conversations.ts`, so a column renamed there breaks here.
 */

export const SUMMARY_LIMIT = 200;
export const THREAD_LIMIT = 200;
export const MAX_QUERY_LENGTH = 80;
export const WHATSAPP_WINDOW_MS = 24 * 60 * 60 * 1000;

interface SummaryRow {
  id: string;
  lead_id: string;
  business_name: string;
  phone: string;
  stage: SalesStage;
  bot_paused: number;
  handoff_reason: string | null;
  last_body: string | null;
  last_author: SalesMessageAuthor | null;
  last_at: string | null;
  last_activity_at: string;
  paid: number;
}

export async function listConversations(db: D1Database, options: { waitingOnly: boolean; query: string }): Promise<SalesConversationSummary[]> {
  const query = options.query.trim().slice(0, MAX_QUERY_LENGTH);
  const pattern = `%${query.replace(/[!%_]/g, (char) => `!${char}`)}%`;
  const { results } = await db
    .prepare(
      `SELECT c.id, c.lead_id, l.business_name, c.wa_phone AS phone, l.stage, c.bot_paused,
        c.handoff_reason, m.body AS last_body, m.author AS last_author, m.at AS last_at,
        COALESCE(m.at, c.created_at) AS last_activity_at,
        EXISTS (
          SELECT 1 FROM payments p
          WHERE p.lead_id = c.lead_id AND p.kind = 'sale' AND p.status IN ('paid', 'settled')
        ) AS paid
      FROM conversations c
      JOIN leads l ON l.id = c.lead_id
      LEFT JOIN messages m ON m.id = (
        SELECT id FROM messages WHERE conversation_id = c.id ORDER BY at DESC, rowid DESC LIMIT 1
      )
      WHERE (? = 0 OR c.bot_paused = 1)
        AND (? = '' OR l.business_name LIKE ? ESCAPE '!' OR c.wa_phone LIKE ? ESCAPE '!')
      ORDER BY last_activity_at DESC
      LIMIT ?`,
    )
    .bind(options.waitingOnly ? 1 : 0, query, pattern, pattern, SUMMARY_LIMIT)
    .all<SummaryRow>();
  return results.map((row) => ({
    id: row.id,
    leadId: row.lead_id,
    businessName: row.business_name,
    phone: row.phone,
    stage: row.stage,
    botPaused: row.bot_paused === 1,
    handoffReason: row.handoff_reason,
    lastMessage: row.last_body === null || row.last_author === null || row.last_at === null ? null : { body: row.last_body, author: row.last_author, at: row.last_at },
    lastActivityAt: row.last_activity_at,
    paid: row.paid === 1,
  }));
}

interface ConversationRow {
  id: string;
  lead_id: string;
  wa_phone: string;
  bot_paused: number;
  last_inbound_at: string | null;
  handoff_reason: string | null;
  handoff_at: string | null;
  created_at: string;
}

export function conversationRow(db: D1Database, id: string): Promise<ConversationRow | null> {
  return db.prepare('SELECT * FROM conversations WHERE id = ?').bind(id).first<ConversationRow>();
}

export function isWithinWindow(lastInboundAt: string | null, now: number): boolean {
  return lastInboundAt !== null && now - Date.parse(lastInboundAt) <= WHATSAPP_WINDOW_MS;
}

export async function conversationDetail(db: D1Database, id: string, now: number, siteSalesUrl: string): Promise<SalesConversationDetail | null> {
  const c = await conversationRow(db, id);
  if (!c) return null;
  const [lead, messages, sales, payments, brief] = await Promise.all([
    db
      .prepare('SELECT id, business_name, stage, neighborhood, code, demo_url FROM leads WHERE id = ?')
      .bind(c.lead_id)
      .first<{ id: string; business_name: string; stage: SalesStage; neighborhood: string | null; code: string; demo_url: string | null }>(),
    db
      .prepare(
        `SELECT id, direction, author, body, at FROM (
           SELECT id, direction, author, body, at, rowid AS r FROM messages WHERE conversation_id = ? ORDER BY at DESC, rowid DESC LIMIT ?
         ) ORDER BY at, r`,
      )
      .bind(c.id, THREAD_LIMIT)
      .all<SalesMessage>(),
    db
      .prepare('SELECT id, product, list_price_cents, discount_cents, delivery_status, paid_at FROM sales WHERE lead_id = ? ORDER BY created_at')
      .bind(c.lead_id)
      .all<{ id: string; product: SalesSale['product']; list_price_cents: number; discount_cents: number; delivery_status: string; paid_at: string | null }>(),
    db
      .prepare('SELECT id, kind, status, method, installments, charged_amount_cents, created_at, checkout_url FROM payments WHERE lead_id = ? ORDER BY created_at')
      .bind(c.lead_id)
      .all<{ id: string; kind: string; status: SalesPayment['status']; method: SalesPayment['method']; installments: number; charged_amount_cents: number; created_at: string; checkout_url: string | null }>(),
    db.prepare('SELECT data FROM site_briefs WHERE lead_id = ?').bind(c.lead_id).first<{ data: string }>(),
  ]);
  if (!lead) return null;
  return {
    conversation: {
      id: c.id,
      waPhone: c.wa_phone,
      botPaused: c.bot_paused === 1,
      handoff: c.handoff_reason !== null && c.handoff_at !== null ? { reason: c.handoff_reason, at: c.handoff_at } : null,
      lastInboundAt: c.last_inbound_at,
      createdAt: c.created_at,
    },
    lead: { id: lead.id, businessName: lead.business_name, stage: lead.stage, neighborhood: lead.neighborhood, code: lead.code, demoUrl: lead.demo_url },
    messages: messages.results,
    sales: sales.results.map((s) => ({ id: s.id, product: s.product, listPriceCents: s.list_price_cents, discountCents: s.discount_cents, deliveryStatus: s.delivery_status, paidAt: s.paid_at })),
    payments: payments.results.map((p) => ({
      id: p.id,
      kind: p.kind,
      status: p.status,
      method: p.method,
      installments: p.installments,
      chargedAmountCents: p.charged_amount_cents,
      createdAt: p.created_at,
      checkoutUrl: p.checkout_url,
    })),
    brief: parseBrief(brief?.data),
    windowOpen: isWithinWindow(c.last_inbound_at, now),
    adminUrl: `${siteSalesUrl.replace(/\/+$/, '')}/admin/c/${encodeURIComponent(c.id)}`,
  };
}

function parseBrief(data: string | undefined): Record<string, string> | null {
  if (data === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(data);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  } catch {
    return null;
  }
}

/**
 * Pauses or resumes the bot the way the site-sales admin does: the flag on the conversation
 * (resuming also clears the handoff) and a line in the lead's history. The bot reads the flag
 * before every answer, so nothing else needs telling.
 */
export async function setBotPaused(db: D1Database, c: ConversationRow, paused: boolean, now: number): Promise<void> {
  const at = new Date(now).toISOString();
  await db.batch([
    paused
      ? db.prepare('UPDATE conversations SET bot_paused = 1 WHERE id = ?').bind(c.id)
      : db.prepare('UPDATE conversations SET bot_paused = 0, handoff_reason = NULL, handoff_at = NULL WHERE id = ?').bind(c.id),
    db
      .prepare('INSERT INTO lead_events (id, lead_id, at, stage, description) VALUES (?, ?, ?, NULL, ?)')
      .bind(crypto.randomUUID(), c.lead_id, at, paused ? 'Bot pausado pelo Caique no agent-hub' : 'Bot retomado pelo Caique no agent-hub'),
  ]);
}

import { Hono } from 'hono';
import { requireAccess } from '../auth';
import type { HubEnv } from '../env';
import { conversationDetail, conversationRow, listConversations, setBotPaused } from '../site-sales';

/** The "Vendas" page: the site-sales pilot's WhatsApp conversations, read from its own D1. */
export const siteSalesRoutes = new Hono<HubEnv>();

siteSalesRoutes.use('*', requireAccess);

siteSalesRoutes.get('/conversations', async (c) => {
  const conversations = await listConversations(c.env.SITE_SALES, {
    waitingOnly: c.req.query('filter') === 'waiting',
    query: c.req.query('q') ?? '',
  });
  return c.json({ conversations });
});

siteSalesRoutes.get('/conversations/:id', async (c) => {
  const detail = await conversationDetail(c.env.SITE_SALES, c.req.param('id'), Date.now(), c.env.SITE_SALES_URL);
  if (!detail) return c.json({ error: 'Conversa não encontrada' }, 404);
  return c.json(detail);
});

for (const action of ['pause', 'resume'] as const) {
  siteSalesRoutes.post(`/conversations/:id/${action}`, async (c) => {
    const row = await conversationRow(c.env.SITE_SALES, c.req.param('id'));
    if (!row) return c.json({ error: 'Conversa não encontrada' }, 404);
    const now = Date.now();
    await setBotPaused(c.env.SITE_SALES, row, action === 'pause', now);
    return c.json((await conversationDetail(c.env.SITE_SALES, row.id, now, c.env.SITE_SALES_URL))!);
  });
}

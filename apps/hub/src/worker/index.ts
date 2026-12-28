import { Hono } from 'hono';
import type { Bindings, HubEnv } from './env';
import { sweep } from './maintenance';
import { apiRoutes } from './routes/api';
import { auditRoutes } from './routes/audits';
import { backlogRoutes } from './routes/backlog';
import { chatApiRoutes } from './routes/chat';
import { cockpitRoutes } from './routes/cockpit';
import { hookRoutes } from './routes/hooks';
import { ingestRoutes } from './routes/ingest';
import { segmentRoutes } from './routes/segments';
import { serviceRoutes } from './routes/services';
import { siteSalesRoutes } from './routes/site-sales';

export { FleetRoom } from './fleet-room';

export const app = new Hono<HubEnv>();

app.route('/ingest', ingestRoutes);
app.route('/hooks', hookRoutes);
app.route('/api/segments', segmentRoutes);
app.route('/api/services', serviceRoutes);
app.route('/api/cockpit', cockpitRoutes);
app.route('/api/audits', auditRoutes);
app.route('/api/site-sales', siteSalesRoutes);
app.route('/api', backlogRoutes);
app.route('/api', chatApiRoutes);
app.route('/api', apiRoutes);
app.notFound((c) => c.json({ error: 'Rota nao encontrada' }, 404));
app.onError((err, c) => {
  console.error('[agent-hub]', err);
  return c.json({ error: 'Erro interno' }, 500);
});

export default {
  fetch: app.fetch,
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(sweep(env.DB).then((r) => console.log('[agent-hub] sweep', r)));
  },
} satisfies ExportedHandler<Bindings>;

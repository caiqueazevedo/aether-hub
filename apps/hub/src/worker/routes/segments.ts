import { Hono } from 'hono';
import { requireAccess } from '../auth';
import { summarizeAll } from '../db';
import type { HubEnv, SegmentRow } from '../env';
import { pushToFleet } from '../fleet-room';
import { listSegments, NewSegment, SegmentPatch, segmentBySlug, slugifySegment, toSegment } from '../segments';

export const segmentRoutes = new Hono<HubEnv>();

segmentRoutes.use('*', requireAccess);

/** Every open dashboard gets the new list, so a second tab never shows a deleted segment. */
const broadcastSegments = (c: { executionCtx: { waitUntil(p: Promise<unknown>): void }; env: HubEnv['Bindings'] }) =>
  pushToFleet(c.executionCtx, c.env, async () => [{ kind: 'segments', segments: await listSegments(c.env.DB) }]);

segmentRoutes.get('/', async (c) => c.json({ segments: await listSegments(c.env.DB) }));

segmentRoutes.post('/', async (c) => {
  const parsed = NewSegment.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const { name, description, icon } = parsed.data;
  const slug = parsed.data.slug ?? slugifySegment(name);
  if (!slug) return c.json({ error: 'Nao foi possivel gerar um slug a partir do nome' }, 400);

  const now = Date.now();
  const row = await c.env.DB.prepare(
    `INSERT INTO segments (id, slug, name, description, icon, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (slug) DO NOTHING RETURNING *`,
  )
    .bind(crypto.randomUUID(), slug, name, description, icon, now, now)
    .first<SegmentRow>();
  if (!row) return c.json({ error: `Ja existe um segmento com o slug "${slug}"` }, 409);

  broadcastSegments(c);
  return c.json({ segment: toSegment(row) }, 201);
});

segmentRoutes.patch('/:slug', async (c) => {
  const current = await segmentBySlug(c.env.DB, c.req.param('slug'));
  if (!current) return c.json({ error: 'Segmento nao encontrado' }, 404);
  const parsed = SegmentPatch.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Corpo invalido', issues: parsed.error.issues }, 400);
  const p = parsed.data;

  // The slug is the URL; renaming keeps it so links and bookmarks survive.
  const row = await c.env.DB.prepare(
    `UPDATE segments SET name = COALESCE(?, name), description = COALESCE(?, description), icon = COALESCE(?, icon), updated_at = ?
     WHERE id = ? RETURNING *`,
  )
    .bind(p.name ?? null, p.description ?? null, p.icon ?? null, Date.now(), current.id)
    .first<SegmentRow>();

  broadcastSegments(c);
  return c.json({ segment: toSegment(row!) });
});

/** Deleting a segment never deletes agents: they and the segment's collectors go back to "Sem segmento". */
segmentRoutes.delete('/:slug', async (c) => {
  const current = await segmentBySlug(c.env.DB, c.req.param('slug'));
  if (!current) return c.json({ error: 'Segmento nao encontrado' }, 404);

  const now = Date.now();
  const [released] = await c.env.DB.batch([
    c.env.DB.prepare('UPDATE agents SET segment_id = NULL, updated_at = ? WHERE segment_id = ? RETURNING id').bind(now, current.id),
    c.env.DB.prepare('UPDATE collectors SET segment_id = NULL WHERE segment_id = ?').bind(current.id),
    c.env.DB.prepare('DELETE FROM segments WHERE id = ?').bind(current.id),
  ]);
  const releasedIds = new Set((released.results as { id: string }[]).map((r) => r.id));

  pushToFleet(c.executionCtx, c.env, async () => {
    const agents = releasedIds.size ? (await summarizeAll(c.env.DB)).filter((a) => releasedIds.has(a.id)) : [];
    return [{ kind: 'segments', segments: await listSegments(c.env.DB) }, ...agents.map((agent) => ({ kind: 'agent' as const, agent }))];
  });
  return c.json({ released: releasedIds.size });
});

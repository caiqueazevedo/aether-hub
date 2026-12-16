import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { AGENT_ACTIVITY_STATES, type AgentActivityState, type AgentProfile, type AgentProfileMedia } from '../../shared/agent-profile';
import { parseRange, safeName } from '../chat-media';
import { agentBySlug, summarize } from '../db';
import type { AgentRow, Bindings, HubEnv } from '../env';
import { pushToFleet } from '../fleet-room';
import { inspectMedia } from '../profile-media';

export const PROFILE_MEDIA_LIMIT = 8 * 1024 * 1024;
const limit = PROFILE_MEDIA_LIMIT;
const key = (id: string) => 'agent-profiles/' + id;
type MediaRow = Pick<AgentProfileMedia, 'id' | 'name' | 'size' | 'type'> & { state: AgentActivityState | null; duration: number | null };
type ProfileRow = {
  name: string; profile_role: string; primary_photo_id: string | null;
  activity_state: AgentActivityState | null; activity_expires_at: number | null; waiting: number;
};

async function respond(c: Context<HubEnv>, agent: AgentRow, changed = false) {
  const viewer = c.get('userEmail').trim().toLowerCase();
  const [details, media] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT name, profile_role, primary_photo_id, activity_state, activity_expires_at,
      EXISTS(SELECT 1 FROM chat_decisions d WHERE d.agent_id = agents.id AND d.answered_at IS NULL
        AND d.recipient = ? AND (d.room_id IS NULL OR EXISTS
        (SELECT 1 FROM chat_rooms r WHERE r.id = d.room_id AND r.owner = ?))) AS waiting
      FROM agents WHERE id = ?`).bind(viewer, viewer, agent.id),
    c.env.DB.prepare('SELECT * FROM agent_profile_media WHERE agent_id=? ORDER BY created_at, id').bind(agent.id),
  ]);
  const row = details.results[0] as ProfileRow;
  const now = Date.now();
  const profile: AgentProfile = {
    slug: agent.slug, name: row.name, role: row.profile_role, primaryPhotoId: row.primary_photo_id,
    photos: [], clips: {},
    activity: row.activity_state && row.activity_expires_at && row.activity_expires_at > now
      ? { state: row.activity_state, expiresAt: row.activity_expires_at, source: 'reported', live: true } : null,
  };
  if (row.waiting && (!profile.activity || profile.activity.state === 'idle')) {
    profile.activity = {
      state: 'waiting', source: 'decision', live: !!profile.activity,
      expiresAt: Math.min(profile.activity?.expiresAt ?? Infinity, now + 60_000),
    };
  }
  for (const item of media.results as MediaRow[]) {
    const { id, name, type, size } = item;
    const asset = { id, name, type, size, url: '/api/agents/' + agent.slug + '/profile/media/' + id };
    if (item.state) profile.clips[item.state] = { ...asset, durationSeconds: item.duration! };
    else profile.photos.push(asset);
  }
  if (changed) {
    pushToFleet(c.executionCtx, c.env, async () => [
      { kind: 'agent-profile', slug: agent.slug },
      ...(agent.name === row.name ? [] : [{ kind: 'agent' as const, agent: await summarize(c.env.DB, { ...agent, name: row.name }) }]),
    ]);
  }
  return c.json({ profile }, 200, { 'Cache-Control': 'private, no-store' });
}

// Mounted beneath apiRoutes' Access middleware, never under /ingest.
export const profileRoutes = new Hono<HubEnv>();
profileRoutes.use('*', async (c, next) => {
  const agent = await agentBySlug(c.env.DB, c.req.param('slug')!);
  if (!agent) return c.json({ error: 'Agente não encontrado' }, 404);
  c.set('agent', agent);
  return next();
});
profileRoutes.get('/', (c) => respond(c, c.get('agent')));

const Patch = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  role: z.string().trim().max(120).optional(),
  primaryPhotoId: z.string().uuid().nullable().optional(),
}).strict();
profileRoutes.patch('/', async (c) => {
  const agent = c.get('agent');
  const result = Patch.safeParse(await c.req.json().catch(() => null));
  if (!result.success || !Object.keys(result.data).length) return c.json({ error: 'Perfil inválido' }, 400);
  const { name, role, primaryPhotoId: photo } = result.data;
  const updated = await c.env.DB.prepare(`UPDATE agents SET name=COALESCE(?, name), profile_role=COALESCE(?, profile_role),
    primary_photo_id=CASE WHEN ? THEN ? ELSE primary_photo_id END, updated_at=?
    WHERE id=? AND (? IS NULL OR EXISTS (SELECT 1 FROM agent_profile_media WHERE agent_id=agents.id AND id=? AND state IS NULL))`)
    .bind(name ?? null, role ?? null, photo !== undefined ? 1 : 0, photo ?? null, Date.now(), agent.id, photo ?? null, photo ?? null).run();
  if (!updated.meta.changes) return c.json({ error: 'Foto inválida' }, 400);
  return respond(c, agent, true);
});

type WaitUntil = { waitUntil(promise: Promise<unknown>): void };
export type ProfileUpload = { bytes: Uint8Array; name: string; type: string; kind: 'photo' | 'clip'; state: AgentActivityState | null };
export type ProfileUploadResult = { id: string } | { status: 409 | 413 | 415; error: string };

function cleanup(ctx: WaitUntil, env: Bindings, id: string) {
  ctx.waitUntil(env.DESIGNS.delete(key(id)).catch(() => console.error('Falha ao limpar mídia', id)));
}

export async function storeProfileMedia(ctx: WaitUntil, env: Bindings, agent: AgentRow, upload: ProfileUpload): Promise<ProfileUploadResult> {
  const { bytes, name, type, kind } = upload;
  if (bytes.length > limit) return { status: 413, error: 'Máximo de 8 MiB' };
  const checked = inspectMedia(bytes, type, kind);
  if (!checked) return { status: 415, error: 'Use JPG, PNG, WebP ou vídeo MP4/WebM de 5 a 10 segundos' };
  const slot = kind === 'clip' ? upload.state : null;
  const id = crypto.randomUUID();
  await env.DESIGNS.put(key(id), bytes);
  const db = env.DB;
  // Serialize replacements and quota checks within D1. Only delete the exact old R2 object.
  try {
    const [removed, inserted] = await db.batch<{ id: string }>([
      db.prepare('DELETE FROM agent_profile_media WHERE agent_id=? AND state=? RETURNING id').bind(agent.id, slot),
      db.prepare(`INSERT INTO agent_profile_media (id,agent_id,state,name,type,size,duration,created_at)
        SELECT ?,?,?,?,?,?,?,? WHERE ? IS NOT NULL OR
          (SELECT count(*) FROM agent_profile_media WHERE agent_id=? AND state IS NULL)<12 RETURNING id`)
        .bind(id, agent.id, slot, safeName(name, type), type, bytes.length, checked.duration, Date.now(), slot, agent.id),
      db.prepare(`UPDATE agents SET primary_photo_id=? WHERE id=? AND primary_photo_id IS NULL AND ? IS NULL
        AND EXISTS (SELECT 1 FROM agent_profile_media WHERE id=?)`).bind(id, agent.id, slot, id),
    ]);
    if (!inserted.results.length) {
      cleanup(ctx, env, id);
      return { status: 409, error: 'Limite de 12 fotos' };
    }
    for (const old of removed.results) cleanup(ctx, env, old.id);
  } catch (error) {
    cleanup(ctx, env, id);
    throw error;
  }
  return { id };
}

profileRoutes.post('/media', bodyLimit({ maxSize: limit + 65536, onError: c => c.json({ error: 'Arquivo muito grande' }, 413) }), async (c) => {
  const agent = c.get('agent');
  const form = await c.req.formData().catch(() => null);
  const file = form?.get('file');
  const kind = form?.get('kind');
  const state = z.enum(AGENT_ACTIVITY_STATES).safeParse(form?.get('state'));
  if (!(file instanceof File) || !(kind === 'photo' || (kind === 'clip' && state.success))) {
    return c.json({ error: 'Informe arquivo, tipo e ação do vídeo' }, 400);
  }
  if (file.size > limit) return c.json({ error: 'Máximo de 8 MiB' }, 413);
  const stored = await storeProfileMedia(c.executionCtx, c.env, agent, {
    bytes: new Uint8Array(await file.arrayBuffer()), name: file.name, type: file.type, kind,
    state: kind === 'clip' && state.success ? state.data : null,
  });
  if ('error' in stored) return c.json({ error: stored.error }, stored.status);
  return respond(c, agent, true);
});

profileRoutes.delete('/media/:id', async (c) => {
  const agent = c.get('agent');
  const id = c.req.param('id');
  const db = c.env.DB;
  const [deleted] = await db.batch([
    db.prepare('DELETE FROM agent_profile_media WHERE agent_id=? AND id=? RETURNING id').bind(agent.id, id),
    db.prepare(`UPDATE agents SET primary_photo_id=(SELECT id FROM agent_profile_media WHERE agent_id=? AND state IS NULL ORDER BY created_at,id LIMIT 1)
      WHERE id=? AND primary_photo_id=?`).bind(agent.id, agent.id, id),
  ]);
  if (!deleted.results.length) return c.json({ error: 'Mídia não encontrada' }, 404);
  cleanup(c.executionCtx, c.env, id);
  return respond(c, agent, true);
});

profileRoutes.get('/media/:id', async (c) => {
  const media = await c.env.DB.prepare('SELECT id,type,size FROM agent_profile_media WHERE agent_id=? AND id=?')
    .bind(c.get('agent').id, c.req.param('id')).first<MediaRow>();
  if (!media) return c.notFound();
  const headers = new Headers({
    'Content-Type': media.type, 'Cache-Control': 'private, no-store', 'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  const range = parseRange(c.req.header('Range') ?? null, media.size);
  if (range === 'invalid') {
    headers.set('Content-Range', 'bytes */' + media.size);
    return new Response(null, { status: 416, headers });
  }
  const object = await c.env.DESIGNS.get(key(media.id), range ? { range } : {});
  if (!object) return c.notFound();
  if (range) headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${media.size}`);
  headers.set('Content-Length', String(range?.length ?? media.size));
  return new Response(object.body, { status: range ? 206 : 200, headers });
});

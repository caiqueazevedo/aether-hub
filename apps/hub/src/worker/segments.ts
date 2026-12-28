import { z } from 'zod';
import { NO_SEGMENT, SEGMENT_ICONS, type Segment, type SegmentIcon } from '../shared/types';
import type { SegmentRow } from './env';

export function toSegment(row: SegmentRow): Segment {
  const icon = (SEGMENT_ICONS as readonly string[]).includes(row.icon) ? (row.icon as SegmentIcon) : 'folder';
  return { id: row.id, slug: row.slug, name: row.name, description: row.description, icon };
}

export async function listSegments(db: D1Database): Promise<Segment[]> {
  const { results } = await db.prepare('SELECT * FROM segments ORDER BY name COLLATE NOCASE').all<SegmentRow>();
  return results.map(toSegment);
}

export function segmentBySlug(db: D1Database, slug: string): Promise<SegmentRow | null> {
  return db.prepare('SELECT * FROM segments WHERE slug = ?').bind(slug).first<SegmentRow>();
}

export function slugifySegment(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
    .replace(/-$/, '');
}

const Slug = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,39}$/)
  // The pseudo-segment for agents without one owns this URL.
  .refine((s) => s !== NO_SEGMENT, { message: 'slug reservado' });

export const NewSegment = z.object({
  name: z.string().trim().min(1).max(40),
  slug: Slug.optional(),
  description: z.string().trim().max(200).default(''),
  icon: z.enum(SEGMENT_ICONS).default('folder'),
});

export const SegmentPatch = z
  .object({
    name: z.string().trim().min(1).max(40).optional(),
    description: z.string().trim().max(200).optional(),
    icon: z.enum(SEGMENT_ICONS).optional(),
  })
  .refine((p) => Object.keys(p).length > 0, { message: 'nada para alterar' });

/** `segment` as sent by a client: a slug, null to release, or absent to leave untouched. */
export const SegmentRef = z.string().min(1).nullable().optional();

export type SegmentResolution = { ok: true; id: string | null | undefined } | { ok: false; error: string };

/** Turns a segment slug from a request into the id to store; an unknown slug is an error, never a silent release. */
export async function resolveSegment(db: D1Database, ref: string | null | undefined): Promise<SegmentResolution> {
  if (ref === undefined) return { ok: true, id: undefined };
  if (ref === null) return { ok: true, id: null };
  const row = await segmentBySlug(db, ref);
  return row ? { ok: true, id: row.id } : { ok: false, error: `segmento "${ref}" nao existe` };
}

import { z } from 'zod';

/** `parent` as sent by a client: a slug, null to detach, or absent to leave untouched. */
export const ParentRef = z.string().min(1).nullable().optional();

/** Deeper than any real team; only a corrupted chain gets here. */
const MAX_DEPTH = 64;

/**
 * Why `slug` cannot answer to `parent`, or null when it can. Walking up from
 * the parent catches a cycle before it is stored: the graph lays the segment
 * out top-down and a loop has no top.
 */
export async function parentError(db: D1Database, slug: string, parent: string | null | undefined): Promise<string | null> {
  if (parent == null) return null;
  if (parent === slug) return 'um agente nao pode ser superior de si mesmo';
  let current: string | null = parent;
  for (let depth = 0; current !== null && depth < MAX_DEPTH; depth++) {
    const row: { parent_slug: string | null; archived_at: number | null } | null = await db
      .prepare('SELECT parent_slug, archived_at FROM agents WHERE slug = ?')
      .bind(current)
      .first<{ parent_slug: string | null; archived_at: number | null }>();
    if (!row || (depth === 0 && row.archived_at !== null)) return depth === 0 ? `agente "${parent}" nao existe` : null;
    if (row.parent_slug === slug) return `"${parent}" ja responde a este agente`;
    current = row.parent_slug;
  }
  return null;
}

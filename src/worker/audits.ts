import { z } from 'zod';
import {
  AUDIT_CATEGORIES,
  type AuditCategoryId,
  RESPONSIVE_PRESETS,
  type AuditCategoryScore,
  type AuditOptions,
  type AuditReport,
  type AuditRun,
  type AuditRunner,
  type AuditSite,
} from '../shared/types';
import { slugifySegment } from './segments';

// Site audits. The auditor needs a real browser (Playwright, Lighthouse,
// axe-core), which a Worker cannot run, so the hub queues runs and keeps the
// results; scripts/audit-runner.mjs on the owner's PC claims each run, runs the
// auditor CLI and posts back its log and report.json.

/** D1 keeps a row up to 2 MB; the runner trims a bigger report before sending. */
export const MAX_REPORT_BYTES = 1_900_000;
const LOG_TAIL = 40;
const LINE_MAX = 300;

export interface AuditSiteRow {
  id: string;
  slug: string;
  name: string;
  url: string;
  start_command: string | null;
  cwd: string | null;
  options: string;
  created_at: number;
  updated_at: number;
}

export interface AuditRunRow {
  id: string;
  site_id: string;
  status: AuditRun['status'];
  origin: AuditRun['origin'];
  requested_by: string;
  options: string;
  runner_id: string | null;
  cancel_requested: number;
  log_tail: string;
  error: string | null;
  score: number | null;
  grade: string | null;
  mode: string | null;
  pages: number | null;
  categories: string;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  updated_at: number;
}

type RunWithJoins = AuditRunRow & { site_slug: string; runner_slug: string | null };

const CATEGORY_IDS = AUDIT_CATEGORIES.map((c) => c.id) as [AuditCategoryId, ...AuditCategoryId[]];

const pcPath = z.string().trim().min(1).max(300).optional();

export const AdsenseOptionsSchema = z
  .object({
    phase: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
    publisherId: z
      .string()
      .trim()
      .regex(/^(ca-)?pub-\d{10,20}$/, 'Use o formato ca-pub-0000000000000000')
      .optional(),
    searchConsole: pcPath,
    review: pcPath,
  })
  .strict();

export const AuditOptionsSchema = z
  .object({
    maxPages: z.number().int().min(1).max(500).optional(),
    responsive: z.enum(RESPONSIVE_PRESETS).optional(),
    categories: z.array(z.enum(CATEGORY_IDS)).max(CATEGORY_IDS.length).optional(),
    lighthouse: z.boolean().optional(),
    ai: z.boolean().optional(),
    externalLinks: z.boolean().optional(),
    adsense: AdsenseOptionsSchema.optional(),
  })
  .strict();

const httpUrl = z
  .string()
  .trim()
  .max(500)
  .refine((value) => {
    try {
      return ['http:', 'https:'].includes(new URL(value).protocol);
    } catch {
      return false;
    }
  }, 'Use um endereço http:// ou https://');

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null));

export const NewSite = z.object({
  name: z.string().trim().min(1).max(80),
  url: httpUrl,
  startCommand: optionalText(300),
  cwd: optionalText(300),
  options: AuditOptionsSchema.default({}),
});

export const SitePatch = z
  .object({
    name: z.string().trim().min(1).max(80),
    url: httpUrl,
    startCommand: optionalText(300),
    cwd: optionalText(300),
    options: AuditOptionsSchema,
  })
  .partial();

const Check = z.looseObject({ id: z.string(), title: z.string(), weight: z.number(), score: z.number().nullable() });

export const ReportSchema = z.looseObject({
  url: z.string().max(2000),
  mode: z.string().max(40).optional(),
  pagesAudited: z.array(z.looseObject({ url: z.string() })).optional(),
  overall: z.looseObject({ score: z.number().nullable(), grade: z.string().max(4) }),
  weights: z.record(z.string(), z.number()).optional(),
  categories: z.array(z.looseObject({ id: z.string().max(40), name: z.string().max(80), score: z.number().nullable(), checks: z.array(Check) })).max(40),
  improvements: z.array(z.looseObject({ id: z.string(), title: z.string(), category: z.string() })).optional(),
});

export const LogLines = z.object({ lines: z.array(z.string()).max(200) });

export const RunResult = z.union([
  z.object({ report: ReportSchema }),
  z.object({ error: z.string().trim().min(1).max(4000), cancelled: z.boolean().optional() }),
]);

export const ImportBody = z.object({ site: z.string().optional(), report: ReportSchema });

function parseJson<T>(text: string | null, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

export function toRun(row: RunWithJoins): AuditRun {
  return {
    id: row.id,
    siteSlug: row.site_slug,
    status: row.status,
    origin: row.origin,
    requestedBy: row.requested_by,
    options: parseJson<AuditOptions>(row.options, {}),
    cancelRequested: row.cancel_requested === 1,
    runner: row.runner_slug,
    logTail: parseJson<string[]>(row.log_tail, []),
    error: row.error,
    score: row.score,
    grade: row.grade,
    mode: row.mode,
    pages: row.pages,
    categories: parseJson<AuditCategoryScore[]>(row.categories, []),
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function toSite(row: AuditSiteRow, lastRun: AuditRun | null, lastScored: AuditRun | null): AuditSite {
  return {
    slug: row.slug,
    name: row.name,
    url: row.url,
    startCommand: row.start_command,
    cwd: row.cwd,
    options: parseJson<AuditOptions>(row.options, {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastRun,
    lastScored,
  };
}

const RUN_SELECT = `SELECT r.*, s.slug AS site_slug, a.slug AS runner_slug
  FROM audit_runs r JOIN audit_sites s ON s.id = r.site_id LEFT JOIN agents a ON a.id = r.runner_id`;

export async function runById(db: D1Database, id: string): Promise<AuditRun | null> {
  const row = await db.prepare(`${RUN_SELECT} WHERE r.id = ?`).bind(id).first<RunWithJoins>();
  return row ? toRun(row) : null;
}

export async function runRowById(db: D1Database, id: string): Promise<AuditRunRow | null> {
  return db.prepare('SELECT * FROM audit_runs WHERE id = ?').bind(id).first<AuditRunRow>();
}

export async function siteRowBySlug(db: D1Database, slug: string): Promise<AuditSiteRow | null> {
  return db.prepare('SELECT * FROM audit_sites WHERE slug = ?').bind(slug).first<AuditSiteRow>();
}

export async function siteRowById(db: D1Database, id: string): Promise<AuditSiteRow | null> {
  return db.prepare('SELECT * FROM audit_sites WHERE id = ?').bind(id).first<AuditSiteRow>();
}

export async function listRuns(db: D1Database, opts: { siteId?: string; limit?: number } = {}): Promise<AuditRun[]> {
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 200);
  const stmt = opts.siteId
    ? db.prepare(`${RUN_SELECT} WHERE r.site_id = ? ORDER BY r.created_at DESC LIMIT ?`).bind(opts.siteId, limit)
    : db.prepare(`${RUN_SELECT} ORDER BY r.created_at DESC LIMIT ?`).bind(limit);
  const { results } = await stmt.all<RunWithJoins>();
  return results.map(toRun);
}

async function siteWithRuns(db: D1Database, row: AuditSiteRow): Promise<AuditSite> {
  const [last, scored] = await db.batch<RunWithJoins>([
    db.prepare(`${RUN_SELECT} WHERE r.site_id = ? ORDER BY r.created_at DESC LIMIT 1`).bind(row.id),
    db.prepare(`${RUN_SELECT} WHERE r.site_id = ? AND r.status = 'done' ORDER BY r.finished_at DESC LIMIT 1`).bind(row.id),
  ]);
  return toSite(row, last.results[0] ? toRun(last.results[0]) : null, scored.results[0] ? toRun(scored.results[0]) : null);
}

export async function siteBySlug(db: D1Database, slug: string): Promise<AuditSite | null> {
  const row = await siteRowBySlug(db, slug);
  return row ? siteWithRuns(db, row) : null;
}

export async function overview(db: D1Database, now: number) {
  const [sites, runners] = await db.batch([
    db.prepare('SELECT * FROM audit_sites ORDER BY name COLLATE NOCASE'),
    db.prepare(
      `SELECT a.slug, a.name, r.seen_at FROM audit_runners r JOIN agents a ON a.id = r.agent_id
       WHERE r.seen_at > ? ORDER BY r.seen_at DESC`,
    ).bind(now - 7 * 86_400_000),
  ]);
  return {
    sites: await Promise.all((sites.results as unknown as AuditSiteRow[]).map((row) => siteWithRuns(db, row))),
    runs: await listRuns(db, { limit: 30 }),
    runners: (runners.results as unknown as { slug: string; name: string; seen_at: number }[]).map(
      (r): AuditRunner => ({ slug: r.slug, name: r.name, seenAt: r.seen_at }),
    ),
  };
}

export async function uniqueSiteSlug(db: D1Database, name: string, url: string): Promise<string> {
  let base = slugifySegment(name);
  if (!base) {
    try {
      base = slugifySegment(new URL(url).hostname);
    } catch {
      base = '';
    }
  }
  base ||= 'site';
  for (let i = 1; i < 100; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    if (!(await siteRowBySlug(db, slug))) return slug;
  }
  return `${base}-${crypto.randomUUID().slice(0, 6)}`;
}

export async function insertSite(
  db: D1Database,
  input: { name: string; url: string; startCommand: string | null; cwd: string | null; options: AuditOptions },
  now: number,
): Promise<AuditSiteRow> {
  const slug = await uniqueSiteSlug(db, input.name, input.url);
  const row = await db
    .prepare(
      `INSERT INTO audit_sites (id, slug, name, url, start_command, cwd, options, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    )
    .bind(crypto.randomUUID(), slug, input.name, input.url, input.startCommand, input.cwd, JSON.stringify(input.options), now, now)
    .first<AuditSiteRow>();
  return row!;
}

/** The same address with or without a trailing slash or `www.` is the same site. */
export function normalizeUrl(value: string): string {
  try {
    const u = new URL(value);
    const host = u.host.replace(/^www\./, '');
    const path = u.pathname.replace(/\/+$/, '');
    return `${u.protocol}//${host}${path}`.toLowerCase();
  } catch {
    return value.trim().toLowerCase();
  }
}

export async function siteByUrl(db: D1Database, url: string): Promise<AuditSiteRow | null> {
  const { results } = await db.prepare('SELECT * FROM audit_sites').all<AuditSiteRow>();
  const want = normalizeUrl(url);
  return results.find((s) => normalizeUrl(s.url) === want) ?? null;
}

export function siteNameFromUrl(url: string): string {
  try {
    const u = new URL(url);
    return u.host.replace(/^www\./, '');
  } catch {
    return 'Site';
  }
}

/** What lists show without parsing the whole report. */
export function summarizeReport(report: AuditReport) {
  const weights = report.weights ?? {};
  const categories: AuditCategoryScore[] = report.categories.map((c) => ({
    id: c.id,
    name: c.name,
    score: c.score === null ? null : Math.round(c.score),
    grade: c.grade ?? gradeFor(c.score),
    weight: typeof c.weight === 'number' ? c.weight : (weights[c.id] ?? null),
  }));
  return {
    score: report.overall.score === null ? null : Math.round(report.overall.score),
    grade: report.overall.grade,
    mode: report.mode ?? null,
    pages: report.pagesAudited?.length ?? null,
    categories,
  };
}

export function gradeFor(score: number | null | undefined): string {
  if (score === null || score === undefined) return '-';
  if (score >= 90) return 'A';
  if (score >= 75) return 'B';
  if (score >= 60) return 'C';
  if (score >= 40) return 'D';
  return 'E';
}

/** Drops what only makes sense on the PC that ran it (its output folder). */
export function storableReport(report: Record<string, unknown>): { json: string; bytes: number } {
  const { outputDir: _outputDir, ...rest } = report;
  const json = JSON.stringify(rest);
  return { json, bytes: new TextEncoder().encode(json).length };
}

export function appendLog(current: string, lines: string[]): string {
  const clean = lines
    .map((line) => line.replace(/\u001b\[[0-9;]*m/g, '').replace(/\s+$/, ''))
    .filter((line) => line.trim())
    .map((line) => (line.length > LINE_MAX ? `${line.slice(0, LINE_MAX)}…` : line));
  return JSON.stringify([...parseJson<string[]>(current, []), ...clean].slice(-LOG_TAIL));
}

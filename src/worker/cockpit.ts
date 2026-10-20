import { z } from 'zod';
import {
  TIERS,
  type NightSummary,
  type OpsAlert,
  type OpsEvent,
  type OpsSection,
  type OpsView,
  type Portfolio,
  type PortfolioApp,
} from '../shared/types';

// The cockpit's data comes from the owner's PC (scripts/cockpit-sync.mjs): the
// Worker cannot read the disk, so the PC pushes and D1 keeps the last state.

// --- Portfolio --------------------------------------------------------------

const text = (max: number) => z.string().max(max);

export const PortfolioReport = z.object({
  apps: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
        name: text(120).min(1),
        parent: text(64).nullable(),
        tier: z.enum(TIERS),
        front: text(64).nullable(),
        status: text(40),
        path: text(1000),
        docs: text(300).nullable(),
        resume: text(1000).nullable(),
        openTasks: z.number().int().min(0),
        doneTasks: z.number().int().min(0),
        testsTotal: z.number().int().min(0),
        testsTested: z.number().int().min(0),
        nextTask: text(300).nullable(),
        lastCommit: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
        tierAt: text(10).nullable(),
      }),
    )
    .max(300),
});
export type PortfolioReport = z.infer<typeof PortfolioReport>;

interface PortfolioRow {
  id: string;
  name: string;
  parent: string | null;
  tier: PortfolioApp['tier'];
  front: string | null;
  status: string;
  path: string;
  docs: string | null;
  resume: string | null;
  open_tasks: number;
  done_tasks: number;
  tests_total: number;
  tests_tested: number;
  next_task: string | null;
  last_commit: string | null;
  tier_at: string | null;
  reported_at: number;
}

/** The sync sends every app each time, so the report replaces the table: an app deleted from the backlog disappears here too. */
export async function replacePortfolio(db: D1Database, report: PortfolioReport, now: number): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM portfolio_apps'),
    ...report.apps.map((a) =>
      db
        .prepare(
          `INSERT INTO portfolio_apps (id, name, parent, tier, front, status, path, docs, resume, open_tasks, done_tasks,
             tests_total, tests_tested, next_task, last_commit, tier_at, reported_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(a.id, a.name, a.parent, a.tier, a.front, a.status, a.path, a.docs, a.resume, a.openTasks, a.doneTasks,
          a.testsTotal, a.testsTested, a.nextTask, a.lastCommit, a.tierAt, now),
    ),
  ]);
}

export async function readPortfolio(db: D1Database): Promise<Portfolio> {
  const { results } = await db.prepare('SELECT * FROM portfolio_apps ORDER BY name COLLATE NOCASE').all<PortfolioRow>();
  return {
    reportedAt: results.length ? Math.max(...results.map((r) => r.reported_at)) : null,
    apps: results.map((r) => ({
      id: r.id,
      name: r.name,
      parent: r.parent,
      tier: r.tier,
      front: r.front,
      status: r.status,
      path: r.path,
      docs: r.docs,
      resume: r.resume,
      openTasks: r.open_tasks,
      doneTasks: r.done_tasks,
      testsTotal: r.tests_total,
      testsTested: r.tests_tested,
      nextTask: r.next_task,
      lastCommit: r.last_commit,
      tierAt: r.tier_at,
    })),
  };
}

// --- Operations panels ------------------------------------------------------

/** Above this, a snapshot is refused: the night panel sends a few dozen KB. */
export const MAX_SNAPSHOT_BYTES = 512 * 1024;
/** No snapshot for this long means the panel or the sync is down. */
export const STALE_SNAPSHOT_MS = 90_000;
/** A running node whose progress stands still this long is stuck. */
export const STUCK_MS = 15 * 60_000;
/** The pod is up and its GPU idles for this long: money burning. */
export const GPU_IDLE_MS = 20 * 60_000;
export const GPU_IDLE_PCT = 5;
/** The timeline keeps two weeks. */
export const OPS_EVENT_RETENTION_MS = 14 * 86_400_000;

const OpsNodeSchema = z.object({
  id: text(200).min(1),
  parent: text(200).nullable(),
  kind: text(40),
  name: text(300),
  activity: text(2000).default(''),
  status: text(40),
  progress: z.number().nullable().default(null),
  started: z.number().nullable().default(null),
  elapsed_s: z.number().nullable().default(null),
  eta_s: z.number().nullable().default(null),
  note: text(2000).default(''),
  queue: z.array(text(500)).max(100).default([]),
  details: z.array(text(500)).max(100).default([]),
});

export const OpsReport = z.object({
  takenAt: z.number(),
  tree: z.object({ root: text(200), nodes: z.array(OpsNodeSchema).max(500) }).nullable(),
  sections: z
    .record(z.string().max(40), z.object({ value: z.unknown(), error: z.string().max(1000).nullable(), at: z.number().nullable() }))
    .default({}),
});
export type OpsReport = z.infer<typeof OpsReport>;

/** What the alerts carry from one snapshot to the next. */
export interface OpsMeta {
  /** Per node: the last progress seen and since when it stands there. */
  progress: Record<string, { value: number; since: number }>;
  gpuIdleSince: number | null;
}

const EMPTY_META: OpsMeta = { progress: {}, gpuIdleSince: null };

interface GpuValue {
  ok?: boolean;
  gpus?: { util_pct?: number }[];
}

/** Reads the night panel's sections; another source simply has no GPU and never raises that alert. */
function gpuIdleNow(sections: Record<string, OpsSection>): boolean {
  const gpu = sections.gpu?.value as GpuValue | undefined;
  const services = sections.services?.value as { up?: boolean }[] | undefined;
  if (!gpu?.ok || !gpu.gpus?.length) return false;
  const podUp = Array.isArray(services) && services.some((s) => s.up);
  return podUp && gpu.gpus.every((g) => (g.util_pct ?? 100) < GPU_IDLE_PCT);
}

export function nextMeta(prev: OpsMeta, report: OpsReport, now: number): OpsMeta {
  const progress: OpsMeta['progress'] = {};
  for (const n of report.tree?.nodes ?? []) {
    if (n.progress == null) continue;
    const before = prev.progress[n.id];
    progress[n.id] = before && before.value === n.progress ? before : { value: n.progress, since: now };
  }
  const idle = gpuIdleNow(report.sections);
  return { progress, gpuIdleSince: idle ? (prev.gpuIdleSince ?? now) : null };
}

const minutes = (ms: number) => Math.round(ms / 60_000);

/** What needs the owner now. Pure: the read path and the ingest path both use it. */
export function detectAlerts(report: OpsReport | null, meta: OpsMeta, reportedAt: number | null, now: number): OpsAlert[] {
  const alerts: OpsAlert[] = [];
  if (reportedAt != null && now - reportedAt > STALE_SNAPSHOT_MS) {
    alerts.push({ kind: 'stale', level: 'warn', nodeId: null, message: `Sem notícias do painel há ${minutes(now - reportedAt)} min`, since: reportedAt });
  }
  for (const n of report?.tree?.nodes ?? []) {
    if (n.status === 'falhou') {
      alerts.push({ kind: 'failed', level: 'error', nodeId: n.id, message: `${n.name}: falhou${n.activity ? ` · ${n.activity}` : ''}`, since: report!.takenAt });
    } else if (n.status === 'rodando' && n.progress != null && n.progress < 100) {
      const p = meta.progress[n.id];
      if (p && now - p.since >= STUCK_MS) {
        alerts.push({ kind: 'stuck', level: 'warn', nodeId: n.id, message: `${n.name}: parado em ${n.progress}% há ${minutes(now - p.since)} min`, since: p.since });
      }
    }
  }
  if (meta.gpuIdleSince != null && now - meta.gpuIdleSince >= GPU_IDLE_MS) {
    alerts.push({
      kind: 'gpu-idle',
      level: 'warn',
      nodeId: null,
      message: `Pod ligado com a GPU ociosa há ${minutes(now - meta.gpuIdleSince)} min`,
      since: meta.gpuIdleSince,
    });
  }
  return alerts;
}

type NewEvent = Omit<OpsEvent, 'id' | 'source'>;

/** Status changes between two trees. The first snapshot of a source only sets the baseline. */
export function diffTree(prev: OpsReport['tree'] | null, next: OpsReport['tree'], at: number): NewEvent[] {
  if (!prev || !next) return [];
  const before = new Map(prev.nodes.map((n) => [n.id, n]));
  const out: NewEvent[] = [];
  for (const n of next.nodes) {
    if (n.kind === 'group') continue;
    const old = before.get(n.id);
    if (old?.status === n.status) continue;
    if (!old && n.status !== 'rodando') continue;
    if (n.status === 'falhou') out.push({ at, level: 'error', kind: 'failed', nodeId: n.id, message: `${n.name} falhou` });
    else if (n.status === 'concluído') out.push({ at, level: 'info', kind: 'finished', nodeId: n.id, message: `${n.name} concluiu` });
    else if (n.status === 'rodando') out.push({ at, level: 'info', kind: 'started', nodeId: n.id, message: `${n.name} começou` });
    else out.push({ at, level: 'info', kind: 'status', nodeId: n.id, message: `${n.name}: ${old?.status ?? '—'} → ${n.status}` });
  }
  return out;
}

/** Alerts that were not up in the previous snapshot become timeline entries too (stuck, GPU idle). */
function newAlertEvents(before: OpsAlert[], after: OpsAlert[], at: number): NewEvent[] {
  const key = (a: OpsAlert) => `${a.kind}:${a.nodeId ?? ''}`;
  const seen = new Set(before.map(key));
  return after
    .filter((a) => (a.kind === 'stuck' || a.kind === 'gpu-idle') && !seen.has(key(a)))
    .map((a) => ({ at, level: a.level, kind: 'alert', nodeId: a.nodeId, message: a.message }));
}

interface SnapshotRow {
  source: string;
  payload: string;
  meta: string;
  reported_at: number;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  try {
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export async function storeSnapshot(db: D1Database, source: string, report: OpsReport, now: number): Promise<void> {
  const row = await db.prepare('SELECT * FROM ops_snapshots WHERE source = ?').bind(source).first<SnapshotRow>();
  const prevReport = row ? parseJson<OpsReport | null>(row.payload, null) : null;
  const prevMeta = row ? parseJson<OpsMeta>(row.meta, EMPTY_META) : EMPTY_META;
  const meta = nextMeta(prevMeta, report, now);
  const events = [
    ...diffTree(prevReport?.tree ?? null, report.tree, now),
    ...(row ? newAlertEvents(detectAlerts(prevReport, prevMeta, null, now), detectAlerts(report, meta, null, now), now) : []),
  ];
  await db.batch([
    db
      .prepare(
        `INSERT INTO ops_snapshots (source, payload, meta, reported_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (source) DO UPDATE SET payload = excluded.payload, meta = excluded.meta, reported_at = excluded.reported_at`,
      )
      .bind(source, JSON.stringify(report), JSON.stringify(meta), now),
    ...events.map((e) =>
      db
        .prepare('INSERT INTO ops_events (source, at, level, kind, node_id, message) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(source, e.at, e.level, e.kind, e.nodeId, e.message),
    ),
  ]);
}

interface EventRow {
  id: number;
  source: string;
  at: number;
  level: OpsEvent['level'];
  kind: string;
  node_id: string | null;
  message: string;
}

const toEvent = (r: EventRow): OpsEvent => ({ id: r.id, source: r.source, at: r.at, level: r.level, kind: r.kind, nodeId: r.node_id, message: r.message });

export async function readOps(db: D1Database, source: string, now: number, eventLimit = 50): Promise<OpsView> {
  const [row, events] = await Promise.all([
    db.prepare('SELECT * FROM ops_snapshots WHERE source = ?').bind(source).first<SnapshotRow>(),
    db.prepare('SELECT * FROM ops_events WHERE source = ? ORDER BY at DESC, id DESC LIMIT ?').bind(source, eventLimit).all<EventRow>(),
  ]);
  const report = row ? parseJson<OpsReport | null>(row.payload, null) : null;
  const meta = row ? parseJson<OpsMeta>(row.meta, EMPTY_META) : EMPTY_META;
  return {
    source,
    reportedAt: row?.reported_at ?? null,
    takenAt: report?.takenAt ?? null,
    tree: report?.tree ?? null,
    sections: report?.sections ?? {},
    alerts: detectAlerts(report, meta, row?.reported_at ?? null, now),
    events: events.results.map(toEvent),
  };
}

/** The morning read: what finished, what failed and what alarmed since `since`. */
export async function nightSummary(db: D1Database, source: string, since: number, now: number): Promise<NightSummary> {
  const [{ results }, view] = await Promise.all([
    db.prepare('SELECT * FROM ops_events WHERE source = ? AND at >= ? ORDER BY at, id').bind(source, since).all<EventRow>(),
    readOps(db, source, now, 0),
  ]);
  const of = (kind: string) => results.filter((r) => r.kind === kind).map((r) => r.message);
  const root = view.tree?.nodes.find((n) => n.id === view.tree?.root);
  return {
    source,
    since,
    finished: of('finished'),
    failed: of('failed'),
    alerts: [...of('alert'), ...view.alerts.filter((a) => a.kind === 'stale').map((a) => a.message)],
    events: results.length,
    progress: root?.progress ?? null,
  };
}

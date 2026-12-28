// Pure pieces of scripts/cockpit-sync.mjs, kept apart so they can be tested
// without a hub, a disk or the night panel.

/** Windows paths inside the backlog's free-text `path` ("G:\a · G:\b (frontend/)"). */
export function appPaths(path) {
  return String(path ?? '')
    .split(' · ')
    .map((part) => part.match(/[A-Za-z]:\\[^·()<>]*/)?.[0].trim())
    .filter(Boolean);
}

/** The first open task, as the card shows it. */
export function nextOpenTask(tasks) {
  return (tasks ?? []).find((t) => !t.done)?.title ?? null;
}

const clip = (value, max) => (value == null ? null : String(value).slice(0, max));

/** One backlog file (G:\ai-workspace\backlog\apps\<id>.json) as the hub's PortfolioApp. */
export function toPortfolioApp(file, lastCommit = null) {
  const app = file.app ?? {};
  const tasks = file.tasks ?? [];
  const tests = file.tests ?? [];
  return {
    id: app.id,
    name: clip(app.name ?? app.id, 120),
    parent: app.parent ?? null,
    tier: app.tier ?? 'gaveta',
    front: app.front ?? null,
    status: clip(app.status ?? 'desconhecido', 40),
    path: clip(app.path ?? '', 1000),
    docs: clip(app.docs, 300),
    resume: clip(app.resume, 1000),
    openTasks: tasks.filter((t) => !t.done).length,
    doneTasks: tasks.filter((t) => t.done).length,
    testsTotal: tests.length,
    testsTested: tests.filter((t) => t.tested).length,
    nextTask: clip(nextOpenTask(tasks), 300),
    lastCommit,
    tierAt: clip(app.tierAt, 10),
  };
}

/** The newest of several YYYY-MM-DD dates (an app can live in more than one repo). */
export function newestDate(dates) {
  return dates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d ?? '')).sort().at(-1) ?? null;
}

// Raw sections that stay on the PC: `subagents` carries transcript excerpts, and
// `agents`/`tree` are already folded into the tree the hub receives.
const DROPPED_SECTIONS = new Set(['tree', 'subagents', 'agents', 'now']);

const toMs = (seconds) => (typeof seconds === 'number' ? Math.round(seconds * 1000) : null);

/**
 * The night panel's /api/status ({section: {value, error, at}, tree: {value: {root, nodes}}, now})
 * as the hub's ops report. The panel speaks seconds; the hub speaks milliseconds.
 */
export function toOpsReport(status) {
  const sections = {};
  for (const [key, section] of Object.entries(status ?? {})) {
    if (DROPPED_SECTIONS.has(key) || !section || typeof section !== 'object') continue;
    sections[key] = { value: section.value ?? null, error: section.error ?? null, at: toMs(section.at) };
  }
  const tree = status?.tree?.value;
  return {
    takenAt: toMs(status?.now) ?? Date.now(),
    tree: tree && Array.isArray(tree.nodes) ? { root: tree.root, nodes: tree.nodes } : null,
    sections,
  };
}

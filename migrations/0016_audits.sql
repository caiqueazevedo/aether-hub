-- Site audits. The Worker cannot run a browser, so the auditor CLI runs on the
-- owner's PC (scripts/audit-runner.mjs): it claims queued runs, streams its log
-- and posts the report.json back. Reports can also be imported by hand.

CREATE TABLE audit_sites (
  id TEXT PRIMARY KEY NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  -- Command that brings the site up when it is down, and where it runs on the PC.
  start_command TEXT,
  cwd TEXT,
  -- JSON: default options for each run (maxPages, responsive, categories, lighthouse, ai).
  options TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE audit_runs (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES audit_sites(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
  origin TEXT NOT NULL CHECK (origin IN ('hub', 'import')),
  requested_by TEXT NOT NULL DEFAULT '',
  options TEXT NOT NULL DEFAULT '{}',
  runner_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  log_tail TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  score INTEGER,
  grade TEXT,
  mode TEXT,
  pages INTEGER,
  -- JSON: [{ id, name, score, grade, weight }] so lists never parse whole reports.
  categories TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE INDEX audit_runs_site ON audit_runs(site_id, created_at);
CREATE INDEX audit_runs_queue ON audit_runs(status, created_at);

CREATE TABLE audit_reports (
  run_id TEXT PRIMARY KEY NOT NULL REFERENCES audit_runs(id) ON DELETE CASCADE,
  report TEXT NOT NULL
);

-- Each PC runner's last claim, so the page can say whether one is listening.
CREATE TABLE audit_runners (
  agent_id TEXT PRIMARY KEY NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  seen_at INTEGER NOT NULL
);

-- Cockpit: the portfolio (one row per app of the backlog JSONs, replaced whole on
-- each sync) and the operations panels pushed from the PC (the night panel first).

CREATE TABLE portfolio_apps (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  parent TEXT,
  tier TEXT NOT NULL CHECK (tier IN ('foco', 'manutencao', 'gaveta', 'quarentena', 'arquivo')),
  front TEXT,
  status TEXT NOT NULL,
  path TEXT NOT NULL DEFAULT '',
  docs TEXT,
  resume TEXT,
  open_tasks INTEGER NOT NULL DEFAULT 0,
  done_tasks INTEGER NOT NULL DEFAULT 0,
  tests_total INTEGER NOT NULL DEFAULT 0,
  tests_tested INTEGER NOT NULL DEFAULT 0,
  next_task TEXT,
  last_commit TEXT,
  tier_at TEXT,
  reported_at INTEGER NOT NULL
);

-- Latest snapshot per source. `meta` keeps what the alerts need across snapshots
-- (since when each node's progress stands still, since when the GPU idles).
CREATE TABLE ops_snapshots (
  source TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}',
  reported_at INTEGER NOT NULL
);

-- What changed between snapshots: the night's timeline.
CREATE TABLE ops_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  at INTEGER NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error')),
  kind TEXT NOT NULL,
  node_id TEXT,
  message TEXT NOT NULL
);

CREATE INDEX idx_ops_events_source_at ON ops_events (source, at);

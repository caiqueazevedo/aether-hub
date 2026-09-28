-- Timestamps are epoch milliseconds (INTEGER). Days are cut in America/Sao_Paulo
-- by the API, not here, so the schema stays timezone-free.

CREATE TABLE agents (
  id              TEXT PRIMARY KEY,
  slug            TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('runtime', 'claude-code')),
  project         TEXT NOT NULL DEFAULT '',
  description     TEXT NOT NULL DEFAULT '',
  controllable    INTEGER NOT NULL DEFAULT 1,
  desired_state   TEXT NOT NULL DEFAULT 'online' CHECK (desired_state IN ('online', 'paused', 'off')),
  -- Seconds without a signal before an always-on agent counts as offline.
  -- NULL for agents that only exist while they work (Willow, Claude Code).
  heartbeat_ttl_s INTEGER,
  last_seen_at    INTEGER,
  token_hash      TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE runs (
  id               TEXT PRIMARY KEY,
  agent_id         TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  external_id      TEXT NOT NULL,
  title            TEXT NOT NULL DEFAULT '',
  status           TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed', 'cancelled')),
  started_at       INTEGER NOT NULL,
  ended_at         INTEGER,
  last_event_at    INTEGER NOT NULL,
  input_tokens     INTEGER NOT NULL DEFAULT 0,
  output_tokens    INTEGER NOT NULL DEFAULT 0,
  cost_usd         REAL NOT NULL DEFAULT 0,
  summary          TEXT NOT NULL DEFAULT '',
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  UNIQUE (agent_id, external_id)
);

CREATE INDEX runs_agent_started ON runs (agent_id, started_at);
CREATE INDEX runs_running ON runs (status, last_event_at) WHERE status = 'running';

CREATE TABLE events (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id   TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  ts       INTEGER NOT NULL,
  type     TEXT NOT NULL CHECK (type IN ('stage', 'tool_call', 'tool_result', 'model_call', 'message', 'log', 'error', 'state')),
  level    TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('debug', 'info', 'warn', 'error')),
  message  TEXT NOT NULL,
  payload  TEXT
);

CREATE INDEX events_agent_ts ON events (agent_id, ts);
CREATE INDEX events_run_id ON events (run_id, id);
CREATE INDEX events_ts ON events (ts);

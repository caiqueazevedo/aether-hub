-- Long-running processes a supervisor agent (the Plantão) keeps up on the
-- owner's PC: what it last reported, and what the owner wants of each one.
-- Control is pulled: the supervisor reads `desired` and restart requests in
-- the answer to its next report.

CREATE TABLE services (
  agent_id             TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  name                 TEXT NOT NULL,
  label                TEXT NOT NULL,
  status               TEXT NOT NULL
                       CHECK (status IN ('stopped', 'waiting', 'starting', 'running', 'backoff', 'failed', 'external')),
  pid                  INTEGER,
  started_at           INTEGER,
  restarts             INTEGER NOT NULL DEFAULT 0,
  last_error           TEXT,
  -- 0: the hub offers restart only (the hub itself: stopping it from here leaves no way back).
  stoppable            INTEGER NOT NULL DEFAULT 1,
  log_tail             TEXT NOT NULL DEFAULT '[]', -- JSON array of the last lines
  desired              TEXT NOT NULL DEFAULT 'on' CHECK (desired IN ('on', 'off')),
  -- The owner can switch a service in the hub or on the PC; the newer wish wins.
  desired_at           INTEGER NOT NULL DEFAULT 0,
  restart_requested_at INTEGER,
  reported_at          INTEGER NOT NULL,
  PRIMARY KEY (agent_id, name)
);

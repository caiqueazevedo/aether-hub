-- A collector is one project's Claude Code hooks. It owns a token and reports
-- for every subagent that runs there; the hub creates one agent per agent_type
-- on first sight, so a single hook config covers all of the project's subagents.
CREATE TABLE collectors (
  id         TEXT PRIMARY KEY,
  slug       TEXT NOT NULL UNIQUE,
  project    TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- SubagentStart does not carry the task the subagent was given; the main
-- session's PreToolUse on the Agent tool does. Each call waits here until the
-- matching SubagentStart (same session and agent type, oldest first) claims it.
CREATE TABLE cc_pending_tasks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  TEXT NOT NULL,
  agent_type  TEXT NOT NULL,
  description TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);

CREATE INDEX cc_pending_lookup ON cc_pending_tasks (session_id, agent_type, id);

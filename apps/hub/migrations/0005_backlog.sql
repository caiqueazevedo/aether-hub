-- The team's backlog. A request is what the owner registers, however vague;
-- the team refines it (Tasks and Tech-lead, asking him when they must) into
-- one or more tasks on the board, which the team then works on its own.

CREATE TABLE requests (
  id         TEXT PRIMARY KEY, -- P-001, sequential
  project    TEXT NOT NULL,
  title      TEXT NOT NULL,
  brief      TEXT NOT NULL DEFAULT '',
  priority   INTEGER NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5),
  status     TEXT NOT NULL DEFAULT 'new'
             CHECK (status IN ('new', 'refining', 'needs_input', 'refined', 'failed', 'cancelled')),
  -- The open question for the owner while status = 'needs_input'.
  question   TEXT,
  -- Why the team gave up, while status = 'failed'.
  failure    TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX requests_status ON requests (status, created_at);

-- The conversation the request screen shows: the owner's answers, and what
-- Tasks and Tech-lead said to each other while refining. Append-only.
CREATE TABLE request_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  author     TEXT NOT NULL CHECK (author IN ('owner', 'tasks', 'tech-lead', 'system')),
  kind       TEXT NOT NULL CHECK (kind IN ('question', 'answer', 'note')),
  text       TEXT NOT NULL,
  at         INTEGER NOT NULL
);

CREATE INDEX request_messages_request ON request_messages (request_id, id);

-- The board. Status values are the team orchestrator's own.
CREATE TABLE tasks (
  id             TEXT PRIMARY KEY, -- T-001, sequential
  request_id     TEXT REFERENCES requests(id) ON DELETE SET NULL,
  project        TEXT NOT NULL,
  title          TEXT NOT NULL,
  brief          TEXT NOT NULL DEFAULT '',
  complexity     INTEGER CHECK (complexity BETWEEN 1 AND 5),
  areas          TEXT NOT NULL DEFAULT '[]', -- JSON array
  criteria       TEXT NOT NULL DEFAULT '[]', -- JSON array
  parent         TEXT,
  source         TEXT,
  priority       INTEGER NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5),
  status         TEXT NOT NULL DEFAULT 'backlog'
                 CHECK (status IN ('backlog', 'in_progress', 'done', 'blocked', 'split')),
  branch         TEXT,
  pr             TEXT,
  cost_usd       REAL NOT NULL DEFAULT 0,
  blocked_reason TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

CREATE INDEX tasks_status ON tasks (status, priority);
CREATE INDEX tasks_request ON tasks (request_id);

-- Chat issues are room-scoped records, independent of the team-owned Quadro.
-- A NULL room_id means Chat geral; the numeric ID is global and never reused.
CREATE TABLE chat_issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT REFERENCES chat_rooms(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  description TEXT NOT NULL,
  priority TEXT NOT NULL CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  type TEXT NOT NULL CHECK (type IN ('task', 'bug', 'improvement', 'feature')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done')),
  assignee TEXT,
  project_id TEXT,
  project_name TEXT,
  author_kind TEXT NOT NULL CHECK (author_kind IN ('human', 'agent')),
  author_name TEXT NOT NULL,
  due_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX chat_issues_room ON chat_issues(room_id, id DESC);

CREATE TABLE chat_issue_files (
  id TEXT PRIMARY KEY NOT NULL,
  issue_id INTEGER NOT NULL REFERENCES chat_issues(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes > 0),
  content_type TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX chat_issue_files_issue ON chat_issue_files(issue_id, created_at, id);

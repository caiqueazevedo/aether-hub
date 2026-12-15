-- A request for a decision from an authenticated person, in a specific chat.
CREATE TABLE chat_decisions (
  id TEXT PRIMARY KEY NOT NULL,
  room_id TEXT REFERENCES chat_rooms(id) ON DELETE CASCADE,
  issue_id INTEGER REFERENCES chat_issues(id) ON DELETE SET NULL,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  recipient TEXT NOT NULL,
  question TEXT NOT NULL CHECK (length(question) BETWEEN 1 AND 400),
  options TEXT NOT NULL,
  multiple INTEGER NOT NULL DEFAULT 0 CHECK (multiple IN (0, 1)),
  selection TEXT,
  answer_nonce TEXT,
  created_at INTEGER NOT NULL,
  answered_at INTEGER
);
CREATE INDEX chat_decisions_recipient ON chat_decisions(recipient, answered_at, created_at DESC);
CREATE INDEX chat_decisions_blockers ON chat_decisions(issue_id) WHERE answered_at IS NULL;
CREATE INDEX chat_decisions_scope ON chat_decisions(room_id, agent_id, created_at DESC);

-- Stable references permit writing both state and the chat message atomically.
ALTER TABLE chat_messages ADD COLUMN decision_asked TEXT REFERENCES chat_decisions(id) ON DELETE SET NULL;
ALTER TABLE chat_messages ADD COLUMN decision_answered TEXT REFERENCES chat_decisions(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX chat_messages_decision_asked ON chat_messages(decision_asked) WHERE decision_asked IS NOT NULL;
CREATE UNIQUE INDEX chat_messages_decision_answered ON chat_messages(decision_answered) WHERE decision_answered IS NOT NULL;

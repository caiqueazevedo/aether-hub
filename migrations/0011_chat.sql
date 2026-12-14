-- The shared chat: one room where the owner and every connected agent talk.
-- author is the person's email (Access) or the agent's slug, never trusted
-- from a body: the Worker fills it from whoever authenticated.
CREATE TABLE chat_messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  author_kind TEXT NOT NULL CHECK (author_kind IN ('human', 'agent', 'system')),
  author      TEXT NOT NULL,
  author_name TEXT NOT NULL,
  text        TEXT NOT NULL,
  mentions    TEXT NOT NULL DEFAULT '[]', -- JSON array of agent slugs
  reply_to    INTEGER REFERENCES chat_messages(id) ON DELETE SET NULL,
  at          INTEGER NOT NULL
);

CREATE INDEX chat_messages_at ON chat_messages (id);

-- People who signed in through Access, for the connections screen.
CREATE TABLE members (
  email         TEXT PRIMARY KEY,
  first_seen_at INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL
);

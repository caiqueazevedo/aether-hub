-- Additive: old clients and the current Worker can still read/write chat messages.
ALTER TABLE chat_messages ADD COLUMN card TEXT;

CREATE TABLE chat_poll_votes (
  message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  selection TEXT NOT NULL,
  PRIMARY KEY (message_id, actor)
);

CREATE TABLE chat_checklist_marks (
  message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  item_key TEXT NOT NULL,
  PRIMARY KEY (message_id, item_key)
);

-- NULL keeps every existing message in the shared lobby.
CREATE TABLE chat_rooms (
  id TEXT PRIMARY KEY NOT NULL,
  owner TEXT NOT NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  created_at INTEGER NOT NULL
);

CREATE TABLE chat_room_agents (
  room_id TEXT NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  PRIMARY KEY (room_id, agent_id)
);

CREATE INDEX chat_rooms_owner ON chat_rooms(owner, created_at);
CREATE INDEX chat_room_agents_agent ON chat_room_agents(agent_id, room_id);
ALTER TABLE chat_messages ADD COLUMN room_id TEXT REFERENCES chat_rooms(id);
CREATE INDEX chat_messages_room_cursor ON chat_messages(room_id, id);

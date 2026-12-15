-- Plans belong to a chat and to the authenticated runtime agent that created them.
-- A NULL room_id is the Chat geral. These tables do not change chats, checklists or the Quadro.
CREATE TABLE chat_agent_plans (
  id TEXT PRIMARY KEY NOT NULL,
  room_id TEXT REFERENCES chat_rooms(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX chat_agent_plans_room_recent ON chat_agent_plans(room_id, updated_at DESC, id DESC);
CREATE INDEX chat_agent_plans_agent ON chat_agent_plans(agent_id);

CREATE TABLE chat_agent_plan_tasks (
  id TEXT PRIMARY KEY NOT NULL,
  plan_id TEXT NOT NULL REFERENCES chat_agent_plans(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'in_progress', 'done')),
  updated_at INTEGER NOT NULL,
  UNIQUE (plan_id, position)
);

CREATE TRIGGER chat_agent_plan_touch
AFTER UPDATE OF status ON chat_agent_plan_tasks
WHEN OLD.status <> NEW.status
BEGIN
  UPDATE chat_agent_plans SET updated_at = MAX(updated_at, NEW.updated_at) WHERE id = NEW.plan_id;
END;

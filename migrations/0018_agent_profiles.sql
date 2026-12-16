-- No new identity: runtime and MCP agents keep the same id, slug and token.
ALTER TABLE agents ADD COLUMN profile_role TEXT NOT NULL DEFAULT '';
ALTER TABLE agents ADD COLUMN primary_photo_id TEXT;
ALTER TABLE agents ADD COLUMN activity_state TEXT CHECK (activity_state IN ('idle','working','thinking','typing','waiting'));
ALTER TABLE agents ADD COLUMN activity_expires_at INTEGER;

CREATE TABLE agent_profile_media (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  state TEXT CHECK (state IN ('idle','working','thinking','typing','waiting')),
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  duration REAL,
  created_at INTEGER NOT NULL,
  CHECK ((state IS NULL AND duration IS NULL) OR (state IS NOT NULL AND duration IS NOT NULL AND duration BETWEEN 5 AND 10)),
  UNIQUE(agent_id, state)
);

ALTER TABLE agents DROP COLUMN activity_state;
ALTER TABLE agents ADD COLUMN activity_state TEXT CHECK (activity_state IN ('idle','working','thinking','typing','waiting','milestone'));

CREATE TABLE agent_profile_media_next (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  state TEXT CHECK (state IN ('idle','working','thinking','typing','waiting','milestone')),
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  duration REAL,
  created_at INTEGER NOT NULL,
  CHECK ((state IS NULL AND duration IS NULL) OR (state IS NOT NULL AND duration IS NOT NULL AND duration BETWEEN 5 AND 10)),
  UNIQUE(agent_id, state)
);
INSERT INTO agent_profile_media_next SELECT id, agent_id, state, name, type, size, duration, created_at FROM agent_profile_media;
DROP TABLE agent_profile_media;
ALTER TABLE agent_profile_media_next RENAME TO agent_profile_media;

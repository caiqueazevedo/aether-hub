-- Who talks to whom: one row per direction, bumped by every ingest batch whose
-- events name a recipient (`to`). The segment graph draws a link for each pair
-- and animates it while the last exchange is recent. Slugs, like parent_slug,
-- because they never change; no foreign key, so a talk row can never fail the
-- batch that carries it (the insert checks both agents exist instead).
CREATE TABLE agent_talk (
  from_slug TEXT NOT NULL,
  to_slug   TEXT NOT NULL,
  last_at   INTEGER NOT NULL,
  count     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (from_slug, to_slug)
);

-- The agent's own icon in the graph; NULL falls back to the kind's (bot or terminal).
ALTER TABLE agents ADD COLUMN icon TEXT;

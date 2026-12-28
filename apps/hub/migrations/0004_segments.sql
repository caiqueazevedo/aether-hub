-- A segment is where agents are shown (Pogo, Aetherius…), separate from the
-- project they come from: one segment can gather several projects.
CREATE TABLE segments (
  id          TEXT PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  icon        TEXT NOT NULL DEFAULT 'folder',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- NULL means "Sem segmento". Deleting a segment releases its agents and
-- collectors in code, in the same batch; ON DELETE is only a backstop.
ALTER TABLE agents ADD COLUMN segment_id TEXT REFERENCES segments(id) ON DELETE SET NULL;
-- New subagents created by a collector inherit its segment.
ALTER TABLE collectors ADD COLUMN segment_id TEXT REFERENCES segments(id) ON DELETE SET NULL;

CREATE INDEX agents_segment ON agents (segment_id);

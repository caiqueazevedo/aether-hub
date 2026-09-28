-- "Last event of each agent" runs on every ingest, heartbeat and fleet read.
-- (agent_id, ts) could not serve ORDER BY id, so SQLite scanned the agent's events.
CREATE INDEX events_agent_id ON events (agent_id, id);

-- Today's counters for the whole fleet filter runs by started_at alone.
CREATE INDEX runs_started ON runs (started_at);

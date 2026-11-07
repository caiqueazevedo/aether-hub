-- Who an agent answers to, inside its segment: the graph draws the segment
-- top-down from the agents without one. The slug is the key because it never
-- changes (a rename keeps it), so a summary needs no join to say it.
ALTER TABLE agents ADD COLUMN parent_slug TEXT REFERENCES agents(slug) ON DELETE SET NULL;

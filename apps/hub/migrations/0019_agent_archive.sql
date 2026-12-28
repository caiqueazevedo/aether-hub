-- Removing an agent archives it: the row stays so its runs, events, chat
-- messages, issues and decisions keep their author. An archived agent has no
-- working token, is hidden from every list and cannot be mentioned or picked.
ALTER TABLE agents ADD COLUMN archived_at INTEGER;

ALTER TABLE study_circles ADD COLUMN created INTEGER NOT NULL DEFAULT 0;
ALTER TABLE study_members ADD COLUMN joined_at INTEGER;
UPDATE study_circles SET created = CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE created = 0;
UPDATE study_members SET joined_at = (SELECT created FROM study_circles WHERE id=circle)
WHERE joined = 1 AND joined_at IS NULL;

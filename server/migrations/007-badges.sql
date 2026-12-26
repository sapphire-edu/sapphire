-- Only explicitly pinned catalogue IDs, never the gradebook or unlock history.
ALTER TABLE profiles ADD COLUMN badges TEXT NOT NULL DEFAULT '';

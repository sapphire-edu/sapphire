ALTER TABLE calendar_items ADD COLUMN kind TEXT NOT NULL DEFAULT 'assessment'
    CHECK (kind IN ('assessment', 'homework'));

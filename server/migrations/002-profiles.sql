-- Social v2, step 1: every account gets a chosen username, and a real name that only staff can
-- read. Additive: no existing table is touched, so restored rows stay readable.
--
-- Rollback: DROP VIEW profile_identities; DROP TABLE username_changes; DROP TABLE profiles;
-- PRAGMA user_version = 1;
CREATE TABLE profiles (
    user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id),
    username TEXT NOT NULL,
    -- Lowercased username. Uniqueness is case-insensitive, and this is what the lookup indexes.
    username_key TEXT NOT NULL UNIQUE,
    -- Captured at sign-up for staff identification. Never selected by a student-facing query.
    real_name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX profiles_real_name ON profiles(real_name COLLATE NOCASE);

-- One row per accepted username change, so the rate limit is a plain count over a window.
CREATE TABLE username_changes (
    user_id TEXT NOT NULL REFERENCES users(id),
    changed_at TEXT NOT NULL
);
CREATE INDEX username_changes_user ON username_changes(user_id, changed_at);

-- The admin dashboard's username -> real name mapping. It reads the database directly, so the
-- view keeps that join in one place; no endpoint selects from it.
CREATE VIEW profile_identities AS
    SELECT p.user_id, p.username, p.real_name, u.email, u.created_at
    FROM profiles p JOIN users u ON u.id = p.user_id;

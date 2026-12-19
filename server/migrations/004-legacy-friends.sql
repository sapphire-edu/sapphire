-- Social v2, step 3: the record of the one-off seeding that carries today's Clerk-flagged friends
-- into the graph before the flag stops being read.
--
-- Additive: no existing table is touched.
--
-- Rollback: DROP TABLE friendship_seed; DROP TABLE data_migrations; PRAGMA user_version = 3;
--
-- `friendship_seed` is the audit trail (exactly whose friendships the transition created);
-- `data_migrations` is the marker that stops the step running twice.
CREATE TABLE friendship_seed (
    run TEXT NOT NULL,
    requester TEXT NOT NULL REFERENCES users(id),
    addressee TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL
);
CREATE INDEX friendship_seed_run ON friendship_seed(run);

CREATE TABLE data_migrations (
    name TEXT PRIMARY KEY NOT NULL,
    applied_at TEXT NOT NULL
);

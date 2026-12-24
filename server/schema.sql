-- Sapphire IDs stay stable when sign-in moves to Clerk (migrated users' external_id).
CREATE TABLE users (
    id TEXT PRIMARY KEY NOT NULL,
    clerk_id TEXT UNIQUE,
    email TEXT NOT NULL,
    name TEXT NOT NULL,
    email_verified INTEGER NOT NULL CHECK (email_verified IN (0, 1)),
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    created_at TEXT NOT NULL
);

CREATE TABLE user_data (
    user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id),
    user_name TEXT NOT NULL,
    payload TEXT NOT NULL CHECK (json_type(payload) = 'object'),
    updated_at TEXT NOT NULL
);

CREATE TABLE leaderboard (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id),
    user_name TEXT NOT NULL,
    subject_name TEXT NOT NULL,
    assessment_name TEXT NOT NULL,
    score REAL NOT NULL,
    total REAL NOT NULL,
    percent REAL NOT NULL,
    weight REAL,
    updated_at TEXT NOT NULL
);
CREATE INDEX leaderboard_user ON leaderboard(user_id);

CREATE TABLE presence (
    user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id),
    user_name TEXT NOT NULL,
    last_seen TEXT NOT NULL
);

CREATE TABLE schedules (
    id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    data TEXT NOT NULL CHECK (json_type(data) = 'object'),
    created_at TEXT NOT NULL
);

CREATE TABLE profiles (
    user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id),
    username TEXT NOT NULL,
    username_key TEXT NOT NULL UNIQUE,
    real_name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX profiles_real_name ON profiles(real_name COLLATE NOCASE);

CREATE TABLE username_changes (
    user_id TEXT NOT NULL REFERENCES users(id),
    changed_at TEXT NOT NULL
);
CREATE INDEX username_changes_user ON username_changes(user_id, changed_at);

CREATE VIEW profile_identities AS
    SELECT p.user_id, p.username, p.real_name, u.email, u.created_at
    FROM profiles p JOIN users u ON u.id = p.user_id;

CREATE TABLE friendships (
    id TEXT PRIMARY KEY NOT NULL,
    requester TEXT NOT NULL REFERENCES users(id),
    addressee TEXT NOT NULL REFERENCES users(id),
    state TEXT NOT NULL CHECK (state IN ('pending', 'accepted', 'blocked')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (requester <> addressee)
);
CREATE UNIQUE INDEX friendships_pair ON friendships(
    min(requester, addressee), max(requester, addressee)
);
CREATE INDEX friendships_requester ON friendships(requester, state);
CREATE INDEX friendships_addressee ON friendships(addressee, state);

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

CREATE TABLE assessment_shares (
    id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    friendship TEXT NOT NULL REFERENCES friendships(id) ON DELETE CASCADE,
    recipient TEXT NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    subject TEXT NOT NULL,
    due TEXT NOT NULL,
    weight REAL,
    UNIQUE (friendship, recipient, title, subject, due)
);
CREATE INDEX assessment_inbox ON assessment_shares(recipient, due);
CREATE TRIGGER revoke_assessment_shares AFTER UPDATE OF state ON friendships
WHEN NEW.state <> 'accepted' BEGIN
    DELETE FROM assessment_shares WHERE friendship = NEW.id;
END;

PRAGMA user_version = 5;

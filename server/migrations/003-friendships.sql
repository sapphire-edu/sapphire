-- Social v2, step 2: the friend graph that replaces the Clerk `friend` claim.
--
-- One row per unordered pair, so a friendship exists once and is mutual by construction. Additive:
-- no existing table is touched.
--
-- Rollback: DROP TABLE friendships; PRAGMA user_version = 2;
CREATE TABLE friendships (
    id TEXT PRIMARY KEY NOT NULL,
    requester TEXT NOT NULL REFERENCES users(id),
    addressee TEXT NOT NULL REFERENCES users(id),
    -- pending: the requester asked. accepted: mutual. blocked: `requester` is the blocker, and the
    -- row is invisible to `addressee`.
    state TEXT NOT NULL CHECK (state IN ('pending', 'accepted', 'blocked')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (requester <> addressee)
);

-- The pair index is what makes "already asked" and "already friends" impossible to duplicate, and
-- it lets either direction of a lookup stay a point query.
CREATE UNIQUE INDEX friendships_pair ON friendships(
    min(requester, addressee), max(requester, addressee)
);
CREATE INDEX friendships_requester ON friendships(requester, state);
CREATE INDEX friendships_addressee ON friendships(addressee, state);

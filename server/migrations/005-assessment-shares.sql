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

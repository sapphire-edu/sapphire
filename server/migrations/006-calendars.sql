CREATE TABLE IF NOT EXISTS calendars (
    id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    host TEXT NOT NULL REFERENCES profiles(user_id) ON DELETE CASCADE,
    name TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS calendar_host ON calendars(host);

CREATE TABLE IF NOT EXISTS calendar_members (
    calendar TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    member TEXT NOT NULL REFERENCES profiles(user_id) ON DELETE CASCADE,
    friendship TEXT NOT NULL REFERENCES friendships(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('reader','editor')),
    joined INTEGER NOT NULL DEFAULT 0 CHECK (joined IN (0,1)),
    PRIMARY KEY(calendar,member)
);
CREATE INDEX IF NOT EXISTS calendar_member ON calendar_members(member);
CREATE INDEX IF NOT EXISTS calendar_friendship ON calendar_members(friendship);
CREATE TRIGGER IF NOT EXISTS revoke_calendar_access AFTER UPDATE OF state ON friendships
WHEN NEW.state <> 'accepted' BEGIN
    DELETE FROM calendar_members WHERE friendship=NEW.id;
END;

CREATE TABLE IF NOT EXISTS calendar_items (
    id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    calendar TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    writer TEXT NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    subject TEXT NOT NULL,
    due TEXT NOT NULL,
    weight REAL,
    revision INTEGER NOT NULL,
    removed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS calendar_revision ON calendar_items(calendar,revision DESC);

CREATE VIEW IF NOT EXISTS calendar_access AS
    SELECT id AS calendar,host AS viewer,'host' AS role FROM calendars
    UNION ALL
    SELECT m.calendar,m.member,CASE WHEN m.joined THEN m.role ELSE 'pending' END
    FROM calendar_members m JOIN friendships f ON f.id=m.friendship AND f.state='accepted'
    JOIN calendars c ON c.id=m.calendar
    WHERE c.host IN (f.requester,f.addressee) AND m.member IN (f.requester,f.addressee);

CREATE VIEW IF NOT EXISTS visible_calendar_items AS
    SELECT a.viewer,i.* FROM calendar_access a JOIN calendar_items i ON i.calendar=a.calendar
    WHERE a.role <> 'pending' AND NOT EXISTS (
        SELECT 1 FROM friendships f WHERE f.state='blocked'
        AND min(f.requester,f.addressee)=min(a.viewer,i.writer)
        AND max(f.requester,f.addressee)=max(a.viewer,i.writer)
    );

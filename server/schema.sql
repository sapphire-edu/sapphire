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
    updated_at TEXT NOT NULL,
    badges TEXT NOT NULL DEFAULT ''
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
    removed INTEGER NOT NULL DEFAULT 0,
    date_revision INTEGER NOT NULL DEFAULT 0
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

CREATE TABLE study_circles (
    id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    owner TEXT NOT NULL REFERENCES profiles(user_id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX study_owner ON study_circles(owner);

CREATE TABLE study_members (
    circle TEXT NOT NULL REFERENCES study_circles(id) ON DELETE CASCADE,
    member TEXT NOT NULL REFERENCES profiles(user_id) ON DELETE CASCADE,
    friendship TEXT REFERENCES friendships(id) ON DELETE CASCADE,
    joined INTEGER NOT NULL DEFAULT 0 CHECK (joined IN (0,1)),
    joined_at INTEGER,
    PRIMARY KEY(circle,member)
);
CREATE INDEX study_member ON study_members(member,circle);
CREATE INDEX study_friendship ON study_members(friendship);
CREATE TRIGGER study_owner_join AFTER INSERT ON study_circles BEGIN
    INSERT INTO study_members(circle,member,joined) VALUES(NEW.id,NEW.owner,1);
END;

CREATE TABLE study_goals (
    student TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    minutes INTEGER NOT NULL CHECK (minutes BETWEEN 0 AND 1440)
);

CREATE TABLE study_sessions (
    student TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    subject TEXT NOT NULL,
    assessment TEXT,
    mode TEXT NOT NULL CHECK (mode IN ('stopwatch','countdown','pomodoro')),
    duration INTEGER NOT NULL CHECK (duration BETWEEN 0 AND 28800),
    started INTEGER NOT NULL,
    running_since INTEGER,
    accrued INTEGER NOT NULL DEFAULT 0,
    head_start INTEGER NOT NULL DEFAULT 0,
    circle TEXT,
    host TEXT REFERENCES study_sessions(student) ON DELETE CASCADE,
    FOREIGN KEY(circle,student) REFERENCES study_members(circle,member)
);
CREATE INDEX study_host ON study_sessions(host);

CREATE TABLE study_history (
    student TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session TEXT NOT NULL,
    subject TEXT NOT NULL,
    assessment TEXT,
    started INTEGER NOT NULL,
    milliseconds INTEGER NOT NULL
);
CREATE INDEX study_dates ON study_history(student,started DESC);
CREATE INDEX study_segments ON study_history(student,session);

CREATE VIEW study_peers AS
    SELECT a.member AS viewer,b.member,b.circle
    FROM study_members a JOIN study_members b ON a.circle=b.circle
    JOIN friendships f ON min(f.requester,f.addressee)=min(a.member,b.member)
        AND max(f.requester,f.addressee)=max(a.member,b.member)
    WHERE a.joined=1 AND b.joined=1 AND f.state='accepted';

CREATE VIEW study_clock AS
    SELECT s.*,CASE WHEN duration=0 THEN 28800000 ELSE duration*1000 END AS cap,
        head_start+accrued+coalesce(max(0,CAST(unixepoch('subsec')*1000 AS INTEGER)
            -running_since),0) AS elapsed
    FROM study_sessions s;

CREATE TRIGGER study_save_segment BEFORE DELETE ON study_sessions
WHEN OLD.running_since IS NOT NULL BEGIN
    INSERT INTO study_history
    SELECT student,id,subject,assessment,running_since,min(cap,elapsed)-head_start-accrued
    FROM study_clock WHERE student=OLD.student AND min(cap,elapsed)>head_start+accrued;
END;

CREATE TRIGGER study_detach BEFORE DELETE ON study_members BEGIN
    DELETE FROM study_sessions WHERE circle=OLD.circle
        AND (host=OLD.member OR (student=OLD.member AND host IS NOT NULL));
    UPDATE study_sessions SET circle=NULL WHERE student=OLD.member AND circle=OLD.circle;
END;

CREATE TRIGGER study_revoke AFTER UPDATE OF state ON friendships
WHEN NEW.state<>'accepted' BEGIN
    DELETE FROM study_members WHERE friendship=NEW.id;
    DELETE FROM study_sessions WHERE (student=NEW.requester AND host=NEW.addressee)
        OR (student=NEW.addressee AND host=NEW.requester);
END;
CREATE TRIGGER study_unfriend AFTER DELETE ON friendships BEGIN
    DELETE FROM study_sessions WHERE (student=OLD.requester AND host=OLD.addressee)
        OR (student=OLD.addressee AND host=OLD.requester);
END;

CREATE TABLE study_versions (
    student TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    version TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    changed INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER))
);

CREATE TABLE study_records (
    student TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    PRIMARY KEY(student,id)
) WITHOUT ROWID;

INSERT INTO study_versions(student,version)
    SELECT student,'0' FROM study_sessions UNION SELECT student,'0' FROM study_history;

CREATE TRIGGER study_started AFTER INSERT ON study_sessions BEGIN
    INSERT OR REPLACE INTO study_versions(student) VALUES(NEW.student);
END;
CREATE TRIGGER study_changed AFTER UPDATE ON study_sessions BEGIN
    INSERT OR REPLACE INTO study_versions(student) VALUES(NEW.student);
END;
CREATE TRIGGER study_ended AFTER DELETE ON study_sessions BEGIN
    INSERT OR REPLACE INTO study_versions(student) VALUES(OLD.student);
END;

PRAGMA user_version = 10;

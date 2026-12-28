CREATE TABLE study_circles (
    id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    owner TEXT NOT NULL REFERENCES profiles(user_id) ON DELETE CASCADE,
    name TEXT NOT NULL
);
CREATE INDEX study_owner ON study_circles(owner);

CREATE TABLE study_members (
    circle TEXT NOT NULL REFERENCES study_circles(id) ON DELETE CASCADE,
    member TEXT NOT NULL REFERENCES profiles(user_id) ON DELETE CASCADE,
    friendship TEXT REFERENCES friendships(id) ON DELETE CASCADE,
    joined INTEGER NOT NULL DEFAULT 0 CHECK (joined IN (0,1)),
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

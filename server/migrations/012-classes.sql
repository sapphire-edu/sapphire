CREATE TABLE class_shares (
    id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    student TEXT NOT NULL REFERENCES user_data(user_id) ON DELETE CASCADE,
    year INTEGER NOT NULL,
    grade INTEGER,
    subject TEXT NOT NULL,
    code TEXT NOT NULL,
    UNIQUE(student,subject,code)
);
CREATE TABLE class_exclusions (
    friendship TEXT NOT NULL REFERENCES friendships(id) ON DELETE CASCADE,
    student TEXT NOT NULL REFERENCES user_data(user_id) ON DELETE CASCADE,
    PRIMARY KEY(friendship,student)
);
CREATE INDEX excluded_class_friends ON class_exclusions(student);
CREATE TABLE class_confirmations (
    friendship TEXT NOT NULL REFERENCES friendships(id) ON DELETE CASCADE,
    mine TEXT NOT NULL REFERENCES class_shares(id) ON DELETE CASCADE,
    theirs TEXT NOT NULL REFERENCES class_shares(id) ON DELETE CASCADE,
    PRIMARY KEY(friendship,mine,theirs)
);
CREATE INDEX confirmed_by ON class_confirmations(mine);
CREATE INDEX confirmed_with ON class_confirmations(theirs);
CREATE TRIGGER revoke_classes AFTER UPDATE OF payload ON user_data
WHEN EXISTS (SELECT 1 FROM class_shares WHERE student=NEW.user_id)
AND (OLD.payload -> '$.schoolYear' IS NOT NEW.payload -> '$.schoolYear'
 OR OLD.payload -> '$.timetable.lessons' IS NOT NEW.payload -> '$.timetable.lessons')
BEGIN
    DELETE FROM class_shares WHERE student=NEW.user_id;
END;
CREATE TRIGGER revoke_class_confirmations AFTER UPDATE OF state ON friendships
WHEN NEW.state!='accepted' BEGIN
    DELETE FROM class_confirmations WHERE friendship=NEW.id;
    DELETE FROM class_exclusions WHERE friendship=NEW.id;
END;
CREATE TRIGGER exclude_class_friend AFTER INSERT ON class_exclusions BEGIN
    DELETE FROM class_confirmations WHERE friendship=NEW.friendship;
END;
CREATE VIEW class_pairs AS
SELECT a.student, f.id friendship, a.id mine, b.id theirs, a.subject, a.code,
    CASE WHEN a.code='' OR b.code=''
         OR trim(replace(a.code,'YR',''))=CAST(a.grade AS TEXT)
         OR trim(replace(b.code,'YR',''))=CAST(b.grade AS TEXT) THEN 'possible'
         WHEN a.code=b.code THEN 'same' ELSE 'different' END kind
FROM friendships f
JOIN class_shares a ON a.student IN (f.requester,f.addressee)
JOIN class_shares b ON b.student=CASE WHEN a.student=f.requester THEN f.addressee ELSE f.requester END
JOIN users u ON u.id=b.student AND u.enabled=1
WHERE f.state='accepted' AND (a.grade IS NULL OR b.grade IS NULL OR a.grade=b.grade)
AND NOT EXISTS (SELECT 1 FROM class_exclusions WHERE friendship=f.id)
AND a.year=b.year AND a.year=CAST(strftime('%Y','now','+11 hours') AS INTEGER)
AND a.subject=b.subject;

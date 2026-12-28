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

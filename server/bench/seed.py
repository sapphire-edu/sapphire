#!/usr/bin/env python3
"""Seed a Sapphire SQLite database with a fixed, reproducible dataset for benchmarking.

    python3 bench/seed.py /tmp/sapphire.sqlite3 [--users N] [--marks N] [--schedules N]

The shape matches what real students produce: every bench user has a JSON gradebook
(subjects -> assessments with components), the first user carries the ~200 KB payload the
load test sends and receives, and the leaderboard holds tens of thousands of shared marks.
"""

import argparse
import json
import os
import random
import sqlite3
import sys

SUBJECTS = ["Mathematics", "English", "Physics", "Chemistry", "Biology", "History",
            "Geography", "Economics", "Software Design", "Visual Arts", "Music", "PDHPE"]
TERMS = [1, 2, 3, 4]
KINDS = ["Task", "Assignment", "Exam", "Quiz", "Practical", "Presentation", "Essay"]
TOPICS = ["Algebra", "Trigonometry", "Calculus", "Mechanics", "Thermodynamics", "Cells",
          "Genetics", "Essay", "Comprehension", "Case study", "Algorithms", "Composition"]


def assessment(rng, subject_index, index, day):
    kind = rng.choice(KINDS)
    total = rng.choice([10, 15, 20, 25, 30, 40, 50, 100])
    score = round(total * rng.uniform(0.55, 1.0), 1)
    components = [
        {"id": f"c{index}_{n}", "name": name, "score": round(score / 3, 1), "total": round(total / 3, 1)}
        for n, name in enumerate(rng.sample(["Knowledge", "Application", "Communication", "Analysis"], rng.randint(0, 3)))
    ]
    return {
        "id": f"s{subject_index:02d}a{index:03d}",
        "name": f"{rng.choice(TOPICS)} {kind} {index}",
        "score": score,
        "total": total,
        "weight": rng.choice([None, 10, 15, 20, 25, 30]),
        "date": f"2026-{(index % 12) + 1:02d}-{(index % 27) + 1:02d}",
        "term": rng.choice(TERMS),
        "createdAt": 1730000000000 + index * 86400000 + day,
        "components": components,
        "leaderboardDocId": f"lb{day:015d}" if index % 4 == 0 else None,
    }


def timetable(rng, subjects):
    lessons = []
    for slot, subject in enumerate(subjects * 2):
        lessons.append({
            "id": f"l{slot:03d}",
            "subject": subject["name"],
            "subjectId": subject["id"],
            "day": slot % 5,
            "start": ["08:45", "09:40", "10:35", "11:50", "12:45", "13:40"][slot % 6],
            "end": ["09:35", "10:30", "11:25", "12:40", "13:35", "14:30"][slot % 6],
            "room": f"{rng.randint(1, 30):02d}",
            "teacher": f"Teacher {rng.randint(1, 40)}",
        })
    return {"lessons": lessons, "subjectMap": {s["id"]: s["name"] for s in subjects},
            "classProfiles": {}, "sourceName": "bench", "importedAt": 1765000000000,
            "anchorMonday": "2026-02-02"}


def gradebook(rng, day, target_bytes):
    subjects = []
    for index, name in enumerate(SUBJECTS):
        subjects.append({
            "id": f"s{index:02d}",
            "name": name,
            "color": ["#4f7cff", "#e2567a", "#38a169", "#d99a2b", "#8b5cf6"][index % 5],
            "icon": "book",
            "target": 85,
            "assessments": [],
            "upcoming": [],
        })
    per_subject = max(1, target_bytes // (len(SUBJECTS) * 300))
    for index, subject in enumerate(subjects):
        subject["assessments"] = [assessment(rng, index, n, day) for n in range(per_subject)]
        subject["upcoming"] = [
            {"id": f"u{index}_{n}", "name": f"Upcoming {rng.choice(KINDS)}", "date": "2026-09-14",
             "total": 20, "weight": 15, "createdAt": 1760000000000 + n, "notes": ""}
            for n in range(4)
        ]
    data = {"subjects": subjects, "timetable": timetable(rng, subjects), "version": 3,
            "updatedAt": 1766000000000 + day}
    return data


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("database")
    parser.add_argument("--users", type=int, default=400)
    parser.add_argument("--marks", type=int, default=30000)
    parser.add_argument("--schedules", type=int, default=300)
    parser.add_argument("--payload-bytes", type=int, default=200_000)
    parser.add_argument("--seed", type=int, default=20261219)
    args = parser.parse_args()

    if os.path.exists(args.database):
        os.remove(args.database)
    for suffix in ("-wal", "-shm"):
        if os.path.exists(args.database + suffix):
            os.remove(args.database + suffix)

    rng = random.Random(args.seed)
    schema = open(os.path.join(os.path.dirname(__file__), "..", "schema.sql"), encoding="utf-8").read()
    db = sqlite3.connect(args.database)
    db.executescript(schema)
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA synchronous=NORMAL")

    users = [(f"u{index:04d}", f"u{index:04d}", f"student{index:04d}@example.test",
              f"Student {index:04d}", 1, 1, "2026-01-01T00:00:00.000Z") for index in range(1, args.users + 1)]
    db.executemany("INSERT INTO users (id,clerk_id,email,name,email_verified,enabled,created_at)"
                   " VALUES (?,?,?,?,?,?,?)", users)

    rows = []
    for index in range(1, args.users + 1):
        target = args.payload_bytes if index == 1 else 12_000
        payload = json.dumps(gradebook(rng, index, target), separators=(",", ":"))
        rows.append((f"u{index:04d}", f"Student {index:04d}", payload,
                     f"2026-12-{index % 28 + 1:02d}T08:00:00.000Z"))
    db.executemany("INSERT INTO user_data (user_id,user_name,payload,updated_at) VALUES (?,?,?,?)", rows)

    marks = []
    for index in range(1, args.marks + 1):
        owner = rng.randint(2, args.users)
        total = rng.choice([10, 15, 20, 25, 30, 50, 100])
        score = round(total * rng.uniform(0.3, 1.0), 1)
        marks.append((f"lb{index:015d}", f"u{owner:04d}", f"Student {owner:04d}",
                      rng.choice(SUBJECTS), f"{rng.choice(TOPICS)} {rng.choice(KINDS)}",
                      score, total, round(score / total * 100, 2),
                      rng.choice([None, 10, 15, 20, 25, 30]),
                      f"2026-{index % 12 + 1:02d}-{index % 28 + 1:02d}T09:00:00.000Z"))
    db.executemany("INSERT INTO leaderboard (id,user_id,user_name,subject_name,assessment_name,score,total,"
                   "percent,weight,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)", marks)

    presence = [(f"u{index:04d}", f"Student {index:04d}",
                 f"2026-12-19T{(index % 24):02d}:{(index % 60):02d}:00.000Z")
                for index in range(1, args.users + 1)]
    db.executemany("INSERT INTO presence (user_id,user_name,last_seen) VALUES (?,?,?)", presence)

    schedules = [(f"sch{index:04d}", f"Term schedule {index}", f"Imported timetable {index}",
                  json.dumps({"lessons": [{"day": n % 5, "subject": SUBJECTS[n % 12]} for n in range(30)]}),
                  f"2026-{index % 12 + 1:02d}-{index % 28 + 1:02d}T00:00:00.000Z")
                 for index in range(1, args.schedules + 1)]
    db.executemany("INSERT INTO schedules (id,title,description,data,created_at) VALUES (?,?,?,?,?)", schedules)

    db.commit()
    counts = {table: db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
              for table in ("users", "user_data", "leaderboard", "presence", "schedules")}
    payload_bytes = db.execute("SELECT length(payload) FROM user_data WHERE user_id='u0001'").fetchone()[0]
    db.close()
    print(f"seeded {args.database}: {json.dumps(counts)}, u0001 payload {payload_bytes} bytes",
          file=sys.stderr)


if __name__ == "__main__":
    main()

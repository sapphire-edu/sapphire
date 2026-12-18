#!/usr/bin/env python3
"""Print SQLite's plan for every query the API runs, with and without the startup indexes.

    python3 bench/plans.py /tmp/bench.sqlite3
"""

import sqlite3
import sys

QUERIES = {
    "auth: linked user lookup": "SELECT name FROM users WHERE id=?1 AND clerk_id=?2 AND enabled=1",
    "auth: email already taken": "SELECT 1 FROM users WHERE email=?2 COLLATE NOCASE AND id<>?1",
    "user_data: read": "SELECT user_id,user_name,payload FROM user_data WHERE user_id=?1",
    "leaderboard: page": "SELECT id,user_id,user_name,subject_name,assessment_name,score,total,percent,weight"
                         " FROM leaderboard WHERE id>?1 ORDER BY id LIMIT ?2",
    "leaderboard: one mark": "SELECT id,user_id,user_name,subject_name,assessment_name,score,total,percent,weight"
                             " FROM leaderboard WHERE id=?1",
    "presence: page": "SELECT user_id,user_name,last_seen FROM presence WHERE user_id>?1 ORDER BY user_id LIMIT ?2",
    "schedules: newest": "SELECT id,title,description,data FROM schedules"
                         " ORDER BY julianday(created_at) DESC,id DESC LIMIT ?1",
}

INDEXES = ("CREATE INDEX IF NOT EXISTS users_email ON users(email COLLATE NOCASE);"
           "CREATE INDEX IF NOT EXISTS schedules_created ON schedules(julianday(created_at) DESC, id DESC);")


def explain(db, title):
    print(f"{title}:")
    for label, sql in QUERIES.items():
        rows = db.execute(f"EXPLAIN QUERY PLAN {sql}", [""] * sql.count("?")).fetchall()
        detail = "; ".join(row[-1] for row in rows)
        print(f"  {label:28} {detail}")
    print()


def main():
    db = sqlite3.connect(sys.argv[1])
    explain(db, "restored schema (user_version 1, before startup indexes)")
    db.executescript(INDEXES)
    explain(db, "after startup indexes")


if __name__ == "__main__":
    main()

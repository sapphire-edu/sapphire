"""Export Sapphire from Appwrite and manage its SQLite database."""

import argparse
from contextlib import closing, contextmanager
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import shlex
import sqlite3
import subprocess
import sys
import tempfile


SERVER = Path(__file__).resolve().parent
VPS_MANAGER = "/usr/local/lib/sapphire/manage.py"
VPS_DATABASE = "/var/lib/sapphire/sapphire.sqlite3"
PROJECT = "sapphire"
DATABASE = "sapphire-storage"
COLLECTIONS = ("sapphire-storage", "leaderboard", "presence", "schedules")
PAGE_SIZE = 100
FORMAT = "sapphire-appwrite-v1"
# Users.list can include password hashes and other account metadata. Only these
# fields are needed to restore identity, access restrictions and the friend label.
USER_FIELDS = ("$id", "$createdAt", "name", "email", "emailVerification", "status", "labels", "mfa")


def appwrite_page(command):
    result = subprocess.run(
        ["appwrite", *command, "--raw"], cwd=SERVER.parent,
        env={**os.environ, "APPWRITE_PROJECT_ID": PROJECT},
        stdout=subprocess.PIPE, check=True, text=True,
    )
    return json.loads(result.stdout)


def read_all(command, key):
    """Cursor-page the raw response; filtered CLI JSON drops nulls and arrays."""
    records = []
    seen = set()
    cursor = None
    expected = None
    while True:
        args = [*command, "--limit", str(PAGE_SIZE), "--sort-asc", "$id"]
        if cursor is not None:
            args.extend(["--cursor-after", cursor])
        page = appwrite_page(args)
        if expected is None:
            expected = page["total"]
        if page["total"] != expected:
            raise ValueError(f"{key}: source count changed during export; repeat the snapshot")
        batch = page[key]
        for record in batch:
            record_id = record["$id"]
            if not record_id or record_id in seen:
                raise ValueError(f"{key}: missing or repeated ID during pagination")
            seen.add(record_id)
            records.append(record)
        if len(batch) < PAGE_SIZE or len(records) >= expected:
            break
        cursor = batch[-1]["$id"]
    if len(records) != expected:
        raise ValueError(f"{key}: expected {expected} records, got {len(records)}")
    return records


def inventory():
    """List resource IDs, never account details, grades or file contents."""
    resources = {}
    for key, command in (
        ("databases", ["tablesdb", "list"]), ("buckets", ["storage", "list-buckets"]),
        ("functions", ["functions", "list"]), ("sites", ["sites", "list"]),
    ):
        resources[key] = [item["$id"] for item in read_all(command, key)]
    resources["tables"] = {
        db: [t["$id"] for t in read_all(["tablesdb", "list-tables", "--database-id", db], "tables")]
        for db in resources["databases"]
    }
    resources["bucket_file_counts"] = {
        bucket: appwrite_page(["storage", "list-files", "--bucket-id", bucket, "--limit", "1"])["total"]
        for bucket in resources["buckets"]
    }
    return resources


@contextmanager
def new_file(destination):
    """Publish only a finished, owner-readable file; never replace an existing one."""
    if destination.exists():
        raise FileExistsError(f"{destination} already exists; choose a new filename")
    destination.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, name = tempfile.mkstemp(dir=destination.parent, prefix=".sapphire-")
    os.close(fd)
    temporary = Path(name)
    try:
        yield temporary
        os.link(temporary, destination)  # Atomic, including when two runs use the same path.
    finally:
        temporary.unlink(missing_ok=True)


def export(destination):
    with new_file(destination) as temporary:
        users = read_all(["users", "list"], "users")
        records = {"users": [{key: user[key] for key in USER_FIELDS} for user in users]}
        for collection in COLLECTIONS:
            command = ["tablesdb", "list-rows", "--database-id", DATABASE, "--table-id", collection]
            records[collection] = read_all(command, "rows")
        counts = {name: len(items) for name, items in records.items()}
        snapshot = {"format": FORMAT, "project": PROJECT, "database": DATABASE,
                    "counts": counts, "records": records}
        with temporary.open("w", encoding="utf-8") as stream:
            json.dump(snapshot, stream, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    return counts


def read_snapshot(path):
    with path.open(encoding="utf-8") as stream:
        snapshot = json.load(stream)
    if (snapshot["format"], snapshot["project"], snapshot["database"]) != (FORMAT, PROJECT, DATABASE):
        raise ValueError("Not a Sapphire migration snapshot for this database")
    records = snapshot["records"]
    if set(records) != {"users", *COLLECTIONS}:
        raise ValueError("Snapshot does not contain exactly the expected users and four collections")
    if snapshot["counts"] != {name: len(items) for name, items in records.items()}:
        raise ValueError("Snapshot counts do not match its contents")
    return records


def json_text(value):
    # Preserve the original payload, including fields this version of the app doesn't know.
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def identities(snapshot, destination):
    users = read_snapshot(snapshot)["users"]
    manifest = {"format": "sapphire-identities-v1", "users": [
        {key: user[key] for key in USER_FIELDS} for user in users
    ]}
    with new_file(destination) as temporary:
        temporary.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    return {"accounts": len(users), "friends": sum("friends" in user["labels"] for user in users)}


def audit_references(records):
    owners = {doc["$id"]: doc["userId"] for doc in records["leaderboard"]}
    counts = {"matched": 0, "missing_in_source": 0, "different_owner": 0, "averages_only_markers": 0}
    for doc in records["sapphire-storage"]:
        payload = json.loads(json_text(doc["payload"]))
        averages_only = (payload.get("leaderboardPrivacy") or {}).get("averagesOnly") is True
        for subject in payload.get("subjects") or []:
            for assessment in subject.get("assessments") or []:
                mark_id = assessment.get("leaderboardDocId")
                if not mark_id:
                    continue
                if averages_only:
                    # These mark participation in a subject average; no individual row is expected.
                    counts["averages_only_markers"] += 1
                elif mark_id not in owners:
                    counts["missing_in_source"] += 1
                elif owners[mark_id] != doc["$id"]:
                    counts["different_owner"] += 1
                else:
                    counts["matched"] += 1
    return counts


def presence_row(doc):
    if doc["$id"] != doc["userId"]:
        raise ValueError("Presence document ID does not match its owner")
    return doc["userId"], doc["userName"], doc["lastSeen"]


# Source, destination, columns (primary key first), and the adapter's field mapping.
TABLES = (
    ("users", "users", "id,email,name,email_verified,enabled,created_at",
     lambda u: (u["$id"], u["email"], u["name"], u["emailVerification"], u["status"], u["$createdAt"])),
    ("sapphire-storage", "user_data", "user_id,user_name,payload,updated_at",
     lambda d: (d["$id"], d.get("userName") or "", json_text(d["payload"]), d["$updatedAt"])),
    ("leaderboard", "leaderboard", "id,user_id,user_name,subject_name,assessment_name,score,total,percent,weight,updated_at",
     lambda d: (d["$id"], d["userId"], d["userName"], d["subjectName"], d["assessmentName"],
                d["score"], d["total"], d["percent"], d.get("weight"), d["$updatedAt"])),
    ("presence", "presence", "user_id,user_name,last_seen", presence_row),
    ("schedules", "schedules", "id,title,description,data,created_at",
     lambda d: (d["$id"], d["title"], d.get("description"), json_text(d["data"]), d["$createdAt"])),
)


def check_database(connection):
    if connection.execute("PRAGMA user_version").fetchone() != (1,):
        raise ValueError("Expected a Sapphire schema version 1 database")
    if connection.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise ValueError("SQLite integrity check failed")
    if connection.execute("PRAGMA foreign_key_check").fetchone():
        raise ValueError("Unresolved record owner in SQLite database")


def verify(connection, records):
    check_database(connection)
    counts = {}
    for source, table, columns, row in TABLES:
        actual = connection.execute(f"SELECT {columns} FROM {table} ORDER BY 1")
        expected = sorted((row(doc) for doc in records[source]), key=lambda entry: entry[0])
        if actual.fetchall() != expected:
            raise ValueError(f"{table}: restored data does not match the snapshot")
        counts[table] = len(expected)
    return counts


def restore(snapshot, destination):
    records = read_snapshot(snapshot)
    with new_file(destination) as temporary, closing(sqlite3.connect(temporary)) as connection:
        connection.execute("PRAGMA foreign_keys = ON")
        connection.executescript((SERVER / "schema.sql").read_text(encoding="utf-8"))
        with connection:
            for source, table, columns, row in TABLES:
                placeholders = ",".join("?" for _ in columns.split(","))
                for doc in records[source]:
                    try:
                        connection.execute(f"INSERT INTO {table} ({columns}) VALUES ({placeholders})", row(doc))
                    except (sqlite3.Error, ValueError, KeyError, TypeError) as exc:
                        raise ValueError(f"Could not restore {source} record {doc.get('$id')}: {exc}") from exc
        return verify(connection, records)


def open_existing(path, mode="ro"):
    return closing(sqlite3.connect(f"{path.resolve().as_uri()}?mode={mode}", uri=True))


def backup(database, destination):
    # SQLite's backup API includes committed WAL pages, even while the server is running.
    with open_existing(database) as source, new_file(destination) as temporary:
        with closing(sqlite3.connect(temporary)) as copy:
            source.backup(copy, pages=128)
            copy.execute("PRAGMA journal_mode=DELETE")
            check_database(copy)
    return {"backup": str(destination)}


def vps_command(host, command, key):
    options = ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=10",
               "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=2"]
    if sys.platform == "darwin":
        options.extend(["-o", "UseKeychain=yes"])
    if key is not None:
        options.extend(["-o", "IdentitiesOnly=yes", "-i", str(key.expanduser())])
    return ["ssh", *options, "--", host, shlex.join(["sudo", "-n", "-u", "sapphire", *command])]


def pull_backup(host, directory, key):
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    destination = directory / f"sapphire-{stamp}.sqlite3"
    script = f"""set -eu
umask 077
work=$(mktemp -d)
trap 'rm -f -- "$work/backup.sqlite3"; rmdir -- "$work"' EXIT
python3 {VPS_MANAGER} backup {VPS_DATABASE} "$work/backup.sqlite3" >/dev/null
cat "$work/backup.sqlite3"
"""
    with new_file(destination) as temporary:
        with temporary.open("wb") as copy:
            subprocess.run(vps_command(host, ["bash", "-s"], key), input=script.encode(), stdout=copy,
                           check=True, timeout=120)
        with open_existing(temporary) as connection:
            check_database(connection)
    return {"backup": str(destination)}


def publish_schedule(database, file, schedule_id, title, description):
    data = sys.stdin.buffer.read().decode("utf-8") if file == Path("-") else file.read_text(encoding="utf-8")
    schedule = json.loads(data)
    if not isinstance(schedule, dict) or not isinstance(schedule.get("subjects"), list):
        raise ValueError("Expected a school schedule JSON with a subjects array")
    with open_existing(database, "rw") as connection, connection:
        connection.execute("""
            INSERT INTO schedules (id, title, description, data, created_at)
            VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
            ON CONFLICT(id) DO UPDATE SET title=excluded.title, description=excluded.description, data=excluded.data
        """, (schedule_id, title, description, data))
    return {"published": schedule_id}


def push_schedule(host, file, schedule_id, title, description, key):
    command = ["python3", VPS_MANAGER, "publish-schedule", "--", VPS_DATABASE, "-", schedule_id, title]
    if description is not None:
        command.append(description)
    with file.open("rb") as schedule:
        result = subprocess.run(vps_command(host, command, key), stdin=schedule, stdout=subprocess.PIPE,
                                check=True, text=True, timeout=120)
    return json.loads(result.stdout)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("inventory", help="list live database, table, bucket, function and site IDs")
    commands.add_parser("export", help="snapshot users and the four application tables").add_argument("snapshot", type=Path)
    commands.add_parser("audit", help="check saved leaderboard references in the source").add_argument("snapshot", type=Path)
    action = commands.add_parser("identities", help="write a users-only input file for the Clerk CLI")
    action.add_argument("snapshot", type=Path)
    action.add_argument("destination", type=Path)
    for command, help_text in (("restore", "restore into a new SQLite database"), ("verify", "compare every imported field")):
        action = commands.add_parser(command, help=help_text)
        action.add_argument("snapshot", type=Path)
        action.add_argument("database", type=Path)
    action = commands.add_parser("backup", help="create a checked, standalone SQLite backup")
    action.add_argument("database", type=Path)
    action.add_argument("destination", type=Path)
    action = commands.add_parser("pull-backup", help="store a checked SQLite backup off the VPS")
    action.add_argument("host", help="SSH destination, user@host")
    action.add_argument("directory", type=Path)
    action.add_argument("--identity-file", type=Path)
    action = commands.add_parser("publish-schedule", help="publish a schedule directly on the database host")
    action.add_argument("database", type=Path)
    action.add_argument("file", type=Path, help="schedule JSON file, or - for standard input")
    action.add_argument("id")
    action.add_argument("title")
    action.add_argument("description", nargs="?")
    action = commands.add_parser("push-schedule", help="publish a schedule over SSH")
    action.add_argument("host", help="SSH destination, user@host")
    action.add_argument("file", type=Path)
    action.add_argument("id")
    action.add_argument("title")
    action.add_argument("description", nargs="?")
    action.add_argument("--identity-file", type=Path)
    args = parser.parse_args()
    if args.command == "inventory":
        result = inventory()
    elif args.command == "export":
        result = export(args.snapshot)
    elif args.command == "audit":
        result = audit_references(read_snapshot(args.snapshot))
    elif args.command == "identities":
        result = identities(args.snapshot, args.destination)
    elif args.command == "restore":
        result = restore(args.snapshot, args.database)
    elif args.command == "verify":
        with open_existing(args.database) as connection:
            connection.execute("BEGIN")
            result = verify(connection, read_snapshot(args.snapshot))
    elif args.command == "backup":
        result = backup(args.database, args.destination)
    elif args.command == "pull-backup":
        result = pull_backup(args.host, args.directory, args.identity_file)
    elif args.command == "publish-schedule":
        result = publish_schedule(args.database, args.file, args.id, args.title, args.description)
    else:
        result = push_schedule(args.host, args.file, args.id, args.title, args.description, args.identity_file)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, sqlite3.Error, subprocess.SubprocessError) as error:
        sys.exit(f"Migration stopped: {error}")

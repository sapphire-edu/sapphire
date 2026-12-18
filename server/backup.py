#!/usr/bin/env python3
"""Snapshot, verify, compress and prune the Sapphire SQLite database.

Run by sapphire-backup.timer as the API's own user. The API keeps serving: SQLite's
online backup API copies committed WAL pages into a standalone file without taking a
lock that blocks writers, so this never has to stop or restart the service.

Every archive is opened and checked before it is kept. A run that fails exits
non-zero, leaves the previous archives alone and never prunes.
"""

import argparse
import fcntl
import gzip
import hashlib
import json
import os
import re
import shutil
import sqlite3
import sys
import tempfile
from contextlib import closing
from datetime import datetime, time, timedelta, timezone
from pathlib import Path

DATABASE = Path(os.environ.get("SAPPHIRE_DATABASE", "/var/lib/sapphire/sapphire.sqlite3"))
DIRECTORY = Path(os.environ.get("SAPPHIRE_BACKUP_DIR", "/var/backups/sapphire"))
DAILY = 14
WEEKLY = 8
# Keep in step with OnCalendar= in sapphire-backup.timer.
SCHEDULE = time(2, 30)
TABLES = ("users", "user_data", "leaderboard", "presence", "schedules")
ARCHIVE = re.compile(r"^sapphire-(\d{8}T\d{6}Z)\.sqlite3\.gz$")
BLOCK = 1 << 20


def now_utc():
    return datetime.now(timezone.utc)


def stamp(moment):
    return moment.strftime("%Y%m%dT%H%M%SZ")


def iso(moment):
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def log(message):
    print(f"{iso(now_utc())} {message}", flush=True)


def sha256(path, compressed=False):
    digest = hashlib.sha256()
    opener = gzip.open if compressed else open
    with opener(path, "rb") as stream:
        for block in iter(lambda: stream.read(BLOCK), b""):
            digest.update(block)
    return digest.hexdigest()


def snapshot(database, destination):
    """Copy committed pages out of the live WAL database with the online backup API."""
    uri = f"{database.resolve().as_uri()}?mode=ro"
    with closing(sqlite3.connect(uri, uri=True, timeout=30)) as source:
        with closing(sqlite3.connect(destination)) as copy:
            source.backup(copy, pages=256, sleep=0.02)
            copy.execute("PRAGMA journal_mode=DELETE")
            copy.commit()


def verify(database):
    """Open a finished snapshot and prove it still holds the gradebook's tables."""
    uri = f"{database.resolve().as_uri()}?mode=ro&immutable=1"
    with closing(sqlite3.connect(uri, uri=True, timeout=30)) as connection:
        integrity = connection.execute("PRAGMA integrity_check").fetchall()
        if integrity != [("ok",)]:
            raise ValueError(f"integrity_check returned {integrity[:3]}")
        foreign_keys = connection.execute("PRAGMA foreign_key_check").fetchall()
        if foreign_keys:
            raise ValueError(f"foreign_key_check found {len(foreign_keys)} broken references")
        counts = {table: connection.execute(f"SELECT count(*) FROM {table}").fetchone()[0] for table in TABLES}
        return {
            "integrity_check": "ok",
            "user_version": connection.execute("PRAGMA user_version").fetchone()[0],
            "counts": counts,
            "foreign_key_violations": 0,
        }


def compress(source, destination):
    """gzip the snapshot next to its destination, then publish it with one rename."""
    temporary = destination.with_name(f".{destination.name}.{os.getpid()}")
    try:
        with temporary.open("wb") as raw:
            with gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0, compresslevel=9) as archive:
                with source.open("rb") as data:
                    shutil.copyfileobj(data, archive, BLOCK)
            raw.flush()
            os.fsync(raw.fileno())
        os.chmod(temporary, 0o644)
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)


def archives(directory):
    found = {}
    for path in directory.iterdir():
        match = ARCHIVE.match(path.name)
        if match and path.is_file() and not path.is_symlink():
            moment = datetime.strptime(match.group(1), "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
            found[moment] = path
    return found


def plan_retention(found, daily, weekly):
    """Keep the newest `daily` archives plus the newest archive of each of `weekly` weeks."""
    newest = sorted(found, reverse=True)
    keep = set(newest[:daily])
    weeks = {}
    for moment in newest:
        key = moment.isocalendar()[:2]
        if key not in weeks:
            if len(weeks) == weekly:
                break
            weeks[key] = moment
    keep.update(weeks.values())
    return keep, [moment for moment in newest if moment not in keep]


def next_run(now):
    candidate = now.replace(hour=SCHEDULE.hour, minute=SCHEDULE.minute, second=0, microsecond=0)
    return candidate if candidate > now else candidate + timedelta(days=1)


def write_status(path, record):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(dir=path.parent, prefix=".status-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(record, stream, indent=2)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(name, 0o644)
        os.replace(name, path)
    finally:
        Path(name).unlink(missing_ok=True)


def backup(database, directory, status, daily, weekly, now):
    directory.mkdir(parents=True, exist_ok=True, mode=0o750)
    with (directory / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            return _backup(database, directory, status, daily, weekly, now)
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)


def _backup(database, directory, status, daily, weekly, now):
    started = now
    archive = directory / f"sapphire-{stamp(started)}.sqlite3.gz"
    while archive.exists():
        started += timedelta(seconds=1)
        archive = directory / f"sapphire-{stamp(started)}.sqlite3.gz"
    raw = directory / f".sapphire-{os.getpid()}.sqlite3"
    raw.unlink(missing_ok=True)
    try:
        log(f"snapshotting {database}")
        snapshot(database, raw)
        checked = verify(raw)
        digest = sha256(raw)
        log(f"verified {archive.name}: integrity_check=ok counts={json.dumps(checked['counts'], sort_keys=True)}")
        compress(raw, archive)
        if sha256(archive, compressed=True) != digest:
            archive.unlink(missing_ok=True)
            raise ValueError("the compressed archive does not decompress to the verified snapshot")
        stored = sha256(archive)
        raw.unlink(missing_ok=True)

        found = archives(directory)
        keep, pruned = plan_retention(found, daily, weekly)
        for moment in pruned:
            found[moment].unlink()
        log(f"stored {archive.name} ({archive.stat().st_size} bytes), pruned {len(pruned)} old archive(s)")

        finished = now_utc()
        record = {
            "verified_at": int(finished.timestamp()),
            "verified_iso": iso(finished),
            "path": str(archive),
            "archive": archive.name,
            "size": archive.stat().st_size,
            "sha256": stored,
            "database_sha256": digest,
            "integrity_check": checked["integrity_check"],
            "user_version": checked["user_version"],
            "counts": checked["counts"],
            "foreign_key_violations": checked["foreign_key_violations"],
            "duration_seconds": round((finished - started).total_seconds(), 2),
            "retention": {"daily": daily, "weekly": weekly, "archives": len(found) - len(pruned)},
            "schedule": "daily 02:30 UTC",
            "next_scheduled": iso(next_run(finished)),
        }
        write_status(status, record)
        return record
    finally:
        raw.unlink(missing_ok=True)


def record_failure(status, error):
    """Keep the last good verification on the dashboard, and say that a run failed."""
    log(f"backup failed: {error}")
    try:
        record = json.loads(status.read_text(encoding="utf-8"))
        if not isinstance(record, dict):
            record = {}
    except (OSError, ValueError):
        record = {}
    record["last_failure"] = str(error)[:300]
    record["last_failure_at"] = int(now_utc().timestamp())
    try:
        write_status(status, record)
    except OSError as write_error:
        log(f"could not record the failure in {status}: {write_error}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, default=DATABASE)
    parser.add_argument("--directory", type=Path, default=DIRECTORY)
    parser.add_argument("--status", type=Path)
    parser.add_argument("--daily", type=int, default=DAILY)
    parser.add_argument("--weekly", type=int, default=WEEKLY)
    parser.add_argument("--now", help=argparse.SUPPRESS)
    args = parser.parse_args()
    status = args.status or args.directory / "backup.json"
    now = (datetime.strptime(args.now, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
           if args.now else now_utc())
    try:
        record = backup(args.database, args.directory, status, args.daily, args.weekly, now)
    except (OSError, ValueError, sqlite3.Error) as error:
        record_failure(status, error)
        return 1
    log(f"backup complete: {record['path']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env bash
# Prove an off-site archive is a real backup: decrypt it, rebuild a scratch database from it,
# check its integrity and compare its table counts with the facts recorded when it was taken.
set -euo pipefail

passphrase=${SAPPHIRE_BACKUP_PASSPHRASE:?set SAPPHIRE_BACKUP_PASSPHRASE}
incoming=${1:?usage: restore-drill.sh <directory holding the .gpg archive and backup-metadata.json>}
max_age=${SAPPHIRE_DRILL_MAX_AGE:-691200}

encrypted=$(find "$incoming" -maxdepth 1 -name '*.gpg' -print -quit)
metadata=$incoming/backup-metadata.json
if [[ -z $encrypted || ! -f $metadata ]]; then
    echo 'Expected a .gpg archive and backup-metadata.json' >&2
    ls -l "$incoming" >&2
    exit 1
fi

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
umask 077

if ! printf '%s' "$passphrase" | gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 0 \
    --decrypt --output "$work/archive.sqlite3.gz" -- "$encrypted"; then
    echo 'Decryption failed: wrong passphrase, or the archive is damaged' >&2
    exit 1
fi
if [[ $(head -c 16 "$work/archive.sqlite3.gz") == "SQLite format 3" ]]; then
    echo 'The off-site file is a plaintext database, not a GPG message' >&2
    exit 1
fi
gzip -dc -- "$work/archive.sqlite3.gz" > "$work/archive.sqlite3"

python3 - "$work" "$metadata" "$max_age" <<'PY'
import datetime, hashlib, json, os, sqlite3, sys

work, metadata, max_age = sys.argv[1], sys.argv[2], int(sys.argv[3])
expected = json.load(open(metadata, encoding='utf-8'))
archive = os.path.join(work, 'archive.sqlite3')
scratch = os.path.join(work, 'scratch.sqlite3')
TABLES = ('users', 'user_data', 'leaderboard', 'presence', 'schedules')


def fail(message):
    print(f'RESTORE DRILL FAILED: {message}', file=sys.stderr)
    raise SystemExit(1)


def sha256(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as stream:
        for block in iter(lambda: stream.read(1 << 20), b''):
            digest.update(block)
    return digest.hexdigest()


age = int(datetime.datetime.now(datetime.timezone.utc).timestamp()) - int(expected.get('verified_at') or 0)
if age > max_age:
    fail(f'the newest off-site archive was verified {age}s ago, past the {max_age}s limit')
if sha256(archive) != expected.get('database_sha256', expected.get('sha256')):
    fail('the decrypted archive does not match the recorded database sha256')

source = sqlite3.connect(f'file:{archive}?mode=ro', uri=True, timeout=30)
integrity = source.execute('PRAGMA integrity_check').fetchall()
if integrity != [('ok',)]:
    fail(f'the pulled archive fails integrity_check: {integrity[:3]}')
with source:
    source.execute(f"VACUUM INTO '{scratch.replace(chr(39), chr(39) * 2)}'")
source.close()

restored = sqlite3.connect(f'file:{scratch}?mode=ro', uri=True, timeout=30)
if restored.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
    fail('the restored scratch database fails integrity_check')
broken = restored.execute('PRAGMA foreign_key_check').fetchall()
if broken:
    fail(f'the restored database has {len(broken)} broken references')
version = restored.execute('PRAGMA user_version').fetchone()[0]
if version != expected.get('user_version', 1):
    fail(f'the restored database is schema version {version}, not {expected.get("user_version")}')

counts = {table: restored.execute(f'SELECT count(*) FROM {table}').fetchone()[0] for table in TABLES}
if counts != expected.get('counts'):
    fail(f'restored counts {counts} do not match the recorded {expected.get("counts")}')

print(f"Archive      {expected.get('archive')} verified {expected.get('verified_iso')} ({age}s ago)")
print(f"Checksum     database sha256 {expected.get('database_sha256', '')[:16]}… matches the recorded value")
print(f"Restored     1 database rebuilt from the archive, integrity_check ok, schema version {version}")
for table in TABLES:
    print(f"  {table:<12} {counts[table]}")
print('RESTORE DRILL PASSED')
PY

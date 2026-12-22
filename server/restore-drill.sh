#!/usr/bin/env bash
# Prove an off-site archive is a real backup: decrypt it, rebuild a scratch database from it,
# check its integrity and compare its table counts with the facts recorded when it was taken.
set -euo pipefail

passphrase=${SAPPHIRE_BACKUP_PASSPHRASE:?set SAPPHIRE_BACKUP_PASSPHRASE}
incoming=${1:?usage: restore-drill.sh <directory holding the encrypted backup and metadata>}
max_age=${SAPPHIRE_DRILL_MAX_AGE:-691200}

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
umask 077

metadata="$work/backup-metadata.json"
if [[ -f "$incoming/archive.sqlite3.gz.gpg" && -f "$incoming/backup-metadata.json.gpg" ]]; then
    encrypted="$incoming/archive.sqlite3.gz.gpg"
    if ! printf '%s' "$passphrase" | gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 0 \
        --decrypt --output "$metadata" -- "$incoming/backup-metadata.json.gpg"; then
        echo "Encrypted metadata decryption failed" >&2
        exit 1
    fi
elif [[ ! -f "$incoming/archive.sqlite3.gz.gpg" && ! -f "$incoming/backup-metadata.json.gpg" ]]; then
    # Read legacy archives without exposing their plaintext metadata in logs.
    encrypted=$(find "$incoming" -maxdepth 1 -name '*.sqlite3.gz.gpg' ! -name 'backup-metadata.json.gpg' -print -quit)
    if [[ -z $encrypted || ! -f "$incoming/backup-metadata.json" ]]; then
        echo "Expected encrypted archive and metadata" >&2
        exit 1
    fi
    metadata="$incoming/backup-metadata.json"
else
    echo "Incomplete encrypted backup bundle" >&2
    exit 1
fi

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
    fail('the newest off-site archive is older than the configured limit')
if sha256(archive) != expected.get('database_sha256', expected.get('sha256')):
    fail('the decrypted archive does not match the recorded database sha256')

source = sqlite3.connect(f'file:{archive}?mode=ro', uri=True, timeout=30)
integrity = source.execute('PRAGMA integrity_check').fetchall()
if integrity != [('ok',)]:
    fail('the pulled archive fails integrity_check')
with source:
    source.execute(f"VACUUM INTO '{scratch.replace(chr(39), chr(39) * 2)}'")
source.close()

restored = sqlite3.connect(f'file:{scratch}?mode=ro', uri=True, timeout=30)
if restored.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
    fail('the restored scratch database fails integrity_check')
broken = restored.execute('PRAGMA foreign_key_check').fetchall()
if broken:
    fail('the restored database has broken references')
version = restored.execute('PRAGMA user_version').fetchone()[0]
if version != expected.get('user_version', 1):
    fail('the restored database uses an unexpected schema version')

counts = {table: restored.execute(f'SELECT count(*) FROM {table}').fetchone()[0] for table in TABLES}
if counts != expected.get('counts'):
    fail('restored counts do not match recorded counts')

print('Archive freshness, database checksum, integrity, schema and table counts verified')
print('RESTORE DRILL PASSED')
PY

#!/usr/bin/env bash
# Pull the newest verified Sapphire archive off the VPS, check it, and encrypt it for storage.
# Used by .github/workflows/backup-offsite.yml; the plaintext archive is deleted before upload.
set -euo pipefail

host=${SAPPHIRE_DEPLOY_TARGET:?set SAPPHIRE_DEPLOY_TARGET to user@host}
passphrase=${SAPPHIRE_BACKUP_PASSPHRASE:?set SAPPHIRE_BACKUP_PASSPHRASE}
out=${1:?usage: offsite-backup.sh <output-directory>}
fresh=${SAPPHIRE_BACKUP_FRESH:-0}
max_age=${SAPPHIRE_BACKUP_MAX_AGE:-86400}

hash() {
    if command -v sha256sum > /dev/null; then
        sha256sum -- "$1" | cut -d' ' -f1
    else
        shasum -a 256 -- "$1" | cut -d' ' -f1
    fi
}

ssh_options=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=2)
if [[ -n ${SAPPHIRE_SSH_KEY:-} ]]; then
    ssh_options+=(-o IdentitiesOnly=yes -i "$SAPPHIRE_SSH_KEY")
fi
if [[ $(uname -s) == Darwin ]]; then
    ssh_options+=(-o UseKeychain=yes)
fi
remote() { ssh -T "${ssh_options[@]}" "$host" "$@"; }

mkdir -p "$out"
umask 077
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

if [[ $fresh == 1 ]]; then
    echo "Taking a fresh backup on $host"
    remote 'sudo -n systemctl start sapphire-backup.service'
fi

echo "Pulling the newest archive from $host"
remote 'sudo -n /usr/local/sbin/sapphire-backup-fetch' > "$out/archive.sqlite3.gz" 2> "$work/fetch.txt"

archive=$(sed -n 's/^archive=//p' "$work/fetch.txt" | head -n 1)
expected=$(sed -n 's/^sha256=//p' "$work/fetch.txt" | head -n 1)
database=$(sed -n 's/^database_sha256=//p' "$work/fetch.txt" | head -n 1)
verified_at=$(sed -n 's/^verified_at=//p' "$work/fetch.txt" | head -n 1)
if [[ -z $archive || -z $expected ]]; then
    echo 'The VPS did not report an archive name and its checksum' >&2
    cat -- "$work/fetch.txt" >&2
    exit 1
fi
age=$(( $(date -u +%s) - ${verified_at:-0} ))
if (( age > max_age )); then
    echo "The newest backup was verified ${age}s ago, past the ${max_age}s limit: the nightly run is failing" >&2
    exit 1
fi
actual=$(hash "$out/archive.sqlite3.gz")
if [[ $actual != "$expected" ]]; then
    echo "The pulled archive hashes to $actual, not the recorded $expected" >&2
    exit 1
fi
gzip -t -- "$out/archive.sqlite3.gz"
mv -f -- "$out/archive.sqlite3.gz" "$out/$archive"

encrypted="$out/$archive.gpg"
printf '%s' "$passphrase" | gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 0 \
    --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512 --output "$encrypted" -- "$out/$archive"
if [[ $(head -c 16 "$encrypted") == "SQLite format 3" ]] || [[ $(head -c 2 "$encrypted" | od -An -tx1 | tr -d ' \n') == 1f8b ]]; then
    echo 'The archive was not encrypted; refusing to upload it' >&2
    exit 1
fi
packets=$(gpg --batch --list-packets "$encrypted" 2> /dev/null || true)
case $packets in
    *'symkey enc packet'*) ;;
    *) echo 'The uploaded file is not a symmetric GPG message' >&2; exit 1 ;;
esac

if ! printf '%s' "$passphrase" | gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 0 \
    --decrypt --output "$work/roundtrip.gz" -- "$encrypted"; then
    echo 'The encrypted archive does not decrypt with the configured passphrase' >&2
    exit 1
fi
if [[ $(hash "$work/roundtrip.gz") != "$expected" ]]; then
    echo 'Decrypting the archive does not give back the verified bytes' >&2
    exit 1
fi
gzip -t -- "$work/roundtrip.gz"
if [[ -n $database && $(gzip -dc -- "$work/roundtrip.gz" | if command -v sha256sum > /dev/null; then sha256sum; else shasum -a 256; fi | cut -d' ' -f1) != "$database" ]]; then
    echo 'The pulled archive does not decompress to the verified database' >&2
    exit 1
fi

python3 - "$work/fetch.txt" "$archive" "$encrypted" "$expected" "$database" "$(hash "$encrypted")" > "$out/backup-metadata.json" <<'PY'
import datetime, json, sys
fetch, archive, encrypted, sha256, database_sha256, encrypted_sha256 = sys.argv[1:7]
facts = {}
for line in open(fetch, encoding='utf-8'):
    key, _, value = line.strip().partition('=')
    facts[key] = value
now = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
print(json.dumps({
    'archive': archive,
    'sha256': sha256,
    'database_sha256': database_sha256,
    'encrypted': encrypted.rsplit('/', 1)[-1],
    'encrypted_sha256': encrypted_sha256,
    'verified_at': int(facts.get('verified_at') or 0),
    'verified_iso': datetime.datetime.fromtimestamp(int(facts.get('verified_at') or 0), datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
    'counts': json.loads(facts.get('counts') or '{}'),
    'pulled_at': now,
}, indent=2))
PY

rm -f -- "$out/$archive"
size=$(wc -c < "$encrypted" | tr -d ' ')
echo "Stored ${archive}.gpg ($size bytes, AES-256) with metadata for ${archive}"

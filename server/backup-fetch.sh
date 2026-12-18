#!/usr/bin/env bash
# Stream the newest verified Sapphire archive to stdout, with its recorded facts on stderr.
# Installed root-owned and run by the off-site workflow with `sudo -n`.
set -euo pipefail
umask 077

dir=/var/backups/sapphire
status=$dir/backup.json

latest=
for path in "$dir"/sapphire-*.sqlite3.gz; do
    [[ -f $path && ! -L $path ]] || continue
    if [[ -z $latest || $path -nt $latest ]]; then
        latest=$path
    fi
done
if [[ -z $latest ]]; then
    echo 'No Sapphire backup archive is present' >&2
    exit 1
fi
if ! gzip -t -- "$latest"; then
    echo "The newest backup archive is not a readable gzip file: ${latest##*/}" >&2
    exit 1
fi

python3 - "$status" "${latest##*/}" <<'PY'
import json, sys
status, archive = sys.argv[1:3]
try:
    record = json.load(open(status, encoding='utf-8'))
except (OSError, ValueError) as error:
    record = {}
    print(f'warning: {status} is unreadable: {error}', file=sys.stderr)
print(f'archive={archive}', file=sys.stderr)
print(f'sha256={record.get("sha256", "")}', file=sys.stderr)
print(f'database_sha256={record.get("database_sha256", "")}', file=sys.stderr)
print(f'verified_at={record.get("verified_at", 0)}', file=sys.stderr)
print(f'counts={json.dumps(record.get("counts", {}), sort_keys=True)}', file=sys.stderr)
PY

cat -- "$latest"

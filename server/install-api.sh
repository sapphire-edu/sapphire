#!/usr/bin/env bash
# Installed root-owned on the VPS and used as the deploy key's forced command.
set -euo pipefail
umask 077

binary=/usr/local/bin/sapphire-api
limit=$((64 * 1024 * 1024))
exec 9>/run/lock/sapphire-api-deploy.lock
flock 9

release=$(mktemp -d /usr/local/bin/.sapphire-api.XXXXXXXX)
trap 'rm -f -- "$release/candidate" "$release/previous"; rmdir -- "$release"' EXIT
head -c "$((limit + 1))" > "$release/candidate"
if [[ $(stat -c %s "$release/candidate") -gt $limit ||
      $(file -b "$release/candidate") != "ELF 64-bit"*"x86-64"* ]]; then
    echo 'Expected an x86-64 Linux API binary under 64 MiB' >&2
    exit 1
fi

if cmp -s "$binary" "$release/candidate"; then
    echo 'The API binary is unchanged.'
    exit 0
fi

chmod 755 "$release/candidate"
ln "$binary" "$release/previous"
mv -fT "$release/candidate" "$binary"

if systemctl restart sapphire-api; then
    for attempt in {1..10}; do
        if [[ $(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 1 http://127.0.0.1:8080/me) == 401 ]]; then
            echo 'Sapphire API is ready.'
            exit 0
        fi
        sleep 1
    done
fi

echo 'The new API failed its readiness check; restoring the previous binary.' >&2
mv -fT "$release/previous" "$binary"
systemctl restart sapphire-api
exit 1

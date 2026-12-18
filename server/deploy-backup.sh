#!/usr/bin/env bash
# Install the nightly backup on an already configured Sapphire host. The database is untouched.
set -euo pipefail
host="${1:?usage: deploy-backup.sh user@vps [--bootstrap]}"
bootstrap=0
for argument in "${@:2}"; do
    case $argument in
        --bootstrap) bootstrap=1 ;;
        *) echo "Unknown option: $argument" >&2; exit 2 ;;
    esac
done

here=$(cd "$(dirname "$0")" && pwd)
files=(backup.py backup-fetch.sh sapphire-backup.service sapphire-backup.timer)
for file in "${files[@]}"; do
    [[ -r $here/$file ]] || { echo "Cannot read $here/$file" >&2; exit 1; }
done

payload=$(mktemp)
trap 'rm -f -- "$payload"' EXIT
COPYFILE_DISABLE=1 tar -czf "$payload" -C "$here" -- "${files[@]}"

ssh_options=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=2)
if [[ $(uname -s) == Darwin ]]; then
    ssh_options+=(-o UseKeychain=yes)
fi

if (( bootstrap )); then
    # First install only, over an account with full sudo: root owns the installer from here on.
    ssh -T "${ssh_options[@]}" "$host" 'sudo -n install -m 0755 -o root -g root /dev/stdin /usr/local/sbin/install-sapphire-backup' \
        < "$here/install-backup.sh"
fi

ssh -T "${ssh_options[@]}" "$host" 'sudo -n /usr/local/sbin/install-sapphire-backup' < "$payload"

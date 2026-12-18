#!/usr/bin/env bash
# The forced command for the GitHub deploy key. The key can install the API binary, start the
# backup, or stream the newest backup archive. It cannot install anything else and cannot run
# an arbitrary command.
set -euo pipefail
umask 077

case "${SSH_ORIGINAL_COMMAND:-}" in
    "" | "sudo -n /usr/local/sbin/install-sapphire-api")
        exec sudo -n /usr/local/sbin/install-sapphire-api
        ;;
    backup-run)
        exec sudo -n /usr/bin/systemctl start sapphire-backup.service
        ;;
    backup-fetch)
        exec sudo -n -u sapphire /usr/local/sbin/sapphire-backup-fetch
        ;;
    *)
        echo 'Refused: this key may install the API binary, start the backup, or fetch the newest archive.' >&2
        exit 1
        ;;
esac

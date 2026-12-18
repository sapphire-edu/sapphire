#!/usr/bin/env bash
# Install the nightly backup on an already configured Sapphire host and run one now.
# Runs as root on the VPS. The deploy key's forced sudo entry is written below.
set -euo pipefail
umask 077

lib=/usr/local/lib/sapphire
bin=/usr/local/sbin
units=/etc/systemd/system
data=/var/backups/sapphire
admin=/var/lib/sapphire-admin
limit=$((8 * 1024 * 1024))

exec 9>/run/lock/sapphire-backup-install.lock
flock 9

work=$(mktemp -d /tmp/.sapphire-backup.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT

head -c "$((limit + 1))" > "$work/payload.tar.gz"
if [[ $(stat -c %s "$work/payload.tar.gz") -gt $limit ]]; then
    echo "Expected a tarball under $limit bytes" >&2
    exit 1
fi
if ! tar -tzf "$work/payload.tar.gz" > /dev/null 2>&1; then
    echo 'Expected a readable gzipped tarball on stdin' >&2
    exit 1
fi
if tar --numeric-owner -tzf "$work/payload.tar.gz" 2>/dev/null | grep -Eq '(^/|(^|/)\.\.(/|$))'; then
    echo 'The tarball contains absolute or parent paths' >&2
    exit 1
fi

mkdir "$work/payload"
tar -xzf "$work/payload.tar.gz" -C "$work/payload" --no-same-owner --no-same-permissions
if [[ -n $(find "$work/payload" -type l -print -quit) ]]; then
    echo 'The tarball contains symlinks' >&2
    exit 1
fi
for file in backup.py backup-fetch.sh sapphire-backup.service sapphire-backup.timer; do
    [[ -f $work/payload/$file ]] || { echo "The tarball is missing $file" >&2; exit 1; }
done

install -d -m 0755 -o root -g root "$lib"
install -m 0755 -o root -g root "$work/payload/backup.py" "$lib/backup.py"
install -m 0755 -o root -g root "$work/payload/backup-fetch.sh" "$bin/sapphire-backup-fetch"
install -m 0644 -o root -g root "$work/payload/sapphire-backup.service" "$units/sapphire-backup.service"
install -m 0644 -o root -g root "$work/payload/sapphire-backup.timer" "$units/sapphire-backup.timer"

# The archive directory is readable only by the API's user and the dashboard's group.
if getent group sapphire-admin > /dev/null; then
    install -d -m 0750 -o sapphire -g sapphire-admin "$data"
else
    install -d -m 0750 -o sapphire -g sapphire "$data"
fi
chmod 0750 "$data"

# The dashboard reads its "Verified backup" time from backup.json; keep that path, point it here.
if [[ -d $admin ]]; then
    if [[ -f $admin/backup.json && ! -L $admin/backup.json ]]; then
        [[ -e $data/backup.json ]] || cp -p "$admin/backup.json" "$data/backup.json"
    fi
    ln -sfn "$data/backup.json" "$admin/backup.json"
    if getent group sapphire-admin > /dev/null; then
        chgrp sapphire-admin "$data/backup.json" 2>/dev/null || true
    fi
fi

# The GitHub deploy key may start the backup and stream the newest archive, nothing else.
if id sapphire-deploy > /dev/null 2>&1; then
    cat > "$work/sudoers" <<'SUDOERS'
sapphire-deploy ALL=(root) NOPASSWD: /usr/local/sbin/install-sapphire-backup ""
sapphire-deploy ALL=(root) NOPASSWD: /usr/local/sbin/sapphire-backup-fetch ""
sapphire-deploy ALL=(root) NOPASSWD: /usr/bin/systemctl start sapphire-backup.service ""
SUDOERS
    visudo -cf "$work/sudoers" > /dev/null
    install -m 0440 -o root -g root "$work/sudoers" /etc/sudoers.d/sapphire-backup
fi

systemctl daemon-reload
systemctl enable --now sapphire-backup.timer

if ! systemctl start sapphire-backup.service; then
    echo 'The first backup failed; the timer stays enabled and will retry.' >&2
    journalctl -u sapphire-backup.service --no-pager --lines 20 >&2 || true
    exit 1
fi

archive=$(ls -1t "$data"/sapphire-*.sqlite3.gz 2>/dev/null | head -n 1)
echo "Installed; newest archive: ${archive##*/}"
systemctl list-timers sapphire-backup.timer --no-pager || true

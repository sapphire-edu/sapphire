#!/usr/bin/env bash
# Install the nightly backup on an already configured Sapphire host and run one now.
# Runs as root, started by an administrator; the deploy key cannot run this installer.
set -euo pipefail
umask 077

lib=/usr/local/lib/sapphire
bin=/usr/local/sbin
units=/etc/systemd/system
data=/var/backups/sapphire
admin=/var/lib/sapphire-admin
keys=/var/lib/sapphire-deploy/.ssh/authorized_keys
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
for file in backup.py backup-fetch.sh sapphire-deploy-gateway.sh sapphire-backup.service sapphire-backup.timer; do
    [[ -f $work/payload/$file ]] || { echo "The tarball is missing $file" >&2; exit 1; }
done

install -d -m 0755 -o root -g root "$lib"
install -m 0755 -o root -g root "$work/payload/backup.py" "$lib/backup.py"
install -m 0755 -o root -g root "$work/payload/backup-fetch.sh" "$bin/sapphire-backup-fetch"
install -m 0755 -o root -g root "$work/payload/sapphire-deploy-gateway.sh" "$bin/sapphire-deploy-gateway"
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

# The deploy key gets two fixed operations, no installer: it cannot place root-owned code.
if id sapphire-deploy > /dev/null 2>&1; then
    cat > "$work/sudoers" <<'SUDOERS'
sapphire-deploy ALL=(root) NOPASSWD: /usr/bin/systemctl start sapphire-backup.service
sapphire-deploy ALL=(sapphire) NOPASSWD: /usr/local/sbin/sapphire-backup-fetch ""
SUDOERS
    visudo -cf "$work/sudoers" > /dev/null
    install -m 0440 -o root -g root "$work/sudoers" /etc/sudoers.d/sapphire-backup

    # Route the key through the gateway, which keeps the API deploy working and adds the backup
    # operations. Anything it does not recognise is refused.
    if [[ -f $keys ]]; then
        cp -p "$keys" "$work/keys.original"
        changed=$(python3 - "$keys" <<'ROUTE'
import sys
path = sys.argv[1]
lines = open(path, encoding='utf-8').read().splitlines(True)
changed = 0
for index, line in enumerate(lines):
    if 'install-sapphire-api' not in line or 'command="' not in line:
        continue
    head, marker, rest = line.partition('command="')
    _, _, tail = rest.partition('"')
    lines[index] = head + 'command="/usr/local/sbin/sapphire-deploy-gateway"' + tail
    changed += 1
if changed:
    open(path, 'w', encoding='utf-8').writelines(lines)
print(changed)
ROUTE
)
        if (( changed > 0 )); then
            install -m 0600 -o sapphire-deploy -g sapphire-deploy "$work/keys.original" "$keys.before-backup"
            awk '{ for (i = 1; i <= NF; i++) if ($i ~ /^(ssh-(ed25519|rsa)|ecdsa-sha2-nistp256)$/) { print $i, $(i + 1); break } }' \
                "$work/keys.original" > "$work/keys.before"
            awk '{ for (i = 1; i <= NF; i++) if ($i ~ /^(ssh-(ed25519|rsa)|ecdsa-sha2-nistp256)$/) { print $i, $(i + 1); break } }' \
                "$keys" > "$work/keys.after"
            if ! ssh-keygen -lf "$keys" > /dev/null 2>&1 || ! cmp -s "$work/keys.before" "$work/keys.after"; then
                install -m 0600 -o sapphire-deploy -g sapphire-deploy "$work/keys.original" "$keys"
                echo 'The rewritten authorized_keys did not validate; restored the previous file' >&2
                exit 1
            fi
            echo "deploy key: routed $changed forced command(s) through the backup gateway"
        else
            echo 'deploy key: already routed through the backup gateway'
        fi
    fi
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

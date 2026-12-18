# Backups

The production database is every student's gradebook. It is one SQLite file on the VPS, so it is
backed up twice: nightly on the VPS itself, and nightly again off the VPS into encrypted GitHub
artifacts, with a monthly restore drill that proves the off-site copy still restores.

Nothing in this page stops or restarts the API. SQLite's online backup API copies committed WAL
pages while the API keeps serving, so a backup never interrupts a student.

## What runs when

| When | What | Where it runs |
| --- | --- | --- |
| Daily 02:30 UTC | `sapphire-backup.service` (timer `sapphire-backup.timer`), `Persistent=true` so a missed run catches up | VPS, as user `sapphire` |
| Daily 03:15 UTC | `Off-site backup` workflow: pulls the newest verified archive, checks its hash, encrypts it, uploads an artifact | GitHub Actions |
| 1st of each month, 04:00 UTC | `Restore drill` workflow: downloads the newest artifact, decrypts it, rebuilds a scratch database and compares counts | GitHub Actions |

`Persistent=true` means a VPS that was off at 02:30 runs the backup at the next boot instead of
skipping the night.

Both workflows can be started by hand: **Actions → Off-site backup → Run workflow** (input `fresh`
takes a new backup before pulling) and **Actions → Restore drill → Run workflow** (optional `run_id`
to drill a specific night). The `production-api` environment only permits `main`, so a dispatch has
to run from `main`.

## Where the files live

On the VPS, all owned by `sapphire` with mode `0750` on the directory:

```
/var/backups/sapphire/sapphire-20261219T023001Z.sqlite3.gz   verified archive (gzip)
/var/backups/sapphire/backup.json                            status, read by the dashboard
/usr/local/lib/sapphire/backup.py                            the script
/usr/local/sbin/sapphire-backup-fetch                        streams the newest archive (as sapphire)
/usr/local/sbin/sapphire-deploy-gateway                      the deploy key's forced command
/usr/local/sbin/install-sapphire-backup                      installer (root, administrators only)
/etc/systemd/system/sapphire-backup.service|.timer           units
/etc/sudoers.d/sapphire-backup                               what the deploy key may run
```

`/var/lib/sapphire/sapphire.sqlite3` is the live database and is never written by a backup.

`backup.json` is the file the admin dashboard's System tab reads: `verified_at` (epoch seconds) is
shown as "Verified backup". `/var/lib/sapphire-admin/backup.json` is a symlink to it, because the
dashboard runs as a different user and only that directory is readable to it. A run that fails
keeps `verified_at` where it was and adds `last_failure` / `last_failure_at`, so a stale timestamp is
honest rather than hidden.

Off the VPS, each night's archive is an **AES-256 encrypted** file plus a small metadata file, kept
as the workflow artifact `sapphire-backup-<run id>` for **90 days**:

```
sapphire-20261219T023001Z.sqlite3.gz.gpg   gpg --symmetric, passphrase in SAPPHIRE_BACKUP_PASSPHRASE
backup-metadata.json                       archive name, sha256, verified_at, table counts
```

The plaintext archive is deleted before upload, so artifact storage never holds a readable
gradebook. The metadata file holds aggregate counts only, never rows.

## Retention

Pruning happens **only after** a new archive has been written and verified, oldest first.

- **14 daily** archives — the newest 14 runs, whatever days they fall on.
- **8 weekly** archives — the newest archive of each of the last 8 calendar weeks (ISO weeks).

Those two sets are unioned, so a copy is kept if it is either one of the last 14 runs or the newest
of one of the last 8 weeks — typically 15–20 files, about 3 MB compressed. A failed run prunes
nothing: the previous set stays exactly as it was.

Off-site artifacts roll off after 90 days on GitHub's side. Nothing else expires them.

## Restore by hand

Pick the archive you want: the newest local one, or an off-site one from the Actions artifact.

```bash
# 1. Get a verified database file out of an archive.
gzip -dc /var/backups/sapphire/sapphire-20261219T023001Z.sqlite3.gz > /tmp/restore.sqlite3

# Off-site instead: download the artifact from the Actions run, then
gpg --pinentry-mode loopback --decrypt --output /tmp/restore.sqlite3.gz \
  sapphire-20261219T023001Z.sqlite3.gz.gpg
gzip -dc /tmp/restore.sqlite3.gz > /tmp/restore.sqlite3

# 2. Check it before it goes anywhere near production.
sudo -n -u sapphire python3 - <<'PY'
import sqlite3
db = sqlite3.connect('file:/tmp/restore.sqlite3?mode=ro', uri=True)
print(db.execute('PRAGMA integrity_check').fetchall())
print(db.execute('PRAGMA foreign_key_check').fetchall())
for table in ('users', 'user_data', 'leaderboard', 'presence', 'schedules'):
    print(table, db.execute(f'SELECT count(*) FROM {table}').fetchone()[0])
PY
```

Then swap it in. This is the only operation on this page that stops the app, and it takes seconds:

```bash
# 3. Keep the current database instead of deleting it, and stop the API first.
sudo -n systemctl stop sapphire-api
sudo -n install -d -m 0700 -o sapphire -g sapphire /var/lib/sapphire/pre-restore
stamp=$(date -u +%Y%m%dT%H%M%SZ)
sudo -n mv /var/lib/sapphire/sapphire.sqlite3 /var/lib/sapphire/pre-restore/sapphire-$stamp.sqlite3
sudo -n rm -f /var/lib/sapphire/sapphire.sqlite3-wal /var/lib/sapphire/sapphire.sqlite3-shm

# 4. Install the verified copy as the live database.
sudo -n install -m 0600 -o sapphire -g sapphire /tmp/restore.sqlite3 /var/lib/sapphire/sapphire.sqlite3
sudo -n systemctl start sapphire-api

# 5. Confirm it is serving the restored data.
curl -s -o /dev/null -w '%{http_code}\n' https://api.sapphire.neonxsl.dev/me   # expect 401
```

`401` on `/me` is the expected answer for an unauthenticated request: the service is up. Sign in to
the app with a known account and confirm the gradebook loads before telling anyone it is fixed.
The pre-restore copy in `/var/lib/sapphire/pre-restore/` is the undo, and the nightly backup keeps
running against the restored database.

Restoring is a data change: if any grades were written after the archive was taken, they are gone.
Prefer the newest archive, and compare counts (`users`, `user_data`, `leaderboard`) with the live
database before swapping.

## Installing or updating the backup on the VPS

```bash
# From the repository, as an administrator (neon, which has full sudo):
bash server/deploy-backup.sh neon@<vps>
```

`deploy-backup.sh` installs `/usr/local/sbin/install-sapphire-backup` from stdin, then sends
`backup.py`, the fetch helper, the gateway and the two units to it. The installer writes them
root-owned, prepares `/var/backups/sapphire`, points `/var/lib/sapphire-admin/backup.json` at the
status file, installs `/etc/sudoers.d/sapphire-backup`, routes the GitHub deploy key through
`sapphire-deploy-gateway`, and then runs one backup. It is idempotent and never restarts the API.

**This is an administrator command on purpose.** The deploy key cannot install anything: its
`authorized_keys` entry is a forced command, and the gateway it now runs accepts three exact
operations — the API install it already had, `backup-run`, and `backup-fetch` — and refuses
everything else. Nothing the deploy account can send can place root-owned code on the host.

The first install rewrites the key's `command="sudo -n /usr/local/sbin/install-sapphire-api"` to
`command="/usr/local/sbin/sapphire-deploy-gateway"`. It keeps a copy of the previous file at
`/var/lib/sapphire-deploy/.ssh/authorized_keys.before-backup`, verifies that both keys still parse
and that the key material is byte-identical, and restores the copy if either check fails. To undo the
routing by hand:

```bash
sudo -n cp -p /var/lib/sapphire-deploy/.ssh/authorized_keys.before-backup \
  /var/lib/sapphire-deploy/.ssh/authorized_keys
```

The off-site workflows need the environment secret `SAPPHIRE_BACKUP_PASSPHRASE` in
`production-api`; without it they fail immediately rather than uploading a plaintext archive. Keep a
copy in a password manager: GitHub will not show it again, and it is the only way to decrypt a
downloaded artifact.

## Checking it is healthy

```bash
sudo -n -u sapphire cat /var/backups/sapphire/backup.json          # verified_at, counts, sha256
sudo -n systemctl list-timers sapphire-backup.timer                # next run
sudo -n journalctl -u sapphire-backup.service -n 40 --no-pager     # last run's log
sudo -n -u sapphire ls -l /var/backups/sapphire                    # the archive set
```

A healthy `backup.json` has `integrity_check: "ok"`, counts that look like the live database, and a
`verified_at` from the last night.

## When something fails

**The nightly run fails.** The journal says why and the previous archives are untouched. Common
causes: `/var/lib/sapphire/sapphire.sqlite3` unreadable, disk full, or a `foreign_key_check`
failure in the live data. Fix the cause and run `sudo -n systemctl start sapphire-backup.service`
to take the night's backup by hand. If the database itself is corrupt, take a snapshot immediately
(`manage.py pull-backup`) before anything else touches it.

**The off-site workflow fails.** It fails on purpose when it cannot prove the archive: no archive
on the VPS, a hash mismatch, a stale `verified_at` (over 24 hours), a decryption that does not
round-trip, or a missing passphrase. A hash mismatch means the pull was corrupted in transit — run
it again; a second failure means the archive on the VPS is damaged, so compare
`sha256sum /var/backups/sapphire/<newest>` with `backup.json`. A stale timestamp means the VPS
timer is not running: check `systemctl list-timers` and the journal.

**The restore drill fails.** This is the one alarm that matters, because it means the off-site copy
is not a backup. Read the message: a count mismatch or an `integrity_check` failure means the
archive that the nightly job produced is wrong, so treat the VPS copy as suspect, take a fresh
`manage.py pull-backup` immediately, and investigate before the next night overwrites the window.
"No artifact exists in the last 90 days" means the off-site workflow has not run for a quarter —
check its schedule and the workflow's history. Never silence a drill failure without a newer archive
that passes.

## What is not covered

- **Staging.** `sapphire-stage-api` has its own database and is not backed up; it is rebuildable.
- **The dashboard.** `/var/lib/sapphire-admin` holds a read-only snapshot and audit log, not the
  source of truth.
- **Point-in-time recovery.** These are daily snapshots. A grade overwritten at noon cannot be
  recovered from the 02:30 copy of the same day; the previous night's archive and the audit log in
  the dashboard are the only history.

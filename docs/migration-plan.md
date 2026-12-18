# Sapphire migration and runbook

## Cutover: 1 December 2026

The production app is [app.sapphire.neonxsl.dev](https://app.sapphire.neonxsl.dev/). GitHub Pages serves the Clerk frontend; the Oracle VPS runs the Rust API and SQLite. Returning users sign in again with the same Google account. The app keeps its original origin and browser storage keys, so local grades and settings still load on the same device.

The final Appwrite export was taken with client access to the four tables disabled. A second export matched it, and the SQLite restore and off-host copy were verified against it.

| Appwrite source | SQLite or Clerk destination | Count |
|---|---|---:|
| Users | Clerk users and SQLite `users` | 14 |
| `sapphire-storage` | `user_data` | 12 |
| `leaderboard` | `leaderboard` | 33 |
| `presence` | `presence` | 5 |
| `schedules` | `schedules` | 1 |

Seven accounts kept their friends access. The 33 leaderboard rows are subject averages. Their IDs were copied unchanged. One gradebook already referenced 24 missing individual leaderboard rows in Appwrite; the snapshot preserves those saved references and grades. The `textbooks` bucket was empty and there were no functions. Appwrite Sites deployment and DNS settings were saved for rollback.

## Authentication and API

- Clerk production uses Google only (`app_3MqFdvouxGyniXuLy7eYiy6hiUf`, `ins_3MqFuu5bJOpzovKqf36IB8hKlBK`). The Google callback is `https://clerk.sapphire.neonxsl.dev/v1/oauth_callback` and the hosted sign-in is `https://accounts.sapphire.neonxsl.dev/sign-in`.
- New browser sessions have a one-year maximum lifetime and no inactivity timeout. Previously issued sessions keep their original expiry. Clerk still rotates the short-lived API tokens.
- Each imported user has the original Appwrite ID as `external_id`. The normal session claims in `server/migration/clerk-config.json` include `aud: sapphire-api`, `sapphire_id` (`external_id` or the Clerk ID for a new user), email, name, and `friend` from Clerk public metadata. Google links to the matching verified email on the user's first sign-in. This was verified with a migrated account on staging, including the same gradebook ID and friends access.
- The API verifies the signing key, Clerk issuer, audience, `sid`, expiry, and exact site origin in `azp`. The production API's CORS allowlist uses that same origin. Its `/me/data` reads and writes use the signed user ID. The `/leaderboard`, `/presence`, `/schedules`, and `/events` routes require `friend: true`; only an entry's owner can update or delete it. The event stream carries refresh notices and the browser retries or polls if it disconnects.

## VPS and releases

The Oracle VPS `aurora` runs Ubuntu 24.04 x86-64. `api.sapphire.neonxsl.dev` uses the custom domain on the `sapphire-api-proxy` Cloudflare Worker (`server/api-proxy.mjs`) for HTTPS at this nested hostname. It forwards requests through the existing `sapphire.neonxsl.dev` tunnel hostname with an `/api` prefix. Caddy strips the prefix and proxies to the Rust service. Caddy binds to `127.0.0.1:8788`, leaving TURN on 443. Staging uses its own same-origin `/api` route and data.

| | Production | Staging |
|---|---|---|
| Website | `app.sapphire.neonxsl.dev` (GitHub Pages) | `sapphire-stage.neonxsl.dev` |
| Public API | `https://api.sapphire.neonxsl.dev` | `https://sapphire-stage.neonxsl.dev/api` |
| Static releases | GitHub Pages artifact | `/srv/sapphire-stage/current` |
| API | `sapphire-api.service`, port `8080` | `sapphire-stage-api.service`, port `8081` |
| Service config | `/etc/sapphire/api.env` | `/etc/sapphire-stage/api.env` |
| SQLite state | `/var/lib/sapphire/sapphire.sqlite3` | `/var/lib/sapphire-stage/sapphire.sqlite3` |

The static Rust binary is installed at `/usr/local/bin/sapphire-api` and is shared by both API services. The API uses WAL; back it up using SQLite's online backup API. The Clerk JWT public key is read from `clerk-public.pem` next to each environment file; if Clerk rotates its signing key, update both PEM files and restart both services. Staging writes only to its copy of the data.

- `.github/workflows/pages.yml` packages the site using the `CLERK_PUBLISHABLE_KEY` repository variable and publishes the artifact after frontend changes on `main`. The custom domain is set under GitHub Pages and has a DNS-only CNAME to `sapphire-edu.github.io`.
- `.github/workflows/api.yml` tests and deploys after Rust source, schema, dependency, or API workflow changes on `main`. The `production-api` environment stores a restricted `SAPPHIRE_DEPLOY_KEY` secret and `SAPPHIRE_DEPLOY_TARGET` and `SAPPHIRE_DEPLOY_KNOWN_HOST` variables. On the VPS the key is restricted to running `/usr/local/sbin/install-sapphire-api`, installed root-owned from `server/install-api.sh`. The installer skips an identical binary and restores the previous one if the new service fails its readiness check. Install changes to the VPS units, installer, tunnel, or Worker separately.
- For a manual binary deploy, `server/deploy.sh "$VPS"` builds with `cargo zigbuild`. Pass an existing x86-64 Linux binary as the second argument to skip the build. Restart staging separately when ready to pick up the new binary.
- Build a staging site with `python3 server/package_site.py /path/to/new-release --publishable-key "$CLERK_PUBLISHABLE_KEY" --api-base /api`. Put it in `releases/` under the staging site directory with readable files (`0644`) and traversable directories (`0755`), then atomically replace `current` using a temporary symlink and `mv -T`.
- The Worker is deployed with `npx wrangler deploy --config server/wrangler.toml`. `server/Caddyfile` is installed at `/etc/caddy/Caddyfile`. Validate changes with `caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile` before reloading Caddy. `server/cloudflared.yml` and `server/sapphire-tunnel.service` describe `sapphire-aurora`; the tunnel credential stays in `/etc/sapphire-tunnel/credentials.json`. `curl http://127.0.0.1:20241/ready` on the VPS checks the connector.
- The production website should load Clerk. An unauthenticated `https://api.sapphire.neonxsl.dev/me` should return `401` with `Cache-Control: private, no-store`. Beyond that, requests are counted in process: 60 per minute (burst 30) per address without a bearer token, 600 per minute (burst 300) per address for a token that fails verification, 600 per minute (burst 300) per verified account, and a 12000 per minute (burst 6000) ceiling per address for anything carrying a token. The ceiling is that high because presence fans out — every client refetches the whole presence list after each heartbeat broadcast, paging at 100, so one address carries `devices x rows x pages / 25` requests a second; a measured 30-client room is ~37/s and the ceiling binds at 100 heartbeating users — and the per-account bucket is what keeps a single client from spending it. A limited request returns `429` with `Retry-After`. Raise the tiers at runtime with `SAPPHIRE_UNAUTHENTICATED_PER_MINUTE`, `SAPPHIRE_AUTHENTICATED_PER_MINUTE` and `SAPPHIRE_USER_PER_MINUTE` (at least 2, or startup fails); the benchmark raises them because it measures the API, not the limiter. The address comes from `CF-Connecting-IP`, which only Cloudflare can set; do not expose the API port without it. Sign in at `app.sapphire.neonxsl.dev` with the same Google account to verify the restored gradebook and friends access.

## Publish the school schedule

Use `.local/schedule-extract/publish.sh` with its existing arguments, or run the tracked command directly:

```sh
python3 server/manage.py push-schedule --identity-file ~/.ssh/id_ed25519 \
  "$VPS" schedule.json term4-2026 'Term 4, 2026' 'Year 9 assessments'
```

Use the same schedule ID to update an existing release. The command runs the manager at `/usr/local/lib/sapphire/manage.py` on the VPS as the `sapphire` service user. The client can only read the published schedules.

## Backups and restore

The final export, Appwrite settings, and verified SQLite copy are in `~/Library/Application Support/Sapphire/migration/20261201T073538Z-cutover/` on the Mac. The `dev.neonxsl.sapphire-backup` LaunchAgent pulls a checked copy from the VPS to `~/Library/Application Support/Sapphire/vps-backups/` at 03:30 local time and at login. It uses the Mac's SSH key from Keychain, so it depends on the Mac's user session. Check `backup.stderr.log` and the latest dated file in that directory. This LaunchAgent is now a third, manual copy: the VPS takes its own nightly verified backup and an encrypted off-site copy into GitHub artifacts, documented in `server/BACKUPS.md`.

```sh
python3 server/manage.py pull-backup "$VPS" \
  "$HOME/Library/Application Support/Sapphire/vps-backups" --identity-file ~/.ssh/id_ed25519
python3 server/manage.py backup /path/to/backup.sqlite3 /path/to/rehearsal.sqlite3
```

`backup` creates a new standalone SQLite copy and checks its schema, integrity, and foreign keys. To compare a migration copy with the export, use `python3 server/manage.py verify final.json rehearsal.sqlite3`. A live backup after cutover can legitimately differ as users write new data. Rehearse restores against an unused copy. For a production restore, pause traffic, take a fresh backup of the current database, stop `sapphire-api`, move the old database and its WAL/SHM files out of the active path, and install the verified copy as `sapphire:sapphire` with mode `0600`. Restart and verify `/api/me` and a known account before resuming traffic.

## Appwrite rollback window

Keep Appwrite through roughly 15 December 2026. The old deployments, auth domain, and tables are retained; the four tables are disabled for clients and the old signup limit is set to the frozen count. Server-side exports still work. The snapshot's `appwrite-settings.json` records the previous signup limit, per-table row security and permissions, and the old DNS record.

For a full rollback, restore the DNS-only `app.sapphire.neonxsl.dev` CNAME to `appwrite.network`, re-enable the four tables with their original `--row-security` values explicitly set, and restore the signup limit and schedule publishing workflow. Preserve and reconcile any grades, sharing settings, accounts, and schedules written to SQLite since cutover before switching traffic back. After the rollback window, remove retired endpoints and Appwrite resources only after confirming there is no remaining traffic or data to retain.

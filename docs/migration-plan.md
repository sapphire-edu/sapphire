# Leaving Appwrite: migration plan

## Why

Appwrite's free plan pauses the project unless someone logs into the console every 7 days.
The per-user sync document also hits Appwrite's `payload` size cap.

## Decisions

| Area | Choice |
|---|---|
| Auth | Clerk (Google only). ClerkJS from CDN, no build step |
| Friends gate | Clerk `publicMetadata.friend = true`, exposed as a `friend` claim in the session token |
| API | Rust: `axum` + `tokio`, one static binary (`x86_64-unknown-linux-musl`), cross-compiled on the Mac with `cargo zigbuild` |
| Database | SQLite compiled into the binary (`rusqlite` with `bundled`), WAL mode. Chosen over `redb` for maturity at equal speed |
| Host | Oracle Always Free AMD E2.1.Micro (1 GB), Ubuntu Minimal, systemd, Caddy for TLS, 1-2 GB swapfile, no Docker |
| Domain | `api.sapphire.neonxsl.dev` (API), `clerk.sapphire.neonxsl.dev` (Clerk production) |

Oracle can reclaim idle Always Free instances after 7 days of low use. Upgrade the account to
Pay-As-You-Go (still $0 on Always Free shapes) and set a $1 budget alert before going live.

## What Appwrite does today

| Feature | Appwrite piece | Code |
|---|---|---|
| Sign-in | Google OAuth via `account` | `js/sync.js` (`createOAuth2Session`, `account.get`, `deleteSession`) |
| Friends gate | user label `friends` | `js/leaderboard.js`, `js/presence.js`, `js/schedule-import.js` |
| Cloud sync | one doc per user in `sapphire-storage` (`userName`, `payload` JSON string) | `js/sync.js` |
| Leaderboard | `leaderboard` collection, create/update/get/delete/list with cursor paging, Realtime refresh | `js/leaderboard.js`, `js/subjects.js` |
| Presence | `presence` collection, 60 s heartbeat + Realtime updates | `js/presence.js` |
| Schedules | `schedules` collection, read-only, newest first | `js/schedule-import.js` |

Realtime is used for leaderboard and presence refreshes; the new API covers it with one
Server-Sent Events stream (`GET /events`), falling back to polling. No Storage or Functions.

All of this now goes through `js/backend.js` (step 1, done).

## Schema (SQLite)

```sql
CREATE TABLE users       (id TEXT PRIMARY KEY, email TEXT, name TEXT, created_at INTEGER);
CREATE TABLE user_data   (user_id TEXT PRIMARY KEY, user_name TEXT, payload TEXT NOT NULL, updated_at INTEGER);
CREATE TABLE leaderboard (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, user_name TEXT, subject_name TEXT,
                          assessment_name TEXT, score REAL, total REAL, percent REAL, weight REAL,
                          kind TEXT, updated_at INTEGER);
CREATE INDEX leaderboard_user ON leaderboard(user_id);
CREATE TABLE presence    (user_id TEXT PRIMARY KEY, user_name TEXT, last_seen INTEGER);
CREATE TABLE schedules   (id TEXT PRIMARY KEY, title TEXT, description TEXT, data TEXT NOT NULL, created_at INTEGER);
```

Leaderboard ids are kept from Appwrite: assessments in localStorage store `leaderboardDocId`.

## Endpoints

All need a valid Clerk session token. Leaderboard, presence and schedules also need `friend`.

| Method | Path | Replaces |
|---|---|---|
| GET / PUT / DELETE | `/me/data` | `sapphire-storage` get / upsert / delete |
| GET | `/leaderboard?cursor=&limit=` | `listDocuments('leaderboard')` |
| GET / PUT / DELETE | `/leaderboard/:id` | get / create+update / delete (owner only on writes) |
| PUT | `/presence` | presence heartbeat upsert |
| GET | `/presence` | presence list |
| GET | `/schedules?limit=` | schedules list |
| GET | `/events` | Realtime (SSE: leaderboard changed, presence beat/removed) |

## Steps

1. **Adapter, still on Appwrite.** Add `js/backend.js` with `backend.auth.*`, `backend.data.*`,
   `backend.leaderboard.*`, `backend.presence.*`, `backend.schedules.*`. Route every Appwrite
   call site through it. Ship on its own; behaviour unchanged.
2. **Clerk app.** Google only, `friend` session claim, production domain DNS.
3. **Rust API** (`server/` in this repo) with tests, plus `deploy.sh` (cross-compile, scp,
   `systemctl restart`).
4. **VPS.** PAYG upgrade, Ubuntu Minimal, key-only SSH, ports 22/80/443 open in both the VCN
   security list and iptables, unattended upgrades, swapfile, trim Oracle Cloud Agent, Caddy.
5. **Import.** Export Appwrite users + 4 collections, map Appwrite user to Clerk user by email,
   load into SQLite keeping leaderboard ids.
6. **Backups.** Nightly `sqlite3 .backup` to Oracle Object Storage and an off-provider bucket
   (R2/B2). Do one test restore.
7. **Cutover.** Adapter switches to Clerk + API. Everyone signs in once; localStorage data
   re-syncs if anything was missed.
8. **Run both ~2 weeks**, publish the privacy policy rewrite, delete the Appwrite project.

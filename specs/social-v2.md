# Social v2: usernames, friendships, and a friends-only leaderboard

The leaderboard used to be a private feature: only accounts neonxsl had hand-flagged with a Clerk
public-metadata claim could read it. This release makes it usable by any student while keeping
marks between friends only. Three things replace the claim:

1. **A profile.** Every account has a chosen username and a real name. Friends read the name with
   the username under it; staff can read it too.
2. **A friend graph.** Students add each other by exact username; one acceptance makes the
   friendship mutual, and a removal ends it in both directions.
3. **A scoped leaderboard.** A read returns the caller and their accepted friends, nothing else.

The Clerk `friend` claim is retired in the last step, after the graph and the seed that carries
today's friends over. Nothing here makes a mark public, and there is no directory to browse.

## Decisions

- **The username is collected after sign-in, not inside Clerk's flow.** Sapphire is a static app
  and Clerk's hosted sign-in cannot collect custom fields, so the app asks once, the first time it
  sees an account without a profile. New and existing accounts share the same screen; a new
  account also confirms the full name Google gave Clerk.
- **A username can be changed later.** The graph keys on the stable Sapphire user id
  (`users.id`), so a rename keeps every friendship and simply changes what friends see the next
  time a read runs. Changes are limited to three in a rolling day.
- **Identity is earned by acceptance.** `profiles.real_name` is written at sign-up, but who may read
  it is a property of the edge between two students, not of the account: a pending request in either
  direction carries the username alone — the asker sees the handle they typed, the asked student
  sees who is asking, and neither learns a name; acceptance makes the name readable in both
  directions on the board, beside presence, and in the friends list; removing the friendship or
  blocking puts it back out of reach on the very next read; a decline tells the asker nothing new.
  A non-friend's response holds neither a mark nor a name, a signed-out request gets `401`, and no
  endpoint returns another student's email or account id. Staff read the same column through
  `profile_identities`.
- **The transition seed is a deploy step.** Which accounts carry the Clerk claim is known only to
  Clerk, so the seed reads a list of emails from the environment and materialises the clique once.

## Data model

Additive migrations only. Each raises `PRAGMA user_version`; nothing existing is rewritten, so a
restored database keeps every row readable.

### Version 2 (`server/migrations/002-profiles.sql`, shipped in PR 1)

| Table | Columns | Notes |
|---|---|---|
| `profiles` | `user_id` PK → `users(id)`, `username`, `username_key` UNIQUE, `real_name`, `created_at`, `updated_at` | `username_key` is the lowercased username and is what uniqueness, lookups and the rate limit use. |
| `username_changes` | `user_id`, `changed_at` | One row per accepted change; the limit is a count over a rolling day. |
| `profile_identities` (view) | `user_id`, `username`, `real_name`, `email`, `created_at` | The staff mapping. Read by the dashboard directly; no endpoint selects from it. |

A case-only rewrite (`panda` → `Panda`) is not a change: it keeps `username_key` and spends no
part of the day's allowance.

### Version 3 (`server/migrations/003-friendships.sql`, shipped in PR 2)

| Table | Columns | Notes |
|---|---|---|
| `friendships` | `id` PK, `requester`, `addressee`, `state` in (`pending`, `accepted`, `blocked`), `created_at`, `updated_at` | One row per unordered pair, enforced by a unique index on `(min(requester, addressee), max(...))`, so a friendship can never exist twice in opposite directions. |
| `friendship_seed` | `run`, `requester`, `addressee`, `created_at` | Written only by the transition seed (version 4), so the pairs it created can be listed afterwards. |

States:

- `pending` — `requester` asked, `addressee` has not answered. Visible to both.
- `accepted` — mutual. Both see each other's marks and presence.
- `blocked` — `requester` is the blocker. The row is invisible to the blocked student, who cannot
  request, be requested, or look the blocker up. Blocking removes any friendship and pending
  request first.

### Version 4 (`server/migrations/004-legacy-friends.sql`, shipped in PR 3)

The seed journal plus the one-off data step that creates the clique described under
[Rollout](#rollout).

## Privacy rules

1. Another student, through any endpoint, sees: a username, marks, and last-seen. Never a real
   name, an email, a Clerk id or a Sapphire user id.
2. Marks are readable by the caller and their accepted friends. There is no public scope, no
   cross-cohort browse, and no "everyone on Sapphire".
3. Presence is friends-only for the same reason: who is online is a social surface.
4. An account appears on the leaderboard only once it has a username. Rows written before then are
   kept and appear as soon as the username is chosen.
5. Exact-username lookup is the only way to find anyone, and it is rate-limited per account (see
   below), so the username space cannot be walked.

## Endpoints

All routes use the existing bearer-token extractors and return `401` without a valid token. JSON
is `camelCase`.

### PR 1 — profiles

| Route | Body | Response |
|---|---|---|
| `GET /me/profile` | — | `{ username: string \| null, realName: string \| null, changesRemaining: number, canChangeAt: string \| null }` |
| `PUT /me/profile` | `{ username, realName? }` | same shape, after the write |

Errors: `400` username or name fails a rule (including a missing real name on the first write),
`409` username taken (case-insensitively), `429` with `Retry-After` when the day's changes are
spent. `realName` is required on the first write and optional afterwards.

Rules: 3–20 characters, ASCII letters/digits/underscore, must start with a letter. Reserved words
(`admin`, `staff`, `teacher`, `principal`, `sapphire`, …) are refused whole or as an underscore
part, so `staff_sarah` cannot read as staff.

Changed in the same step: `GET /leaderboard`, `GET /leaderboard/{id}` and `GET /presence` now
return `username` instead of `userId`/`userName`, alongside the display `name` (see *Names on the
board*). Rows owned by an account without a username are not returned. Sharing still requires the Clerk claim in this step, so nothing opens up yet.

### PR 2 — friendships

| Route | Body | Response |
|---|---|---|
| `POST /friends` | `{ username }` | `201 { state: "pending" \| "accepted" }` — `accepted` when the other student had already asked |
| `GET /friends` | — | `{ friends: [{ username, name, at }], incoming: [{ username, at }], outgoing: [{ username, at }], blocked: [{ username }] }` — `name` is present on accepted friends only |
| `POST /friends/{username}/accept` | — | `204` |
| `POST /friends/{username}/decline` | — | `204` (the request is deleted; the other student is not told) |
| `DELETE /friends/{username}` | — | `204` (removes a friendship, or withdraws either side's pending request) |
| `PUT /friends/{username}/block` | — | `204` |
| `DELETE /friends/{username}/block` | — | `204` |

Errors: `404` no such username (also returned when the caller is blocked, so a block leaks
nothing), `400` own username, `409` already friends or already requested. `POST /friends` and
`GET /friends` are counted against the lookup bucket.

Changes in this step: `/leaderboard`, `/leaderboard/{id}` and `/presence` are scoped to the caller
plus accepted friends. They are still gated by the Clerk claim.

### PR 3 — the claim retires

- `Friend` is removed. `/leaderboard` reads and writes, `/presence` and `/events` take `User`;
  `/schedules` takes `User` (the published school schedule is read-only and not personal).
- Writes to `/leaderboard/{id}` require a profile, so an account without a username cannot publish
  rows nobody could attribute (`403`).
- `Claims.friend` and `User::is_friend` are deleted, and `GET /me` no longer reports `isFriend`.
- The client's gates follow: the Leaderboard tab is shown to every signed-in student, presence and
  schedule import no longer look for a claim, and a student without a username gets a prompt
  rather than a hidden tab.

### Names on the board

The board leads with the real name a student confirmed at sign-up, and the username moves into the
meta line as `@username` — "Online · @quiet_panda · 8 subjects · 5 assessments". The username is
still what you type to add a friend and still what a friendship is keyed on, so a rename changes
the handle and leaves every friend in place. Avatars take their initials from the name, the popup
header repeats it, and the "Top average" summary cell names the leader by it.

| Route | Item shape |
|---|---|
| `GET /leaderboard`, `GET /leaderboard/{id}` | `{ id, name, username, subjectName, assessmentName, score, total, percent, weight }` |
| `GET /presence` | `{ name, username, lastSeen }` |

`name` is `COALESCE(NULLIF(trim(real_name), ''), username)`, so a profile with no name on it shows
its username rather than a blank row. Scoping is unchanged from the friendship step: a read selects
the caller and their accepted friends, nothing else, so the name follows the mark — identity is
earned by acceptance. A non-friend receives neither the mark nor the name,
`GET /leaderboard/shared` answers `404` to them, and a signed-out request is `401`. `GET /friends`
carries `name` on accepted friends only and omits the key on requests, sent requests and blocks, so
a pending request never hands out a name.
`leaderboard.user_name`, the name the gradebook wrote from Clerk, is still never selected. The name
is user-controlled input and is escaped at each sink in the client.

**One name, one record.** `profiles.real_name` is the record; the gradebook's `userName` follows
it in both directions. The profile editor shows the name every time, not only at sign-up, so a
student renames themselves there; a profile read writes the stored name into the local gradebook,
and a name typed anywhere else in the app is written through to the profile. A rename therefore
reaches the student's own board, their friends' boards, presence and the friends list on the next
read, with no re-accept and no second field to drift.

### The board as a surface

Friendship decides what the API returns, never whether the surface exists. The Leaderboard tab is
always present: signed out it shows a sign-in state with the one button that unlocks it, signed in
with nobody added it shows the board with the student's own row (if they have shared anything) and
an outset explanation with an "Add a friend" action, so an empty room reads as empty rather than
locked. Nothing about this widens what a read returns.

**One decision, one holding state.** The surface waits on two facts — is there a session, and does
that session have a profile — and decides once. Until both are in, it paints a holding skeleton with
the board's own geometry (the column head plus three 61px rows), so a signed-in, named student
enters exactly two states on a cold load: holding, then the board. Nobody sees a sign-in card or a
username prompt on the way to their own rows. `cloudState.decided` marks the point where the
sign-in library has answered at all, because "not enabled yet" must never be read as "signed out".

**The last board is kept for offline.** Each successful read is stored locally as
`{ owner, fetchedAt, docs }` under one key, capped at the most recent 400 rows, owned by the account
id that read it. A failed read renders that copy with a label naming when it was fetched — "Showing
your last update, 12:40 pm · not live" — and the movement column and rank baseline are left alone.
A successful read replaces the whole entry, so nothing merges and a cached name cannot outlive a
friendship; a cached board is never used to satisfy a write or a friend action; signing out, or a
full data reset, deletes it. Offline there is no `/me` to verify the session with, so the device's
own Clerk session stands in for the owner check — and the entry is dropped the moment that session
ends.

## Rate limits

| Bucket | Default | Env |
|---|---|---|
| Username lookups and friend requests, per account | 20/min | `SAPPHIRE_LOOKUP_PER_MINUTE` |
| Username changes, per account | 3/day | `SAPPHIRE_USERNAME_CHANGES_PER_DAY` (1–50) |

Both reuse the token buckets and eviction in `server/src/limit.rs`; the lookup bucket sits beside
the existing per-account one, and no other rate or ceiling changes.

## Migration and rollback

Startup applies each pending migration inside its own `IMMEDIATE` transaction and raises
`user_version`. A database at a version above the binary's is refused rather than touched, and an
empty file is refused rather than migrated.

Rollback, newest step first:

```sql
-- version 4 → 3
DROP TABLE friendship_seed; DROP TABLE data_migrations;
PRAGMA user_version = 3;
-- version 3 → 2
DROP TABLE friendships; DROP TABLE friendship_seed;
PRAGMA user_version = 2;
-- version 2 → 1
DROP VIEW profile_identities; DROP TABLE username_changes; DROP TABLE profiles;
PRAGMA user_version = 1;
```

A rollback restores the previous binary's expectations but loses the data the new tables hold; for
a real incident, restore the pre-deploy SQLite backup (`server/BACKUPS.md`) instead.

## Rollout

1. **Deploy PR 1.** The schema goes to version 2 and every account is prompted for a username on
   its next visit. The leaderboard keeps its Clerk gate.
2. **Deploy PR 2.** Students can add friends. Set `SAPPHIRE_LEGACY_FRIENDS` to the emails of the
   accounts Clerk flags as friends (below) and restart; the leaderboard is now graph-scoped.
3. **Deploy PR 3.** The claim stops being read. Remove `friend` from the Clerk JWT template:

   ```
   "friend": "{{user.public_metadata.friend || false}}",
   ```

   That is the only line to delete; the session claims are then `aud`, `sapphire_id`, `name`,
   `email`, `email_verified` and Clerk's own standard claims. Nothing else in the template changes.
   The `friend` public-metadata key can stay on the user records unused, or be removed later.

### Seeding today's friends

The seed runs once, at the migration step of the deploy that sets `SAPPHIRE_LEGACY_FRIENDS`:

```
SAPPHIRE_LEGACY_FRIENDS="a@school.nsw.edu.au,b@school.nsw.edu.au,…"
```

Every listed account that resolves to a `users` row becomes an accepted friendship with every other
listed account. The step is idempotent: a `friendship_seed` row marks the run, so a restart never
repeats it, and pairs that already exist are skipped. Unknown emails are reported in the service log
and left alone.

To confirm the transition before the flag dies:

```sql
SELECT p1.username, p2.username, s.created_at
FROM friendship_seed s
JOIN profiles p1 ON p1.user_id = s.requester
JOIN profiles p2 ON p2.user_id = s.addressee
ORDER BY p1.username, p2.username;
```

That lists exactly whose friendships were created, by username.

## Client

- `js/social.js` — the profile: the one-time prompt, the settings row, the preview, and the
  validation that mirrors the server's rules.
- `js/friends.js` (PR 2) — the Friends panel: add by username, incoming, outgoing, remove, block.
- `js/leaderboard.js` (PR 3) — the board, by subject and assessment, with ties shown explicitly and
  the caller's own row kept visible when they are far down the list.

Every user-controlled string goes through `escapeHtml`/`escapeAttr` in `js/utils.js`. The look
comes from the existing `css/v2/` tokens, so light and dark both follow the chosen theme.

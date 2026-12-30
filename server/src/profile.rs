// Chosen usernames and the real name that goes with them: the profile every signed-in student has.
//
// A username is the whole of what a stranger sees, so the rules here are the privacy boundary for
// the social layer: ASCII only, case-insensitive, reserved words refused. The name is never
// public: accepted friends read it with the username under it (see `friends` and `api`), and the
// admin view maps a username back to it.

use std::time::Duration;

use axum::{Json, extract::State, http::StatusCode};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};

use crate::{App, Error, Result, auth::User};

pub(crate) const MIN_USERNAME: usize = 3;
pub(crate) const MAX_USERNAME: usize = 20;
pub(crate) const MAX_REAL_NAME: usize = 80;

/// Ten changes, then a day's wait: a rename is a social event, not a setting to fiddle with.
pub(crate) const DEFAULT_CHANGES_PER_DAY: u32 = 3;

/// Whole words that would read as staff, support or the product itself. A username may not equal
/// one of these, and may not use one as a `_`-separated part, so `staff_sarah` is refused too.
const RESERVED: &[&str] = &[
    "admin",
    "administrator",
    "counsellor",
    "counselor",
    "deputy",
    "developer",
    "help",
    "helpdesk",
    "moderator",
    "neonxsl",
    "official",
    "owner",
    "principal",
    "root",
    "sapphire",
    "security",
    "staff",
    "support",
    "system",
    "teacher",
];

/// Refused anywhere inside a username.
const BLOCKED: &[&str] = &[
    "bitch", "cunt", "faggot", "fuck", "nazi", "nigga", "nigger", "porn", "rape", "shit", "slut",
    "whore",
];

/// The stored form of a username, or `None` when it breaks a rule. The case is kept as typed.
pub(crate) fn normalize(raw: &str) -> Option<String> {
    let name = raw.trim();
    if !(MIN_USERNAME..=MAX_USERNAME).contains(&name.chars().count()) {
        return None;
    }
    let mut characters = name.chars();
    if !characters.next()?.is_ascii_alphabetic() {
        return None;
    }
    if !name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return None;
    }
    let key = name.to_ascii_lowercase();
    if !is_allowed(&key) {
        return None;
    }
    Some(name.to_owned())
}

/// The lookup form: what uniqueness, friend requests and the rate limit all key on.
pub(crate) fn key(name: &str) -> String {
    name.trim().to_ascii_lowercase()
}

fn is_allowed(key: &str) -> bool {
    let underscore_before = |at: usize| key.as_bytes().get(at.wrapping_sub(1)) == Some(&b'_');
    for reserved in RESERVED {
        if key == *reserved {
            return false;
        }
        if key.starts_with(reserved) && key.as_bytes().get(reserved.len()) == Some(&b'_') {
            return false;
        }
        if key.ends_with(reserved) && underscore_before(key.len() - reserved.len()) {
            return false;
        }
    }
    if key.contains("sapphire") || key.contains("neonxsl") {
        return false;
    }
    !BLOCKED.iter().any(|blocked| key.contains(blocked))
}

/// Collapses whitespace and drops control characters. Empty after that is a bad request.
pub(crate) fn clean_real_name(raw: &str) -> Option<String> {
    let name = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() || name.chars().count() > MAX_REAL_NAME {
        return None;
    }
    if name.chars().any(char::is_control) {
        return None;
    }
    Some(name)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Profile {
    /// `None` until the student has chosen one; the app then shows the one-time prompt.
    username: Option<String>,
    /// The caller's own real name, never another student's.
    real_name: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    badges: Vec<String>,
    changes_remaining: u32,
    /// Set only when no change is left, so the app can say when the next one is allowed.
    can_change_at: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileInput {
    username: String,
    #[serde(default)]
    real_name: Option<String>,
}

const SELECT_PROFILE: &str = "SELECT username,real_name,badges FROM profiles WHERE user_id=?1";
const WINDOW: &str = "SELECT count(*),
        COALESCE(CAST(MAX(1,(julianday(MIN(changed_at))+1-julianday('now'))*86400) AS INTEGER),0)
    FROM username_changes WHERE user_id=?1 AND changed_at>strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')";
const CAN_CHANGE_AT: &str = "SELECT strftime('%Y-%m-%dT%H:%M:%fZ',MIN(changed_at),'+1 day')
    FROM username_changes WHERE user_id=?1 AND changed_at>strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')";
const TAKEN: &str = "SELECT 1 FROM profiles WHERE username_key=?1 AND user_id<>?2";

/// How many changes this account has made in the last day, and how long until the oldest one
/// expires. `retry` is only meaningful once `count` has reached the limit.
fn window(conn: &Connection, user_id: &str) -> Result<(u32, u64)> {
    let (count, retry): (u32, i64) =
        conn.prepare_cached(WINDOW)?.query_row([user_id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?;
    Ok((count, retry.max(1) as u64))
}

fn read(conn: &Connection, user_id: &str, limit: u32) -> Result<Profile> {
    let stored: Option<(String, String, String)> = conn
        .prepare_cached(SELECT_PROFILE)?
        .query_row([user_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?;
    let (count, _) = window(conn, user_id)?;
    let remaining = limit.saturating_sub(count);
    let can_change_at = match remaining == 0 {
        true => conn
            .prepare_cached(CAN_CHANGE_AT)?
            .query_row([user_id], |r| r.get::<_, Option<String>>(0))?,
        false => None,
    };
    Ok(Profile {
        username: stored.as_ref().map(|profile| profile.0.clone()),
        badges: stored.as_ref().map(|p| badge_ids(&p.2)).unwrap_or_default(),
        real_name: stored.map(|profile| profile.1),
        changes_remaining: remaining,
        can_change_at,
    })
}

// Like shared marks these are self-reported. Never accept free text as a badge.
const BADGES: &[&str] = &[
    "first",
    "ten",
    "fifty",
    "centurion",
    "veteran",
    "rounded",
    "growth",
    "bullseye",
    "flawless",
    "roll",
    "comeback",
    "locked-in",
    "straight-as",
    "scholar",
    "untouchable",
    "deja-vu",
    "answer",
    "thread",
    "armour",
    "ending",
    "study-first",
    "study-hour",
    "study-ten",
    "study-fifty",
    "study-hundred",
    "study-streak-three",
    "study-streak-week",
    "study-streak-month",
    "study-circle",
    "study-subjects-three",
    "study-subjects-five",
    "study-assessments",
    "study-assessments-deep",
];

pub(crate) fn badge_ids(value: &str) -> Vec<String> {
    value.split_terminator(',').map(str::to_owned).collect()
}

pub(crate) async fn save_badges(
    State(app): State<App>,
    user: User,
    Json(ids): Json<Vec<String>>,
) -> Result<StatusCode> {
    if ids.len() > 3
        || ids
            .iter()
            .enumerate()
            .any(|(i, id)| !BADGES.contains(&id.as_str()) || ids[..i].contains(id))
    {
        return Err(Error::new(StatusCode::BAD_REQUEST));
    }
    app.db
        .run_write(move |db| {
            if db.execute(
                "UPDATE profiles SET badges=?1 WHERE user_id=?2",
                params![ids.join(","), user.id],
            )? == 0
            {
                return Err(Error::new(StatusCode::NOT_FOUND));
            }
            Ok(())
        })
        .await?;
    let _ = app.changes.send("refresh");
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn get_profile(State(app): State<App>, user: User) -> Result<Json<Profile>> {
    let limit = app.flags.username_changes_per_day;
    app.db
        .run(move |db| read(db, &user.id, limit).map(Json))
        .await
}

pub(crate) async fn save_profile(
    State(app): State<App>,
    user: User,
    Json(input): Json<ProfileInput>,
) -> Result<Json<Profile>> {
    let username = normalize(&input.username).ok_or(Error::new(StatusCode::BAD_REQUEST))?;
    let real_name = match input.real_name.as_deref() {
        Some(value) => Some(clean_real_name(value).ok_or(Error::new(StatusCode::BAD_REQUEST))?),
        None => None,
    };
    let limit = app.flags.username_changes_per_day;
    let wanted = key(&username);
    app.db
        .run_write(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let existing: Option<String> = tx
                .prepare_cached("SELECT username_key FROM profiles WHERE user_id=?1")?
                .query_row([&user.id], |r| r.get(0))
                .optional()?;
            let taken = || {
                Ok::<_, Error>(
                    tx.prepare_cached(TAKEN)?
                        .query_row(params![wanted, user.id], |_| Ok(()))
                        .optional()?
                        .is_some(),
                )
            };
            match existing {
                None => {
                    // Sign-up always asks for both, so a profile without a name is a bad request.
                    let real_name = real_name.ok_or(Error::new(StatusCode::BAD_REQUEST))?;
                    if taken()? {
                        return Err(Error::new(StatusCode::CONFLICT));
                    }
                    tx.prepare_cached(
                        "INSERT INTO profiles (user_id,username,username_key,real_name,created_at,updated_at)
                        VALUES (?1,?2,?3,?4,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
                    )?
                    .execute(params![user.id, username, wanted, real_name])?;
                }
                Some(current) => {
                    if current != wanted {
                        let (count, retry) = window(&tx, &user.id)?;
                        if count >= limit {
                            return Err(Error::limited(Duration::from_secs(retry)));
                        }
                        if taken()? {
                            return Err(Error::new(StatusCode::CONFLICT));
                        }
                        tx.prepare_cached(
                            "UPDATE profiles SET username=?2,username_key=?3,
                                real_name=COALESCE(?4,real_name),
                                updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE user_id=?1",
                        )?
                        .execute(params![user.id, username, wanted, real_name])?;
                        tx.prepare_cached(
                            "INSERT INTO username_changes (user_id,changed_at)
                            VALUES (?1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
                        )?
                        .execute([&user.id])?;
                    } else {
                        // A case-only rewrite is not a change, and correcting the name is free, so
                        // it takes nothing off the daily limit — but the spelling the student
                        // typed is the one stored, whether or not a name rides along with it.
                        tx.prepare_cached(
                            "UPDATE profiles SET username=?2,real_name=COALESCE(?3,real_name),
                                updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE user_id=?1",
                        )?
                        .execute(params![user.id, username, real_name])?;
                    }
                }
            }
            let profile = read(&tx, &user.id, limit)?;
            tx.commit()?;
            Ok(Json(profile))
        })
        .await
}

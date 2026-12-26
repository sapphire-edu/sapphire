// The friend graph. A student adds another by exact username; one acceptance makes the friendship
// mutual, and a removal ends what both of them can see. Nothing here lists people: every lookup
// names one username, is counted against the lookup bucket, and answers the same 404 whether the
// account does not exist or has blocked the caller.

use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};

use crate::{auth::User, profile, App, Error, Result};

#[derive(Deserialize)]
pub(crate) struct FriendInput {
    username: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Friend {
    username: String,
    /// When the friendship was accepted, or when the request was made. ISO-8601.
    at: String,
    /// The display name, once the friendship is accepted and only then: identity is earned by
    /// acceptance, so a pending request carries the username alone and omits this key entirely.
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    friendship: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    badges: Vec<String>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Friends {
    friends: Vec<Friend>,
    incoming: Vec<Friend>,
    outgoing: Vec<Friend>,
    blocked: Vec<Friend>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Requested {
    /// `accepted` when the other student had already asked, so both sides' consent is on record.
    state: &'static str,
}

const SELECT_ID: &str = "SELECT user_id FROM profiles WHERE username_key=?1";
const EDGE: &str = "SELECT state, requester FROM friendships
    WHERE min(requester, addressee)=min(?1, ?3) AND max(requester, addressee)=max(?1, ?3)";

/// Resolves one username and charges the lookup bucket. The 404 is the same for "no such student"
/// and "that student blocked you", so a block never confirms its own existence.
async fn resolve(app: &App, user: &User, username: &str) -> Result<(String, String)> {
    if let Some(retry) = app
        .limiter
        .check_lookup(&user.id, std::time::Instant::now())
    {
        return Err(Error::limited(retry));
    }
    let wanted = profile::key(username);
    if wanted.is_empty() {
        return Err(Error::new(StatusCode::NOT_FOUND));
    }
    app.db
        .run(move |db| {
            db.prepare_cached(SELECT_ID)?
                .query_row([&wanted], |r| r.get::<_, String>(0))
                .optional()?
                .map(|id| (id, wanted))
                .ok_or(Error::new(StatusCode::NOT_FOUND))
        })
        .await
}

pub(crate) async fn request(
    State(app): State<App>,
    user: User,
    Json(input): Json<FriendInput>,
) -> Result<(StatusCode, Json<Requested>)> {
    let (other, _) = resolve(&app, &user, &input.username).await?;
    if other == user.id {
        return Err(Error::new(StatusCode::BAD_REQUEST));
    }
    let state = app
        .db
        .run_write(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let edge: Option<(String, String)> = tx
                .prepare_cached(EDGE)?
                .query_row(params![user.id, "", other], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            match edge {
                // The other student blocked the caller: invisible, so it reads as no such student.
                Some((state, requester)) if state == "blocked" && requester != user.id => {
                    return Err(Error::new(StatusCode::NOT_FOUND));
                }
                Some((state, _)) if state == "blocked" => {
                    return Err(Error::new(StatusCode::CONFLICT));
                }
                Some((state, _)) if state == "accepted" => {
                    return Err(Error::new(StatusCode::CONFLICT));
                }
                // Both asked without seeing the other's request: that is mutual consent already.
                Some((_, requester)) if requester == other => {
                    tx.prepare_cached(
                        "UPDATE friendships SET state='accepted',
                            updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
                        WHERE min(requester, addressee)=min(?1, ?2)
                            AND max(requester, addressee)=max(?1, ?2)",
                    )?
                    .execute(params![user.id, other])?;
                    tx.commit()?;
                    Ok("accepted")
                }
                Some((_, _)) => Err(Error::new(StatusCode::CONFLICT)),
                None => {
                    tx.prepare_cached(
                        "INSERT INTO friendships (id,requester,addressee,state,created_at,updated_at)
                        VALUES (lower(hex(randomblob(12))),?1,?2,'pending',
                            strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                            strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
                    )?
                    .execute(params![user.id, other])?;
                    tx.commit()?;
                    Ok("pending")
                }
            }
        })
        .await?;
    let _ = app.changes.send("refresh");
    Ok((StatusCode::CREATED, Json(Requested { state })))
}

/// Writes the blocked row, creating it when the pair shares no edge yet. Blocking is the abuse
/// stop-gap, so it must land from nothing — the "remove, then block" a student reaches for has no
/// friendship left to act on by the time the block arrives.
fn block_row(tx: &Transaction<'_>, user: &str, other: &str) -> rusqlite::Result<usize> {
    tx.prepare_cached(
        "INSERT INTO friendships (id,requester,addressee,state,created_at,updated_at)
        VALUES (lower(hex(randomblob(12))),?1,?2,'blocked',
            strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        ON CONFLICT DO UPDATE SET state='blocked', requester=excluded.requester,
            addressee=excluded.addressee, updated_at=excluded.updated_at",
    )?
    .execute(params![user, other])
}

/// Accepts, declines, or unblocks are the same shape: act on the edge this pair already has.
pub(crate) async fn answer(
    State(app): State<App>,
    user: User,
    target: String,
    action: Answer,
) -> Result<StatusCode> {
    let (other, _) = resolve(&app, &user, &target).await?;
    if other == user.id {
        return Err(Error::new(StatusCode::BAD_REQUEST));
    }
    let outcome = app
        .db
        .run_write(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let edge: Option<(String, String)> = tx
                .prepare_cached(EDGE)?
                .query_row(params![user.id, "", other], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            let changed = match (action, edge) {
                // A block is the stop-gap against abuse rather than a friendship action, so it
                // works with nothing to act on: blocking a stranger, or someone just removed,
                // creates the blocked row instead of the 404 every other action needs.
                (Answer::Block, None) => block_row(&tx, &user.id, &other)?,
                (_, None) => return Err(Error::new(StatusCode::NOT_FOUND)),
                (action, Some((state, requester))) => {
                    // A block is invisible to the student it blocks: every action reads as "no
                    // such student", and the blocked account cannot overwrite the block from
                    // their side.
                    if state == "blocked" && requester != user.id {
                        return Err(Error::new(StatusCode::NOT_FOUND));
                    }
                    match (action, state.as_str()) {
                        // Only the student who was asked can accept, and only a pending request exists.
                        (Answer::Accept, "pending") if requester == other => tx
                            .prepare_cached(
                                "UPDATE friendships SET state='accepted',
                            updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
                        WHERE min(requester, addressee)=min(?1, ?2)
                            AND max(requester, addressee)=max(?1, ?2)",
                            )?
                            .execute(params![user.id, other])?,
                        (Answer::Accept, _) => return Err(Error::new(StatusCode::CONFLICT)),
                        // Declining deletes the row: the asker is not told, and nothing says why.
                        (Answer::Decline, "pending") if requester == other => tx
                            .prepare_cached(
                                "DELETE FROM friendships
                        WHERE min(requester, addressee)=min(?1, ?2)
                            AND max(requester, addressee)=max(?1, ?2)",
                            )?
                            .execute(params![user.id, other])?,
                        (Answer::Decline, "blocked") => {
                            return Err(Error::new(StatusCode::NOT_FOUND))
                        }
                        // Removing ends a friendship, and withdrawing cancels my own pending request.
                        (Answer::Remove, "accepted" | "pending") => tx
                            .prepare_cached(
                                "DELETE FROM friendships
                        WHERE min(requester, addressee)=min(?1, ?2)
                            AND max(requester, addressee)=max(?1, ?2)
                            AND (state='accepted' OR requester=?1)",
                            )?
                            .execute(params![user.id, other])?,
                        (Answer::Remove, "blocked") if requester == user.id => tx
                            .prepare_cached(
                                "DELETE FROM friendships
                        WHERE min(requester, addressee)=min(?1, ?2)
                            AND max(requester, addressee)=max(?1, ?2)",
                            )?
                            .execute(params![user.id, other])?,
                        (Answer::Remove, "blocked") => {
                            return Err(Error::new(StatusCode::NOT_FOUND))
                        }
                        (Answer::Block, _) => block_row(&tx, &user.id, &other)?,
                        _ => return Err(Error::new(StatusCode::CONFLICT)),
                    }
                }
            };
            if changed == 0 {
                return Err(Error::new(StatusCode::NOT_FOUND));
            }
            tx.commit()?;
            Ok(StatusCode::NO_CONTENT)
        })
        .await?;
    let _ = app.changes.send("refresh");
    Ok(outcome)
}

#[derive(Clone, Copy)]
pub(crate) enum Answer {
    Accept,
    Decline,
    Remove,
    Block,
}

pub(crate) async fn list(State(app): State<App>, user: User) -> Result<Json<Friends>> {
    app.db
        .run(move |db| {
            let mut query = db.prepare_cached(
                "SELECT f.state, f.requester, p.username,
                    CASE WHEN f.state='accepted' THEN f.updated_at ELSE f.created_at END,
                    CASE WHEN f.state='accepted'
                        THEN COALESCE(NULLIF(trim(p.real_name), ''), p.username) END,
                    CASE WHEN f.state='accepted' THEN f.id END,
                    CASE WHEN f.state='accepted' THEN p.badges ELSE '' END
                FROM friendships f
                JOIN profiles p ON p.user_id =
                    CASE WHEN f.requester=?1 THEN f.addressee ELSE f.requester END
                WHERE f.requester=?1 OR f.addressee=?1
                ORDER BY p.username_key",
            )?;
            let mut friends = Friends::default();
            let rows = query.query_map([&user.id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    Friend {
                        username: r.get(2)?,
                        at: r.get(3)?,
                        name: r.get(4)?,
                        friendship: r.get(5)?,
                        badges: profile::badge_ids(&r.get::<_, String>(6)?),
                    },
                ))
            })?;
            for row in rows {
                let (state, requester, friend) = row?;
                let mine = requester == user.id;
                match (state.as_str(), mine) {
                    ("accepted", _) => friends.friends.push(friend),
                    ("blocked", true) => friends.blocked.push(friend),
                    // A block is invisible to the blocked student.
                    ("blocked", false) => {}
                    (_, true) => friends.outgoing.push(friend),
                    (_, false) => friends.incoming.push(friend),
                }
            }
            Ok(Json(friends))
        })
        .await
}

pub(crate) async fn accept(
    State(app): State<App>,
    user: User,
    Path(target): Path<String>,
) -> Result<StatusCode> {
    answer(State(app), user, target, Answer::Accept).await
}

pub(crate) async fn decline(
    State(app): State<App>,
    user: User,
    Path(target): Path<String>,
) -> Result<StatusCode> {
    answer(State(app), user, target, Answer::Decline).await
}

pub(crate) async fn remove(
    State(app): State<App>,
    user: User,
    Path(target): Path<String>,
) -> Result<StatusCode> {
    answer(State(app), user, target, Answer::Remove).await
}

pub(crate) async fn block(
    State(app): State<App>,
    user: User,
    Path(target): Path<String>,
) -> Result<StatusCode> {
    answer(State(app), user, target, Answer::Block).await
}

/// Unblocking is a removal of the blocked row; a later request can then be made again.
pub(crate) async fn unblock(
    State(app): State<App>,
    user: User,
    Path(target): Path<String>,
) -> Result<StatusCode> {
    answer(State(app), user, target, Answer::Remove).await
}

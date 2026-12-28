use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
};
use rusqlite::{OptionalExtension, Row, params};
use serde::{
    Deserialize, Serialize,
    de::{Deserializer, IgnoredAny, MapAccess, Visitor},
};

use crate::{
    App, Error, Result,
    auth::User,
    db::Database,
};

pub(crate) async fn me(user: User) -> Json<User> {
    Json(user)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GradebookRow {
    id: String,
    user_name: String,
    payload: String,
}

pub(crate) async fn get_data(State(app): State<App>, user: User) -> Result<Json<GradebookRow>> {
    app.db
        .run(move |db| {
            db.prepare_cached("SELECT user_id,user_name,payload FROM user_data WHERE user_id=?1")?
                .query_row([&user.id], |r| {
                    Ok(Json(GradebookRow {
                        id: r.get(0)?,
                        user_name: r.get(1)?,
                        payload: r.get(2)?,
                    }))
                })
                .optional()?
                .ok_or(Error::new(StatusCode::NOT_FOUND))
        })
        .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Gradebook {
    user_name: String,
    payload: String,
}

/// Validates that `payload` is a JSON object without building one: the gradebook is stored
/// as text, so only its syntax and top-level shape matter here.
struct JsonObject;

impl<'de> Deserialize<'de> for JsonObject {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        struct ObjectVisitor;

        impl<'de> Visitor<'de> for ObjectVisitor {
            type Value = JsonObject;

            fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
                formatter.write_str("a JSON object")
            }

            fn visit_map<A: MapAccess<'de>>(
                self,
                mut map: A,
            ) -> std::result::Result<JsonObject, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(JsonObject)
            }
        }

        deserializer.deserialize_map(ObjectVisitor)
    }
}

pub(crate) async fn save_data(
    State(app): State<App>,
    user: User,
    Json(data): Json<Gradebook>,
) -> Result<StatusCode> {
    if serde_json::from_str::<JsonObject>(&data.payload).is_err() {
        return Err(Error::new(StatusCode::BAD_REQUEST));
    }
    app.db.run_write(move |db| {
        db.prepare_cached("INSERT INTO user_data (user_id,user_name,payload,updated_at)
            VALUES (?1,?2,?3,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(user_id) DO UPDATE SET
            user_name=excluded.user_name, payload=excluded.payload, updated_at=excluded.updated_at")?
            .execute(params![user.id, data.user_name, data.payload])?;
        Ok(StatusCode::NO_CONTENT)
    }).await
}

pub(crate) async fn delete_data(State(app): State<App>, user: User) -> Result<StatusCode> {
    app.db
        .run_write(move |db| {
            let tx = db.transaction()?;
            tx.execute("DELETE FROM user_data WHERE user_id=?1", [&user.id])?;
            tx.execute("UPDATE profiles SET badges='' WHERE user_id=?1", [&user.id])?;
            crate::study::reset(&tx, &user.id)?;
            tx.commit()?;
            Ok(())
        })
        .await?;
    let _ = app.changes.send("study");
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub(crate) struct Page {
    cursor: Option<String>,
    limit: Option<u32>,
}

// A shared mark is read as its owner's display name — the real name they confirmed at sign-up —
// with their username beside it. Both travel only inside the friend graph below: the caller, plus
// the students they have an accepted friendship with. `leaderboard.user_name` (the name the
// gradebook wrote from Clerk) is still never selected. Rows are joined to `profiles`, so an
// account that has not chosen a username yet is not on the board at all, and an account whose
// name is somehow blank falls back to the username rather than to an empty row.
const LIST_MARKS: &str = "SELECT m.id,p.username,COALESCE(NULLIF(trim(p.real_name), ''), p.username),
        m.subject_name,m.assessment_name,m.score,m.total,m.percent,m.weight
    FROM leaderboard m JOIN profiles p ON p.user_id=m.user_id
    WHERE m.id>?1 AND m.user_id IN (SELECT ?3 UNION
        SELECT CASE WHEN f.requester=?3 THEN f.addressee ELSE f.requester END
        FROM friendships f WHERE f.state='accepted' AND (f.requester=?3 OR f.addressee=?3))
    ORDER BY m.id LIMIT ?2";
const GET_MARK: &str = "SELECT m.id,p.username,COALESCE(NULLIF(trim(p.real_name), ''), p.username),
        m.subject_name,m.assessment_name,m.score,m.total,m.percent,m.weight
    FROM leaderboard m JOIN profiles p ON p.user_id=m.user_id
    WHERE m.id=?1 AND m.user_id IN (SELECT ?2 UNION
        SELECT CASE WHEN f.requester=?2 THEN f.addressee ELSE f.requester END
        FROM friendships f WHERE f.state='accepted' AND (f.requester=?2 OR f.addressee=?2))";
const LIST_PRESENCE: &str = "SELECT p.username,COALESCE(NULLIF(trim(p.real_name), ''), p.username),s.last_seen
    FROM presence s
    JOIN profiles p ON p.user_id=s.user_id
    WHERE s.user_id IN (SELECT ?1 UNION
        SELECT CASE WHEN f.requester=?1 THEN f.addressee ELSE f.requester END
        FROM friendships f WHERE f.state='accepted' AND (f.requester=?1 OR f.addressee=?1))
    ORDER BY p.username_key";
const LIST_SCHEDULES: &str = "SELECT id,title,description,data FROM schedules ORDER BY julianday(created_at) DESC,id DESC LIMIT ?1";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Mark {
    id: String,
    /// What the board shows: the real name, or the username when there is no name.
    name: String,
    username: String,
    subject_name: String,
    assessment_name: String,
    score: f64,
    total: f64,
    percent: f64,
    weight: Option<f64>,
}

fn mark(row: &Row<'_>) -> rusqlite::Result<Mark> {
    Ok(Mark {
        id: row.get(0)?,
        username: row.get(1)?,
        name: row.get(2)?,
        subject_name: row.get(3)?,
        assessment_name: row.get(4)?,
        score: row.get(5)?,
        total: row.get(6)?,
        percent: row.get(7)?,
        weight: row.get(8)?,
    })
}

pub(crate) async fn list_marks(
    State(app): State<App>,
    user: User,
    Query(page): Query<Page>,
) -> Result<Json<Vec<Mark>>> {
    app.db
        .run(move |db| {
            let mut query = db.prepare_cached(LIST_MARKS)?;
            let rows = query.query_map(
                params![
                    page.cursor.unwrap_or_default(),
                    page.limit.unwrap_or(100).clamp(1, 100),
                    user.id
                ],
                mark,
            )?;
            Ok(Json(rows.collect::<rusqlite::Result<_>>()?))
        })
        .await
}

pub(crate) async fn get_mark(
    State(app): State<App>,
    user: User,
    Path(id): Path<String>,
) -> Result<Json<Mark>> {
    app.db
        .run(move |db| {
            db.prepare_cached(GET_MARK)?
                .query_row(params![id, user.id], mark)
                .optional()?
                .map(Json)
                .ok_or(Error::new(StatusCode::NOT_FOUND))
        })
        .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MarkInput {
    subject_name: String,
    assessment_name: String,
    score: f64,
    total: f64,
    percent: f64,
    weight: Option<f64>,
}

const UPDATE_MARK: &str = "UPDATE leaderboard SET user_name=?3,subject_name=?4,assessment_name=?5,score=?6,total=?7,percent=?8,weight=?9,
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?1 AND user_id=?2";
const UPSERT_MARK: &str = "INSERT INTO leaderboard (id,user_id,user_name,subject_name,assessment_name,score,total,percent,weight,updated_at)
    VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(id) DO UPDATE SET
    user_name=excluded.user_name,subject_name=excluded.subject_name,assessment_name=excluded.assessment_name,score=excluded.score,
    total=excluded.total,percent=excluded.percent,weight=excluded.weight,updated_at=excluded.updated_at
    WHERE leaderboard.user_id=excluded.user_id";

pub(crate) async fn save_mark(
    State(app): State<App>,
    user: User,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(mark): Json<MarkInput>,
) -> Result<StatusCode> {
    if mark.total <= 0.0 {
        return Err(Error::new(StatusCode::BAD_REQUEST));
    }
    // A shared mark is published under a username, so an account that has not chosen one has
    // nothing to publish it as.
    let has_profile = app
        .db
        .run({
            let id = user.id.clone();
            move |db| {
                Ok(db
                    .prepare_cached("SELECT 1 FROM profiles WHERE user_id=?1")?
                    .query_row([&id], |_| Ok(()))
                    .optional()?
                    .is_some())
            }
        })
        .await?;
    if !has_profile {
        return Err(Error::new(StatusCode::FORBIDDEN));
    }
    // If-Match: * is the adapter's update-existing operation. A deleted entry stays deleted.
    let existing_only = headers.get(header::IF_MATCH).is_some_and(|v| v == "*");
    app.db
        .run_write(move |db| {
            let name = if user.name.is_empty() {
                "Anonymous"
            } else {
                &user.name
            };
            let fields = params![
                id,
                user.id,
                name,
                mark.subject_name,
                mark.assessment_name,
                mark.score,
                mark.total,
                mark.percent,
                mark.weight
            ];
            let changed = db
                .prepare_cached(if existing_only {
                    UPDATE_MARK
                } else {
                    UPSERT_MARK
                })?
                .execute(fields)?;
            if changed == 0 {
                return Err(Error::new(if existing_only {
                    StatusCode::NOT_FOUND
                } else {
                    StatusCode::FORBIDDEN
                }));
            }
            Ok(())
        })
        .await?;
    let _ = app.changes.send("leaderboard");
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn delete_mark(
    State(app): State<App>,
    user: User,
    Path(id): Path<String>,
) -> Result<StatusCode> {
    app.db
        .run_write(move |db| {
            if db
                .prepare_cached("DELETE FROM leaderboard WHERE id=?1 AND user_id=?2")?
                .execute(params![id, user.id])?
                == 0
            {
                return Err(Error::new(StatusCode::NOT_FOUND));
            }
            Ok(())
        })
        .await?;
    let _ = app.changes.send("leaderboard");
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn heartbeat(State(app): State<App>, user: User) -> Result<StatusCode> {
    app.db.run_write(move |db| {
        db.prepare_cached("INSERT INTO presence (user_id,user_name,last_seen) VALUES (?1,?2,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
            ON CONFLICT(user_id) DO UPDATE SET user_name=excluded.user_name,last_seen=excluded.last_seen")?
            .execute(params![user.id, user.name])?;
        Ok(())
    }).await?;
    let _ = app.changes.send("presence");
    Ok(StatusCode::NO_CONTENT)
}

/// How long a presence row outlives its last heartbeat. Nothing used to delete these rows, so a
/// closed tab, a dropped tunnel or a shut lid left one behind forever. Five times the 60 s offline
/// threshold in js/presence.js and twelve heartbeat intervals: long enough that a client which
/// loses the network and beats again keeps its row, short enough that the table holds only
/// accounts seen within the last few minutes — the row count behind the throttle's address
/// ceiling (src/limit.rs).
pub(crate) const PRESENCE_TTL_SECONDS: i64 = 300;

/// How often the sweep runs. `main` starts it ticking when the service boots.
pub(crate) const PRESENCE_SWEEP_SECONDS: u64 = 60;

/// Compares the stored timestamp text, so the sweep reads `presence_last_seen` instead of the
/// table, and takes its cutoff from SQLite's clock — the one the heartbeat stamps.
const PRUNE_PRESENCE: &str =
    "DELETE FROM presence WHERE last_seen<strftime('%Y-%m-%dT%H:%M:%fZ','now',?1)";

/// Deletes presence rows past the window and returns how many went. Silent by design: the app
/// refetches on the next presence change anyway, and broadcasting a sweep would spend every open
/// app a presence fetch to learn what it already shows.
pub(crate) async fn prune_presence(db: &Database) -> Result<usize> {
    let stale = format!("-{PRESENCE_TTL_SECONDS} seconds");
    db.run_write(move |db| Ok(db.prepare_cached(PRUNE_PRESENCE)?.execute([stale])?))
        .await
}

/// Two fields, and the first is a username: who is online is a social surface, so it is read the
/// same way the leaderboard is. The list is one row per account that has a profile and heartbeats,
/// which the presence sweep keeps to the last few minutes, so it is returned whole.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Presence {
    /// The same display name the leaderboard uses: the real name, else the username.
    name: String,
    username: String,
    last_seen: String,
}

pub(crate) async fn list_presence(
    State(app): State<App>,
    user: User,
) -> Result<Json<Vec<Presence>>> {
    app.db
        .run(move |db| {
            let mut query = db.prepare_cached(LIST_PRESENCE)?;
            let rows = query.query_map([&user.id], |r| {
                Ok(Presence {
                    username: r.get(0)?,
                    name: r.get(1)?,
                    last_seen: r.get(2)?,
                })
            })?;
            Ok(Json(rows.collect::<rusqlite::Result<_>>()?))
        })
        .await
}

#[derive(Deserialize)]
pub(crate) struct ScheduleLimit {
    limit: Option<u32>,
}

#[derive(Serialize)]
pub(crate) struct Schedule {
    id: String,
    title: String,
    description: Option<String>,
    data: String,
}

pub(crate) async fn schedules(
    State(app): State<App>,
    _: User,
    Query(page): Query<ScheduleLimit>,
) -> Result<Json<Vec<Schedule>>> {
    app.db
        .run(move |db| {
            let mut query = db.prepare_cached(LIST_SCHEDULES)?;
            let rows = query.query_map([page.limit.unwrap_or(50).clamp(1, 100)], |r| {
                Ok(Schedule {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    description: r.get(2)?,
                    data: r.get(3)?,
                })
            })?;
            Ok(Json(rows.collect::<rusqlite::Result<_>>()?))
        })
        .await
}

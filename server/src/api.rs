use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
};
use rusqlite::{OptionalExtension, Row, params};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    App, Error, Result,
    auth::{Friend, User},
};

pub(crate) async fn me(user: User) -> Json<User> {
    Json(user)
}

pub(crate) async fn get_data(State(app): State<App>, user: User) -> Result<Json<Value>> {
    app.db.run(move |db| {
        let data = db.query_row("SELECT user_id,user_name,payload FROM user_data WHERE user_id=?1", [&user.id], |r| {
            Ok(json!({"id": r.get::<_, String>(0)?, "userName": r.get::<_, String>(1)?, "payload": r.get::<_, String>(2)?}))
        }).optional()?;
        data.map(Json).ok_or(Error(StatusCode::NOT_FOUND))
    }).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Gradebook {
    user_name: String,
    payload: String,
}

pub(crate) async fn save_data(
    State(app): State<App>,
    user: User,
    Json(data): Json<Gradebook>,
) -> Result<StatusCode> {
    if !matches!(serde_json::from_str(&data.payload), Ok(Value::Object(_))) {
        return Err(Error(StatusCode::BAD_REQUEST));
    }
    app.db.run(move |db| {
        db.execute("INSERT INTO user_data (user_id,user_name,payload,updated_at)
            VALUES (?1,?2,?3,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(user_id) DO UPDATE SET
            user_name=excluded.user_name, payload=excluded.payload, updated_at=excluded.updated_at",
            params![user.id, data.user_name, data.payload])?;
        Ok(StatusCode::NO_CONTENT)
    }).await
}

pub(crate) async fn delete_data(State(app): State<App>, user: User) -> Result<StatusCode> {
    app.db
        .run(move |db| {
            db.execute("DELETE FROM user_data WHERE user_id=?1", [&user.id])?;
            Ok(StatusCode::NO_CONTENT)
        })
        .await
}

#[derive(Deserialize)]
pub(crate) struct Page {
    cursor: Option<String>,
    limit: Option<u32>,
}

const SELECT_MARK: &str = "SELECT id,user_id,user_name,subject_name,assessment_name,score,total,percent,weight FROM leaderboard";

fn mark(row: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row.get::<_, String>(0)?, "userId": row.get::<_, String>(1)?, "userName": row.get::<_, String>(2)?,
        "subjectName": row.get::<_, String>(3)?, "assessmentName": row.get::<_, String>(4)?,
        "score": row.get::<_, f64>(5)?, "total": row.get::<_, f64>(6)?, "percent": row.get::<_, f64>(7)?,
        "weight": row.get::<_, Option<f64>>(8)?
    }))
}

pub(crate) async fn list_marks(
    State(app): State<App>,
    _: Friend,
    Query(page): Query<Page>,
) -> Result<Json<Vec<Value>>> {
    app.db
        .run(move |db| {
            let mut query =
                db.prepare(&format!("{SELECT_MARK} WHERE id>?1 ORDER BY id LIMIT ?2"))?;
            let rows = query.query_map(
                params![
                    page.cursor.unwrap_or_default(),
                    page.limit.unwrap_or(100).clamp(1, 100)
                ],
                mark,
            )?;
            Ok(Json(rows.collect::<rusqlite::Result<_>>()?))
        })
        .await
}

pub(crate) async fn get_mark(
    State(app): State<App>,
    _: Friend,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    app.db
        .run(move |db| {
            db.query_row(&format!("{SELECT_MARK} WHERE id=?1"), [&id], mark)
                .optional()?
                .map(Json)
                .ok_or(Error(StatusCode::NOT_FOUND))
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

pub(crate) async fn save_mark(
    State(app): State<App>,
    Friend(user): Friend,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(mark): Json<MarkInput>,
) -> Result<StatusCode> {
    if mark.total <= 0.0 {
        return Err(Error(StatusCode::BAD_REQUEST));
    }
    // If-Match: * is the adapter's update-existing operation. A deleted entry stays deleted.
    let existing_only = headers.get(header::IF_MATCH).is_some_and(|v| v == "*");
    app.db.run(move |db| {
        let name = if user.name.is_empty() { "Anonymous" } else { &user.name };
        let fields = params![id, user.id, name, mark.subject_name, mark.assessment_name, mark.score, mark.total, mark.percent, mark.weight];
        let changed = if existing_only {
            db.execute("UPDATE leaderboard SET user_name=?3,subject_name=?4,assessment_name=?5,score=?6,total=?7,percent=?8,weight=?9,
                updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?1 AND user_id=?2", fields)?
        } else {
            db.execute("INSERT INTO leaderboard (id,user_id,user_name,subject_name,assessment_name,score,total,percent,weight,updated_at)
                VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(id) DO UPDATE SET
                user_name=excluded.user_name,subject_name=excluded.subject_name,assessment_name=excluded.assessment_name,score=excluded.score,
                total=excluded.total,percent=excluded.percent,weight=excluded.weight,updated_at=excluded.updated_at
                WHERE leaderboard.user_id=excluded.user_id", fields)?
        };
        if changed == 0 { return Err(Error(if existing_only { StatusCode::NOT_FOUND } else { StatusCode::FORBIDDEN })); }
        Ok(())
    }).await?;
    let _ = app.changes.send("leaderboard");
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn delete_mark(
    State(app): State<App>,
    Friend(user): Friend,
    Path(id): Path<String>,
) -> Result<StatusCode> {
    app.db
        .run(move |db| {
            if db.execute(
                "DELETE FROM leaderboard WHERE id=?1 AND user_id=?2",
                params![id, user.id],
            )? == 0
            {
                return Err(Error(StatusCode::NOT_FOUND));
            }
            Ok(())
        })
        .await?;
    let _ = app.changes.send("leaderboard");
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn heartbeat(State(app): State<App>, Friend(user): Friend) -> Result<StatusCode> {
    app.db.run(move |db| {
        db.execute("INSERT INTO presence (user_id,user_name,last_seen) VALUES (?1,?2,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
            ON CONFLICT(user_id) DO UPDATE SET user_name=excluded.user_name,last_seen=excluded.last_seen", params![user.id,user.name])?;
        Ok(())
    }).await?;
    let _ = app.changes.send("presence");
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn list_presence(
    State(app): State<App>,
    _: Friend,
    Query(page): Query<Page>,
) -> Result<Json<Vec<Value>>> {
    app.db.run(move |db| {
        let mut query = db.prepare("SELECT user_id,user_name,last_seen FROM presence WHERE user_id>?1 ORDER BY user_id LIMIT ?2")?;
        let rows = query.query_map(params![page.cursor.unwrap_or_default(), page.limit.unwrap_or(100).clamp(1,100)], |r| {
            let id: String = r.get(0)?;
            Ok(json!({"id": id, "userId": id, "userName": r.get::<_, String>(1)?, "lastSeen": r.get::<_, String>(2)?}))
        })?;
        Ok(Json(rows.collect::<rusqlite::Result<_>>()?))
    }).await
}

#[derive(Deserialize)]
pub(crate) struct ScheduleLimit {
    limit: Option<u32>,
}

pub(crate) async fn schedules(
    State(app): State<App>,
    _: Friend,
    Query(page): Query<ScheduleLimit>,
) -> Result<Json<Vec<Value>>> {
    app.db.run(move |db| {
        let mut query = db.prepare("SELECT id,title,description,data FROM schedules ORDER BY julianday(created_at) DESC,id DESC LIMIT ?1")?;
        let rows = query.query_map([page.limit.unwrap_or(50).clamp(1,100)], |r| {
            Ok(json!({"id": r.get::<_, String>(0)?, "title": r.get::<_, String>(1)?,
                "description": r.get::<_, Option<String>>(2)?, "data": r.get::<_, String>(3)?}))
        })?;
        Ok(Json(rows.collect::<rusqlite::Result<_>>()?))
    }).await
}

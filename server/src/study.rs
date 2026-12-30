use axum::{
    Json,
    extract::{Query, State},
    http::StatusCode,
};
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{App, Error, Result, auth::User};

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Change {
    Record {
        id: String,
        base: String,
        at: i64,
        change: PrivateChange,
    },
    Create {
        name: String,
    },
    Invite {
        circle_id: String,
        friendship: String,
    },
    Remove {
        circle_id: String,
        friendship: String,
    },
    Accept {
        circle_id: String,
    },
    Decline {
        circle_id: String,
    },
    Leave {
        circle_id: String,
    },
    Delete {
        circle_id: String,
    },
    Goal {
        goal: i64,
    },
    Start {
        subject: String,
        assessment_id: Option<String>,
        mode: String,
        duration: i64,
        circle_id: Option<String>,
    },
    Join {
        circle_id: String,
        user_id: String,
        started_at: i64,
    },
    Pause {
        started_at: Option<i64>,
    },
    Resume {
        started_at: Option<i64>,
    },
    Finish {
        started_at: Option<i64>,
    },
    Discard {
        started_at: Option<i64>,
    },
    Private {
        started_at: Option<i64>,
    },
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum PrivateChange {
    Start {
        subject: String,
        assessment_id: Option<String>,
        mode: String,
        duration: i64,
        #[serde(rename = "circleId")]
        _circle_id: Option<()>,
    },
    Pause {
        started_at: Option<i64>,
    },
    Resume {
        started_at: Option<i64>,
    },
    Finish {
        started_at: Option<i64>,
    },
    Goal {
        goal: i64,
    },
}

fn missing() -> Error {
    Error::new(StatusCode::NOT_FOUND)
}

fn invalid() -> Error {
    Error::new(StatusCode::BAD_REQUEST)
}

fn conflict() -> Error {
    Error::new(StatusCode::CONFLICT)
}

fn now(db: &Connection) -> Result<i64> {
    Ok(db.query_row(
        "SELECT CAST(unixepoch('subsec')*1000 AS INTEGER)",
        [],
        |r| r.get(0),
    )?)
}

pub(crate) fn reset(db: &Connection, user: &str) -> Result<()> {
    for sql in [
        "DELETE FROM study_sessions WHERE student=?1",
        "DELETE FROM study_history WHERE student=?1",
        "DELETE FROM study_goals WHERE student=?1",
        "DELETE FROM study_circles WHERE owner=?1",
        "DELETE FROM study_members WHERE member=?1",
        "INSERT OR REPLACE INTO study_versions(student) VALUES(?1)",
    ] {
        db.execute(sql, [user])?;
    }
    Ok(())
}

fn circles(db: &Connection, user: &str) -> Result<Vec<Value>> {
    let mut query = db.prepare_cached(
        "SELECT c.id,c.name,p.username,a.joined,c.owner,c.created,a.joined_at FROM study_members a
         JOIN study_circles c ON c.id=a.circle JOIN profiles p ON p.user_id=c.owner
         WHERE a.member=?1 ORDER BY c.rowid DESC",
    )?;
    let mut members = db.prepare_cached(
        "SELECT p.username,p.real_name,m.joined,CASE WHEN ?1=?3 THEN m.friendship END
         FROM study_members m JOIN profiles p ON p.user_id=m.member
         WHERE m.circle=?2 AND (?1=?3 OR m.member IN (?1,?3)
             OR EXISTS (SELECT 1 FROM study_peers WHERE viewer=?1 AND circle=?2 AND member=m.member))
         ORDER BY m.friendship IS NOT NULL,p.username_key",
    )?;
    let status = |joined: bool| if joined { "accepted" } else { "pending" };
    let rows = query.query_map([user], |r| {
        let id: String = r.get(0)?;
        let owner: String = r.get(4)?;
        let created: i64 = r.get(5)?;
        let joined_at: Option<i64> = r.get(6)?;
        let roster = members
            .query_map([user, &id, &owner], |m| {
                Ok(json!({
                    "id":m.get::<_,String>(0)?, "name":m.get::<_,String>(1)?,
                    "status":status(m.get(2)?), "friendship":m.get::<_,Option<String>>(3)?
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let joined = if owner.as_str() == user { created } else { joined_at.unwrap_or(0) };
        Ok(
            json!({"id":id,"name":r.get::<_,String>(1)?,"ownerId":r.get::<_,String>(2)?,
            "status":status(r.get(3)?),"members":roster,"joinedAt":joined}),
        )
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn timer(r: &Row) -> rusqlite::Result<Value> {
    let elapsed = r.get::<_, i64>("elapsed")?.min(r.get("cap")?);
    Ok(json!({
        "subject":r.get::<_,String>("subject")?, "mode":r.get::<_,String>("mode")?,
        "startedAt":r.get::<_,i64>("started")?, "duration":r.get::<_,i64>("duration")?,
        "elapsed":elapsed as f64/1000., "paused":r.get::<_,Option<i64>>("running_since")?.is_none(),
        "circleId":r.get::<_,Option<String>>("circle")?, "hostId":r.get::<_,Option<String>>("host_name")?
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Segment {
    subject: String,
    assessment_id: Option<String>,
    started_at: i64,
    seconds: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Study {
    study_version: String,
    user_id: Option<String>,
    goal: i64,
    circles: Vec<Value>,
    session: Option<Value>,
    live: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    history: Option<Vec<Segment>>,
    now: i64,
}

#[derive(Deserialize)]
pub(crate) struct Options {
    #[serde(default)]
    compact: bool,
}

fn state(db: &Connection, user: &str, options: Options) -> Result<Json<Study>> {
    let (username, goal, study_version): (Option<String>, i64, String) = db.query_row(
        "SELECT (SELECT username FROM profiles WHERE user_id=?1),
         coalesce((SELECT minutes FROM study_goals WHERE student=?1),0),
         coalesce((SELECT version FROM study_versions WHERE student=?1),'0')",
        [user],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let session = db
        .prepare_cached(
            "SELECT s.*,p.username AS host_name FROM study_clock s
         LEFT JOIN profiles p ON p.user_id=s.host WHERE s.student=?1",
        )?
        .query_row([user], |r| {
            let mut value = timer(r)?;
            value["assessmentId"] = json!(r.get::<_, Option<String>>("assessment")?);
            value["credited"] = json!(
                (r.get::<_, i64>("elapsed")?.min(r.get("cap")?) - r.get::<_, i64>("head_start")?)
                    as f64
                    / 1000.
            );
            Ok(value)
        })
        .optional()?;
    let live = db
        .prepare_cached(
            "SELECT s.*,p.username,p.real_name,h.username AS host_name FROM study_peers a
         JOIN study_clock s ON s.student=a.member AND s.circle=a.circle
         JOIN profiles p ON p.user_id=s.student LEFT JOIN profiles h ON h.user_id=s.host
         WHERE a.viewer=?1 AND coalesce(s.host,?1)=?1 AND s.elapsed<s.cap
         ORDER BY s.started DESC",
        )?
        .query_map([user], |r| {
            let mut value = timer(r)?;
            value["userId"] = json!(r.get::<_, String>("username")?);
            value["name"] = json!(r.get::<_, String>("real_name")?);
            Ok(value)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Json(Study {
        study_version,
        user_id: username,
        goal,
        circles: circles(db, user)?,
        session,
        live,
        history: (!options.compact).then(|| history(db, user)).transpose()?,
        now: now(db)?,
    }))
}

fn history(db: &Connection, user: &str) -> Result<Vec<Segment>> {
    Ok(db
        .prepare_cached(
            "SELECT subject,assessment,started,milliseconds FROM study_history
         WHERE student=?1 AND started>?2 AND session<>coalesce(
            (SELECT id FROM study_sessions WHERE student=?1),'')
         ORDER BY started DESC LIMIT 10000",
        )?
        .query_map(params![user, now(db)? - 367 * 86400000_i64], |r| {
            Ok(Segment {
                subject: r.get(0)?,
                assessment_id: r.get(1)?,
                started_at: r.get(2)?,
                seconds: r.get::<_, i64>(3)? as f64 / 1000.,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?)
}

pub(crate) async fn get(
    State(app): State<App>,
    user: User,
    Query(options): Query<Options>,
) -> Result<Json<Study>> {
    app.db
        .run(move |db| {
            let tx = db.transaction()?;
            state(&tx, &user.id, options)
        })
        .await
}

fn valid(text: &str, max: usize) -> bool {
    !text.trim().is_empty() && text.chars().count() <= max && !text.contains(char::is_control)
}

fn record(
    db: &Connection,
    user: &str,
    id: &str,
    base: &str,
    at: i64,
    change: PrivateChange,
) -> Result<bool> {
    if id.len() != 36
        || !id.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            14 => b == b'4',
            19 => matches!(b, b'8' | b'9' | b'a' | b'b'),
            _ => b.is_ascii_hexdigit() && !b.is_ascii_uppercase(),
        })
    {
        return Err(invalid());
    }
    let (version, changed): (String, i64) = db
        .query_row(
            "SELECT version,changed FROM study_versions WHERE student=?1",
            [user],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .unwrap_or_else(|| ("0".into(), 0));
    if version == id {
        return Ok(false);
    }
    if base != version || at < changed {
        return Err(conflict());
    }
    let received = now(db)?;
    if at > received && at <= received + 5000 {
        return Err(Error::new(StatusCode::TOO_EARLY));
    }
    if !(received - 367 * 86400000_i64..=received).contains(&at) {
        return Err(invalid());
    }
    if !matches!(change, PrivateChange::Goal { .. }) && db.query_row(
        "SELECT EXISTS(SELECT 1 FROM study_sessions WHERE student=?1 AND (circle IS NOT NULL OR host IS NOT NULL))",
        [user], |r| r.get::<_,bool>(0),
    )? {
        return Err(conflict());
    }
    if db.execute(
        "INSERT INTO study_records(student,id) VALUES(?1,?2) ON CONFLICT DO NOTHING",
        [user, id],
    )? == 0
    {
        return Err(conflict());
    }
    let action = match change {
        PrivateChange::Start {
            subject,
            assessment_id,
            mode,
            duration,
            ..
        } => Change::Start {
            subject,
            assessment_id,
            mode,
            duration,
            circle_id: None,
        },
        PrivateChange::Pause { started_at } => Change::Pause { started_at },
        PrivateChange::Resume { started_at } => Change::Resume { started_at },
        PrivateChange::Finish { started_at } => Change::Finish { started_at },
        PrivateChange::Goal { goal } => Change::Goal { goal },
    };
    edit(db, user, action, Some(at))?;
    db.execute(
        "UPDATE study_versions SET version=?2,changed=?3 WHERE student=?1",
        params![user, id, at],
    )?;
    Ok(false)
}

fn pause(db: &Connection, user: &str, time: i64) -> Result<usize> {
    db.execute(
        "INSERT INTO study_history
         SELECT student,id,subject,assessment,running_since,min(cap-head_start-accrued,?2-running_since)
         FROM study_clock WHERE (student=?1 OR host=?1) AND running_since<?2
         AND accrued+head_start<cap",
        params![user, time],
    )?;
    Ok(db.execute(
        "UPDATE study_sessions SET accrued=accrued+max(0,?2-running_since),running_since=NULL
         WHERE (student=?1 OR host=?1) AND running_since IS NOT NULL",
        params![user, time],
    )?)
}

fn edit(db: &Connection, user: &str, action: Change, recorded: Option<i64>) -> Result<bool> {
    use Change::*;
    let time = recorded.unwrap_or(now(db)?);
    let count = match action {
        Record { id, base, at, change } => return record(db, user, &id, &base, at, change),
        Create { name } => {
            if !valid(&name, 80) {
                return Err(invalid());
            }
            db.execute(
                "INSERT INTO study_circles(owner,name,created)
                SELECT user_id,?2,?3 FROM profiles WHERE user_id=?1
                AND (SELECT count(*) FROM study_circles WHERE owner=?1)<20",
                params![user, name.trim(), time],
            )?
        }
        Invite { circle_id, friendship } => db.execute(
            "INSERT INTO study_members(circle,member,friendship)
             SELECT c.id,p.user_id,f.id FROM study_circles c JOIN friendships f ON f.id=?3
             JOIN profiles p ON p.user_id=CASE WHEN f.requester=?1 THEN f.addressee ELSE f.requester END
             WHERE c.id=?2 AND c.owner=?1 AND ?1 IN (f.requester,f.addressee) AND f.state='accepted'
             AND (SELECT count(*) FROM study_members WHERE circle=?2)<30
             ON CONFLICT(circle,member) DO NOTHING",
            [user, &circle_id, &friendship],
        )?,
        Remove { circle_id, friendship } => db.execute(
            "DELETE FROM study_members WHERE circle=?2 AND friendship=?3
             AND EXISTS (SELECT 1 FROM study_circles WHERE id=?2 AND owner=?1)",
            [user, &circle_id, &friendship],
        )?,
        Accept { circle_id } => db.execute(
            "UPDATE study_members SET joined=1,joined_at=?3 WHERE member=?1 AND circle=?2 AND joined=0",
            params![user, &circle_id, time],
        )?,
        Decline { circle_id } => db.execute("DELETE FROM study_members WHERE member=?1 AND circle=?2 AND joined=0", [user, &circle_id])?,
        Leave { circle_id } => db.execute(
            "DELETE FROM study_members WHERE member=?1 AND circle=?2 AND joined=1 AND friendship IS NOT NULL",
            [user, &circle_id],
        )?,
        Delete { circle_id } => db.execute("DELETE FROM study_circles WHERE owner=?1 AND id=?2", [user, &circle_id])?,
        Goal { goal } => {
            if !(0..=1440).contains(&goal) {
                return Err(invalid());
            }
            db.execute(
                "INSERT INTO study_goals(student,minutes) VALUES(?1,?2)
                ON CONFLICT(student) DO UPDATE SET minutes=excluded.minutes",
                params![user, goal],
            )?;
            db.execute("INSERT OR REPLACE INTO study_versions(student) VALUES(?1)", [user])?;
            return Ok(false);
        }
        Start {
            subject,
            assessment_id,
            mode,
            duration,
            circle_id,
        } => {
            if !valid(&subject, 200)
                || assessment_id.as_ref().is_some_and(|a| !valid(a, 200))
                || !matches!((mode.as_str(), duration), ("stopwatch", 0) | ("countdown" | "pomodoro", 1..=28800))
            {
                return Err(invalid());
            }
            if let Some(id) = &circle_id {
                db.query_row("SELECT 1 FROM study_members WHERE member=?1 AND circle=?2 AND joined=1", [user, id], |_| Ok(()))
                    .optional()?
                    .ok_or_else(missing)?;
            }
            if db.execute(
                "INSERT INTO study_sessions(student,subject,assessment,mode,duration,circle,started,running_since)
                VALUES(?1,?2,?3,?4,?5,?6,?7,?7) ON CONFLICT(student) DO NOTHING",
                params![user, subject.trim(), assessment_id, mode, duration, circle_id, time],
            )? == 0
            {
                return Err(conflict());
            }
            return Ok(circle_id.is_some());
        }
        Join { circle_id, user_id, started_at } => db.execute(
            "INSERT INTO study_sessions(student,subject,mode,duration,circle,started,running_since,host,head_start)
             SELECT ?1,s.subject,s.mode,s.duration,s.circle,?5,?5,s.student,s.accrued+max(0,?5-s.running_since)
             FROM study_peers a JOIN study_clock s ON s.student=a.member AND s.circle=a.circle
             JOIN profiles p ON p.user_id=s.student
             WHERE a.viewer=?1 AND a.circle=?2 AND p.username=?3 AND s.started=?4
             AND s.host IS NULL AND s.elapsed<s.cap AND s.running_since IS NOT NULL
             ON CONFLICT(student) DO NOTHING",
            params![user, circle_id, user_id, started_at, time],
        )?,
        Pause { started_at } | Resume { started_at } | Private { started_at } | Finish { started_at } | Discard { started_at } => {
            let (id, shared, following): (String, bool, bool) = db
                .query_row(
                    "SELECT id,circle IS NOT NULL,host IS NOT NULL FROM study_sessions
                 WHERE student=?1 AND (?2 IS NULL OR started=?2)",
                    params![user, started_at],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?
                .ok_or_else(conflict)?;
            match action {
                Pause { .. } if !following => {
                    if pause(db, user, time)? == 0 {
                        return Err(conflict());
                    }
                }
                Resume { .. } if !following => {
                    if db.execute(
                        "UPDATE study_sessions SET running_since=?2
                        WHERE (student=?1 OR host=?1) AND running_since IS NULL
                        AND accrued+head_start<CASE WHEN duration=0 THEN 28800000 ELSE duration*1000 END",
                        params![user, time],
                    )? == 0
                    {
                        return Err(conflict());
                    }
                }
                Private { .. } if shared => {
                    db.execute("DELETE FROM study_sessions WHERE host=?1", [user])?;
                    db.execute("UPDATE study_sessions SET circle=NULL,host=NULL,head_start=0 WHERE student=?1", [user])?;
                }
                Finish { .. } | Discard { .. } => {
                    if recorded.is_some() {
                        pause(db, user, time)?;
                    }
                    db.execute("DELETE FROM study_sessions WHERE student=?1", [user])?;
                    if matches!(action, Discard { .. }) {
                        db.execute("DELETE FROM study_history WHERE student=?1 AND session=?2", [user, &id])?;
                    }
                }
                _ => return Err(conflict()),
            }
            return Ok(shared);
        }
    };
    if count == 0 {
        return Err(missing());
    }
    Ok(true)
}

pub(crate) async fn change(
    State(app): State<App>,
    user: User,
    Query(options): Query<Options>,
    Json(action): Json<Change>,
) -> Result<Json<Study>> {
    let (result, notify) = app
        .db
        .run_write(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let notify = edit(&tx, &user.id, action, None)?;
            let result = state(&tx, &user.id, options)?;
            tx.commit()?;
            Ok((result, notify))
        })
        .await?;
    if notify {
        let _ = app.changes.send("study");
    }
    Ok(result)
}

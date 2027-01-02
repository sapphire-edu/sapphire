use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{App, Error, Result, auth::User};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct NewCalendar {
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Role {
    Reader,
    Editor,
}

impl Role {
    fn name(&self) -> &'static str {
        match self {
            Self::Reader => "reader",
            Self::Editor => "editor",
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Change {
    Invite {
        friendship: String,
        role: Role,
    },
    Permission {
        friendship: String,
        role: Role,
    },
    Remove {
        friendship: String,
    },
    Join {},
    Decline {},
    Leave {},
    Delete {},
    Save {
        item: Option<String>,
        title: String,
        subject: String,
        date: String,
        weight: Option<f64>,
        #[serde(rename = "type")]
        kind: Option<String>,
    },
    Erase {
        item: String,
    },
}

fn missing() -> Error {
    Error::new(StatusCode::NOT_FOUND)
}

fn role(db: &Connection, calendar: &str, user: &str) -> Result<String> {
    db.query_row(
        "SELECT role FROM calendar_access WHERE calendar=?1 AND viewer=?2",
        [calendar, user],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(missing)
}

pub(crate) async fn create(
    State(app): State<App>,
    user: User,
    Json(input): Json<NewCalendar>,
) -> Result<Json<Value>> {
    if input.name.trim().is_empty() || input.name.chars().count() > 80 {
        return Err(Error::new(StatusCode::BAD_REQUEST));
    }
    app.db.run_write(move |db| {
        let id: String = db.query_row(
            "INSERT INTO calendars(host,name) SELECT user_id,?2 FROM profiles WHERE user_id=?1 RETURNING id",
            params![user.id,input.name.trim()], |r| r.get(0)).optional()?.ok_or_else(missing)?;
        Ok(Json(json!({"id":id})))
    }).await
}

pub(crate) async fn list(State(app): State<App>, user: User) -> Result<Json<Vec<Value>>> {
    app.db
        .run(move |db| {
            let mut query = db.prepare_cached(
                "SELECT c.id,c.name,p.username,a.role,m.role,latest.revision,latest.title,latest.due,
                (SELECT json_group_array(json_object('id',i.id,'date',i.due,'revision',i.date_revision)
                                          ORDER BY i.date_revision DESC)
                 FROM visible_calendar_items i
                 WHERE i.calendar=c.id AND i.viewer=?1 AND i.removed=0 AND i.date_revision>0)
             FROM calendar_access a JOIN calendars c ON c.id=a.calendar
             JOIN profiles p ON p.user_id=c.host
             LEFT JOIN calendar_members m ON m.calendar=c.id AND m.member=?1
             LEFT JOIN calendar_items latest ON latest.id=(
                SELECT i.id FROM visible_calendar_items i
                WHERE i.calendar=c.id AND i.viewer=?1 AND i.writer<>?1
                ORDER BY i.revision DESC LIMIT 1)
             WHERE a.viewer=?1 ORDER BY c.name,c.id",
            )?;
            let rows = query.query_map([user.id], |r| {
                let mut calendar = json!({
                    "id":r.get::<_,String>(0)?, "name":r.get::<_,String>(1)?,
                    "host":r.get::<_,String>(2)?, "role":r.get::<_,String>(3)?,
                    "access":r.get::<_,Option<String>>(4)?, "revision":r.get::<_,Option<i64>>(5)?,
                    "title":r.get::<_,Option<String>>(6)?, "date":r.get::<_,Option<String>>(7)?
                });
                let dates: Value = serde_json::from_str(&r.get::<_, String>(8)?)
                    .map_err(|e| rusqlite::Error::FromSqlConversionFailure(8, rusqlite::types::Type::Text, Box::new(e)))?;
                if dates.as_array().is_some_and(|items| !items.is_empty()) {
                    calendar["dateChanges"] = dates;
                }
                Ok(calendar)
            })?;
            Ok(Json(rows.collect::<rusqlite::Result<_>>()?))
        })
        .await
}

pub(crate) async fn detail(
    State(app): State<App>,
    user: User,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    app.db.run(move |db| {
        let tx = db.transaction()?;
        let access = role(&tx,&id,&user.id)?;
        if access == "pending" { return Err(missing()); }
        let name: String = tx.query_row("SELECT name FROM calendars WHERE id=?1",[&id],|r| r.get(0))?;
        let mut members = Vec::new();
        if access == "host" {
            let mut query = tx.prepare(
                "SELECT p.username,m.role,m.joined,m.friendship FROM calendar_members m
                 JOIN profiles p ON p.user_id=m.member WHERE m.calendar=?1 ORDER BY p.username_key")?;
            members = query.query_map([&id], |r| Ok(json!({
                "username":r.get::<_,String>(0)?, "role":r.get::<_,String>(1)?, "joined":r.get::<_,bool>(2)?,
                "friendship":r.get::<_,String>(3)?
            })))?.collect::<rusqlite::Result<_>>()?;
        }
        let mut query = tx.prepare(
            "SELECT id,title,subject,due,weight,date_revision,kind FROM visible_calendar_items
             WHERE calendar=?1 AND viewer=?2 AND removed=0 ORDER BY due,title,id")?;
        let items = query.query_map([&id,&user.id], |r| {
            let mut item = json!({
                "id":r.get::<_,String>(0)?, "title":r.get::<_,String>(1)?, "subject":r.get::<_,String>(2)?,
                "date":r.get::<_,String>(3)?, "weight":r.get::<_,Option<f64>>(4)?, "dateRevision":r.get::<_,i64>(5)?
            });
            if r.get::<_,String>(6)? == "homework" {
                item["type"] = json!("homework");
            }
            Ok(item)
        })?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Json(json!({"id":id,"name":name,"role":access,"members":members,"items":items})))
    }).await
}

pub(crate) async fn change(
    State(app): State<App>,
    user: User,
    Path(id): Path<String>,
    Json(action): Json<Change>,
) -> Result<StatusCode> {
    app.db.run_write(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let access = role(&tx,&id,&user.id)?;
        let host = access == "host";
        let edit = host || access == "editor";
        let count = match action {
            Change::Invite { friendship, role } if host => tx.execute(
                "INSERT INTO calendar_members(calendar,member,friendship,role)
                 SELECT ?1,p.user_id,f.id,?4 FROM friendships f JOIN profiles p
                 ON p.user_id=CASE WHEN f.requester=?2 THEN f.addressee ELSE f.requester END
                 WHERE f.state='accepted' AND ?2 IN (f.requester,f.addressee) AND f.id=?3
                 ON CONFLICT(calendar,member) DO NOTHING",
                params![id,user.id,friendship,role.name()])?,
            Change::Permission { friendship, role } if host => tx.execute(
                "UPDATE calendar_members SET role=?3 WHERE calendar=?1 AND friendship=?2",
                params![id,friendship,role.name()])?,
            Change::Remove { friendship } if host => tx.execute(
                "DELETE FROM calendar_members WHERE calendar=?1 AND friendship=?2",
                params![id,friendship])?,
            Change::Join {} if access=="pending" => tx.execute(
                "UPDATE calendar_members SET joined=1 WHERE calendar=?1 AND member=?2",[&id,&user.id])?,
            Change::Decline {} if access=="pending" => tx.execute(
                "DELETE FROM calendar_members WHERE calendar=?1 AND member=?2",[&id,&user.id])?,
            Change::Leave {} if !host && access!="pending" => tx.execute(
                "DELETE FROM calendar_members WHERE calendar=?1 AND member=?2",[&id,&user.id])?,
            Change::Delete {} if host => tx.execute("DELETE FROM calendars WHERE id=?1",[&id])?,
            Change::Save { item,title,subject,date,weight,kind } if edit => {
                if !matches!(kind.as_deref(), None | Some("assessment" | "homework")) {
                    return Err(Error::new(StatusCode::BAD_REQUEST));
                }
                let weight = if kind.as_deref() == Some("homework") { None } else { weight };
                if [&title,&subject].iter().any(|v| v.trim().is_empty() || v.chars().count()>200)
                    || weight.is_some_and(|w| !(0.0..=100.0).contains(&w))
                    || date.len()!=10
                    || !tx.query_row("SELECT date(?1,'+0 days') IS ?1 AND ?1>=date('now')",[&date],|r| r.get::<_,bool>(0))? {
                    return Err(Error::new(StatusCode::BAD_REQUEST));
                }
                let revision = next_revision(&tx,&id)?;
                if let Some(item) = item {
                    tx.execute("UPDATE calendar_items SET writer=?2,title=?3,subject=?4,due=?5,kind=coalesce(?9,kind),
                        weight=CASE WHEN coalesce(?9,kind)='homework' THEN NULL ELSE ?6 END,revision=?7,
                        date_revision=CASE WHEN due<>?5 THEN ?7 ELSE date_revision END
                        WHERE id=?8 AND removed=0 AND id IN (SELECT id FROM visible_calendar_items WHERE calendar=?1 AND viewer=?2)",
                        params![id,user.id,title.trim(),subject.trim(),date,weight,revision,item,kind])?
                } else {
                    tx.execute("INSERT INTO calendar_items(calendar,writer,title,subject,due,weight,revision,kind)
                        VALUES (?1,?2,?3,?4,?5,?6,?7,coalesce(?8,'assessment'))",
                        params![id,user.id,title.trim(),subject.trim(),date,weight,revision,kind])?
                }
            }
            Change::Erase { item } if edit => tx.execute(
                "UPDATE calendar_items SET removed=1,title='',subject='',due='',weight=NULL,writer=?2,revision=?4
                 WHERE id=?3 AND removed=0 AND id IN (SELECT id FROM visible_calendar_items WHERE calendar=?1 AND viewer=?2)",
                params![id,user.id,item,next_revision(&tx,&id)?])?,
            _ => return Err(missing()),
        };
        if count==0 { return Err(missing()); }
        tx.commit()?;
        Ok(StatusCode::NO_CONTENT)
    }).await
}

fn next_revision(db: &Connection, id: &str) -> Result<i64> {
    Ok(db.query_row(
        "SELECT coalesce(max(revision),0)+1 FROM calendar_items WHERE calendar=?1",
        [id],
        |r| r.get(0),
    )?)
}

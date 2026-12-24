use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use rusqlite::{TransactionBehavior, params};
use serde::{Deserialize, Serialize};

use crate::{App, Error, Result, auth::User, profile};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Share {
    recipients: Vec<String>,
    title: String,
    subject: String,
    date: String,
    weight: Option<f64>,
}

#[derive(Serialize)]
pub(crate) struct Invitation {
    id: String,
    sender: String,
    title: String,
    subject: String,
    date: String,
    weight: Option<f64>,
}

pub(crate) async fn send(
    State(app): State<App>,
    user: User,
    Json(input): Json<Share>,
) -> Result<StatusCode> {
    if !(1..=50).contains(&input.recipients.len())
        || [&input.subject, &input.title]
            .iter()
            .any(|s| s.trim().is_empty() || s.chars().count() > 200)
        || input.weight.is_some_and(|w| w < 0.0)
        || input.date.len() != 10
    {
        return Err(Error::new(StatusCode::BAD_REQUEST));
    }
    app.db
        .run_write(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let valid: bool = tx.query_row(
                "SELECT date(?1,'+0 days') IS ?1 AND ?1 >= date('now')",
                [&input.date],
                |r| r.get(0),
            )?;
            if !valid {
                return Err(Error::new(StatusCode::BAD_REQUEST));
            }
            tx.execute("DELETE FROM assessment_shares WHERE due < date('now')", [])?;
            for name in input.recipients {
                let count = tx.execute(
                    "INSERT INTO assessment_shares(friendship,recipient,title,subject,due,weight)
                 SELECT f.id,p.user_id,?3,?4,?5,?6 FROM profiles p
                 JOIN friendships f ON min(f.requester,f.addressee)=min(?1,p.user_id)
                    AND max(f.requester,f.addressee)=max(?1,p.user_id)
                 WHERE f.state='accepted' AND p.username_key=?2
                    AND EXISTS (SELECT 1 FROM profiles WHERE user_id=?1)
                 ON CONFLICT(friendship,recipient,title,subject,due) DO UPDATE SET
                    id=CASE WHEN weight IS excluded.weight THEN id ELSE excluded.id END,
                    weight=excluded.weight",
                    params![
                        user.id,
                        profile::key(&name),
                        input.title.trim(),
                        input.subject.trim(),
                        input.date,
                        input.weight
                    ],
                )?;
                if count == 0 {
                    return Err(Error::new(StatusCode::NOT_FOUND));
                }
            }
            tx.commit()?;
            Ok(StatusCode::NO_CONTENT)
        })
        .await
}

pub(crate) async fn list(State(app): State<App>, user: User) -> Result<Json<Vec<Invitation>>> {
    app.db.run(move |db| {
        let mut query = db.prepare_cached(
            "SELECT s.id,p.username,s.title,s.subject,s.due,s.weight FROM assessment_shares s
             JOIN friendships f ON f.id=s.friendship AND f.state='accepted'
             JOIN profiles p ON p.user_id=CASE WHEN f.requester=?1 THEN f.addressee ELSE f.requester END
             WHERE s.recipient=?1 AND ?1 IN (f.requester,f.addressee) AND s.due >= date('now')
             ORDER BY s.due,s.id")?;
        let rows = query.query_map([user.id], |r| Ok(Invitation {
            id:r.get(0)?, sender:r.get(1)?, title:r.get(2)?, subject:r.get(3)?, date:r.get(4)?, weight:r.get(5)?,
        }))?;
        Ok(Json(rows.collect::<rusqlite::Result<_>>()?))
    }).await
}

pub(crate) async fn resolve(
    State(app): State<App>,
    user: User,
    Path(id): Path<String>,
) -> Result<StatusCode> {
    app.db.run_write(move |db| {
        let count = db.execute(
            "DELETE FROM assessment_shares WHERE id=?1 AND recipient=?2 AND due >= date('now')
             AND friendship IN (SELECT id FROM friendships WHERE state='accepted' AND ?2 IN (requester,addressee))",
            params![id,user.id],
        )?;
        if count == 0 { return Err(Error::new(StatusCode::NOT_FOUND)); }
        Ok(StatusCode::NO_CONTENT)
    }).await
}

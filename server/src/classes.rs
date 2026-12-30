use crate::{App, Error, Result, auth::User};
use axum::{Json, extract::State, http::StatusCode};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Course {
    subject: String,
    code: String,
}

fn key(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_uppercase()
}

fn grade(code: &str) -> Option<u8> {
    let digits = code.trim_start_matches("YR").trim_start();
    let end = digits
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(digits.len());
    digits[..end].parse().ok().filter(|n| (1..=12).contains(n))
}

fn year(db: &Connection) -> Result<i64> {
    Ok(db.query_row(
        "SELECT CAST(strftime('%Y','now','+11 hours') AS INTEGER)",
        [],
        |r| r.get(0),
    )?)
}

fn catalog(db: &Connection, student: &str, year: i64) -> Result<BTreeMap<Course, String>> {
    let mut courses = BTreeMap::new();
    let raw: Option<String> = db
        .query_row(
            "SELECT payload FROM user_data WHERE user_id=?1",
            [student],
            |r| r.get(0),
        )
        .optional()?;
    let Some(data) = raw.and_then(|s| serde_json::from_str::<Value>(&s).ok()) else {
        return Ok(courses);
    };
    if data["schoolYear"] != year {
        return Ok(courses);
    }
    let prefix = format!("{year}-");
    for lesson in data["timetable"]["lessons"]
        .as_array()
        .into_iter()
        .flatten()
    {
        if !lesson["dateKey"]
            .as_str()
            .is_some_and(|d| d.starts_with(&prefix))
        {
            continue;
        }
        let label = lesson["subject"].as_str().unwrap_or("").trim();
        let subject = key(label);
        let mut code = key(lesson["classCode"].as_str().unwrap_or(""));
        if subject.is_empty() || subject == "LESSON" || subject.len() > 180 || code.len() > 80 {
            continue;
        }
        if code == subject || matches!(code.as_str(), "-" | "N/A" | "UNKNOWN") {
            code.clear();
        }
        courses.insert(Course { subject, code }, label.to_owned());
    }
    Ok(courses)
}

fn revision(db: &Connection, student: &str) -> Result<Option<String>> {
    Ok(db.query_row(
        "SELECT group_concat(id ORDER BY id) FROM (
            SELECT id FROM class_shares WHERE student=?1
            UNION ALL SELECT friendship FROM class_exclusions WHERE student=?1)",
        [student],
        |r| r.get(0),
    )?)
}

pub(crate) async fn list(State(app): State<App>, user: User) -> Result<Json<Value>> {
    app.db.run(move |db| {
        let tx = db.transaction()?;
        let year = year(&tx)?;
        let mut courses = Vec::new();
        let excluded=tx.prepare("SELECT friendship FROM class_exclusions WHERE student=?1")?
            .query_map([&user.id], |r| r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        for (course, label) in catalog(&tx, &user.id, year)? {
            let id: Option<String> = tx.query_row(
                "SELECT id FROM class_shares WHERE student=? AND year=? AND subject=? AND code=?",
                params![user.id,year,course.subject,course.code], |r| r.get(0)).optional()?;
            courses.push(json!({"course":course,"label":label,"id":id}));
        }
        let mut query = tx.prepare(
            "SELECT p.friendship,p.mine,p.theirs,p.kind,c.mine IS NOT NULL,d.mine IS NOT NULL
             FROM class_pairs p
             LEFT JOIN class_confirmations c USING(friendship,mine,theirs)
             LEFT JOIN class_confirmations d ON d.friendship=p.friendship AND d.mine=p.theirs AND d.theirs=p.mine
             WHERE p.student=?1")?;
        let matches = query.query_map([&user.id], |r| {
            let kind:String=r.get(3)?;
            let confirmed:bool=r.get(4)?;
            let mutual=confirmed && r.get::<_,bool>(5)?;
            Ok(json!({"friendship":r.get::<_,String>(0)?, "mine":r.get::<_,String>(1)?,
                "theirs":r.get::<_,String>(2)?, "kind":if mutual {"same"} else {&kind},"confirmed":confirmed}))
        })?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Json(json!({"year":year,"excluded":excluded,"courses":courses,
            "revision":revision(&tx,&user.id)?,"matches":matches})))
    }).await
}

#[derive(Deserialize)]
pub(crate) struct Sharing {
    year: i64,
    excluded: Vec<String>,
    courses: Vec<Course>,
    revision: Option<String>,
}

pub(crate) async fn share(
    State(app): State<App>,
    user: User,
    Json(input): Json<Sharing>,
) -> Result<StatusCode> {
    app.db.run_write(move |db| {
        let tx=db.transaction()?;
        if input.courses.is_empty() {
            tx.execute("DELETE FROM class_shares WHERE student=?",[&user.id])?;
        } else {
            if input.courses.len()>64 {
                return Err(Error::new(StatusCode::BAD_REQUEST));
            }
            if year(&tx)? != input.year || revision(&tx,&user.id)? != input.revision {
                return Err(Error::new(StatusCode::CONFLICT));
            }
            let available=catalog(&tx,&user.id,input.year)?;
            tx.execute("DELETE FROM class_shares WHERE student=? AND year!=?", params![user.id,input.year])?;
            tx.execute("DELETE FROM class_exclusions WHERE student=? AND friendship NOT IN (SELECT value FROM json_each(?))",
                params![user.id,json!(input.excluded).to_string()])?;
            tx.execute("INSERT OR IGNORE INTO class_exclusions(friendship,student)
                        SELECT id,?1 FROM friendships WHERE state='accepted' AND ?1 IN (requester,addressee)
                        AND id IN (SELECT value FROM json_each(?2))",params![user.id,json!(input.excluded).to_string()])?;
            let mut keep=Vec::new();
            for course in input.courses {
                if !available.contains_key(&course) {
                    return Err(Error::new(StatusCode::CONFLICT));
                }
                tx.execute("INSERT OR IGNORE INTO class_shares(student,grade,year,subject,code) VALUES(?,?,?,?,?)",
                    params![user.id,grade(&course.code),input.year,course.subject,course.code])?;
                let id:String=tx.query_row("SELECT id FROM class_shares WHERE student=? AND subject=? AND code=?",
                    params![user.id,course.subject,course.code],|r|r.get(0))?;
                keep.push(id);
            }
            tx.execute("DELETE FROM class_shares WHERE student=? AND id NOT IN (SELECT value FROM json_each(?))",
                params![user.id,json!(keep).to_string()])?;
        }
        tx.commit()?;
        Ok(StatusCode::NO_CONTENT)
    }).await
}

#[derive(Deserialize)]
pub(crate) struct Confirmation {
    friendship: String,
    mine: String,
    theirs: String,
    confirm: bool,
}

pub(crate) async fn confirm(
    State(app): State<App>,
    user: User,
    Json(input): Json<Confirmation>,
) -> Result<StatusCode> {
    app.db
        .run_write(move |db| {
            let sql = if input.confirm {
                "INSERT OR REPLACE INTO class_confirmations(friendship,mine,theirs)
             SELECT friendship,mine,theirs FROM class_pairs
             WHERE student=?1 AND friendship=?2 AND mine=?3 AND theirs=?4 AND kind='possible'"
            } else {
                "DELETE FROM class_confirmations WHERE friendship=?2 AND mine=?3 AND theirs=?4
             AND mine IN (SELECT id FROM class_shares WHERE student=?1)"
            };
            if db.execute(
                sql,
                params![user.id, input.friendship, input.mine, input.theirs],
            )? == 0
            {
                return Err(Error::new(StatusCode::CONFLICT));
            }
            Ok(StatusCode::NO_CONTENT)
        })
        .await
}

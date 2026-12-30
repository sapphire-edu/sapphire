use std::sync::{
    atomic::{AtomicUsize, Ordering},
    OnceLock,
};

use axum::{
    body::{to_bytes, Body},
    http::{request::Builder, Request},
};
use futures_util::StreamExt;
use jsonwebtoken::{encode, get_current_timestamp, Algorithm, EncodingKey, Header};
use rsa::{
    pkcs8::{EncodePrivateKey, EncodePublicKey, LineEnding},
    RsaPrivateKey,
};
use serde_json::{json, Value};
use tower::ServiceExt;

use super::*;
use crate::api::PRESENCE_TTL_SECONDS;
use crate::limit::{
    Class, AUTHENTICATED_PER_MINUTE, MAX_TRACKED, UNAUTHENTICATED_PER_MINUTE, USER_PER_MINUTE,
};

const ORIGIN: &str = "https://sapphire.example";
const ISSUER: &str = "https://clerk.example";

mod study_tests;
mod class_tests;

fn keys() -> &'static (EncodingKey, String) {
    static KEYS: OnceLock<(EncodingKey, String)> = OnceLock::new();
    KEYS.get_or_init(|| {
        let key = RsaPrivateKey::new(&mut rand::thread_rng(), 2048).unwrap();
        let private = key.to_pkcs8_pem(LineEnding::LF).unwrap();
        (
            EncodingKey::from_rsa_pem(private.as_bytes()).unwrap(),
            key.to_public_key()
                .to_public_key_pem(LineEnding::LF)
                .unwrap(),
        )
    })
}

fn claims(id: &str) -> Value {
    let now = get_current_timestamp();
    json!({"sub": id, "sapphire_id": id, "sid": "session_test", "iss": ISSUER, "azp": ORIGIN,
        "aud": "sapphire-api", "nbf": now-5, "exp": now+120,
        "name": "Student", "email": format!("{id}@example.test"), "email_verified": true})
}

fn token(claims: &Value) -> String {
    let mut header = Header::new(Algorithm::RS256);
    // Clerk includes the original issued-at timestamp as a number in the JWT header.
    header.extras.insert("oiat", get_current_timestamp());
    encode(&header, claims, &keys().0).unwrap()
}

struct TestApp {
    router: Router,
    db: Database,
    path: Option<std::path::PathBuf>,
}

fn scratch(name: &str) -> std::path::PathBuf {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let stem = format!(
        "sapphire-{name}-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    );
    let path = std::env::temp_dir().join(format!("{stem}.sqlite3"));
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{stem}.sqlite3{suffix}"));
    }
    path
}

impl TestApp {
    fn new() -> Self {
        Self::with(Database::in_memory(), None)
    }

    /// A WAL database on disk behind a real connection pool.
    fn pooled(capacity: usize) -> Self {
        let path = scratch("pool");
        Self::with(Database::pooled(&path, capacity), Some(path))
    }

    fn with(db: Database, path: Option<std::path::PathBuf>) -> Self {
        let clerk = Clerk::new(ISSUER.into(), ORIGIN.into(), keys().1.as_bytes()).unwrap();
        let app = App {
            db: db.clone(),
            clerk: Arc::new(clerk),
            changes: broadcast::channel(8).0,
            limiter: Limiter::new(
                UNAUTHENTICATED_PER_MINUTE,
                AUTHENTICATED_PER_MINUTE,
                USER_PER_MINUTE,
            ),
            flags: Flags::default(),
        };
        Self {
            router: router(app, ORIGIN.parse().unwrap()),
            db,
            path,
        }
    }

    async fn send(&self, request: Builder, bearer: &str, data: Value) -> Response {
        let mut request = request;
        if !bearer.is_empty() {
            request = request.header(header::AUTHORIZATION, format!("Bearer {bearer}"));
        }
        let body = if data.is_null() {
            Body::empty()
        } else {
            request = request.header(header::CONTENT_TYPE, "application/json");
            Body::from(data.to_string())
        };
        self.router
            .clone()
            .oneshot(request.body(body).unwrap())
            .await
            .unwrap()
    }

    /// Signs in and sets the profile every social surface needs. Returns the bearer token.
    async fn student(&self, id: &str, username: &str) -> String {
        let token = token(&claims(id));
        let saved = self
            .send(
                Request::put("/me/profile"),
                &token,
                json!({"username": username, "realName": format!("{id} Realname")}),
            )
            .await;
        assert_eq!(saved.status(), StatusCode::OK, "{username}");
        token
    }

    /// Every row of a table, so a test can assert what was (not) stored.
    async fn rows(&self, sql: &'static str, columns: usize) -> Vec<Vec<rusqlite::types::Value>> {
        self.db
            .run(move |db| {
                let mut query = db.prepare(sql)?;
                let rows = query.query_map([], |r| {
                    (0..columns)
                        .map(|index| r.get::<_, rusqlite::types::Value>(index))
                        .collect::<rusqlite::Result<Vec<_>>>()
                })?;
                Ok(rows.collect::<rusqlite::Result<_>>()?)
            })
            .await
            .unwrap()
    }

    async fn get(&self, path: &str, token: &str) -> Value {
        let response = self.send(Request::get(path), token, Value::Null).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers()[header::CACHE_CONTROL],
            "private, no-store"
        );
        serde_json::from_slice(&to_bytes(response.into_body(), 1024 * 1024).await.unwrap()).unwrap()
    }

    /// Moves every presence row `seconds` into the past, as if its heartbeats had stopped.
    async fn age_presence(&self, seconds: i64) {
        let stale = format!("-{seconds} seconds");
        self.db
            .run(move |db| {
                db.execute(
                    "UPDATE presence SET last_seen=strftime('%Y-%m-%dT%H:%M:%fZ','now',?1)",
                    [stale],
                )?;
                Ok(())
            })
            .await
            .unwrap();
    }

    /// How old one presence row is, in milliseconds, by SQLite's clock.
    async fn presence_age_ms(&self, user_id: &str) -> f64 {
        let user_id = user_id.to_owned();
        self.db
            .run(move |db| {
                Ok(db.query_row(
                    "SELECT (julianday('now')-julianday(last_seen))*86400000.0 FROM presence WHERE user_id=?1",
                    [user_id],
                    |r| r.get(0),
                )?)
            })
            .await
            .unwrap()
    }
}

#[tokio::test]
async fn every_response_carries_the_security_headers() {
    let app = TestApp::new();
    let response = app.send(Request::get("/me"), "", Value::Null).await;
    let headers = response.headers();
    assert_eq!(
        headers[HeaderName::from_static("x-content-type-options")],
        "nosniff"
    );
    assert_eq!(
        headers[HeaderName::from_static("referrer-policy")],
        "no-referrer"
    );
    assert_eq!(
        headers[HeaderName::from_static("strict-transport-security")],
        "max-age=31536000"
    );
    assert_eq!(
        headers[HeaderName::from_static("content-security-policy")],
        "default-src 'none'; frame-ancestors 'none'"
    );
    assert_eq!(headers[header::CACHE_CONTROL], "private, no-store");
}

#[tokio::test]
async fn every_route_needs_a_session_and_none_needs_the_old_claim() {
    let app = TestApp::new();
    assert_eq!(
        app.send(Request::get("/me"), "", Value::Null)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    for (key, value) in [
        ("iss", json!("https://other.example")),
        ("azp", json!("https://other.example")),
        ("aud", json!("another-app")),
        ("exp", json!(1)),
        ("nbf", json!(get_current_timestamp() + 300)),
        ("sts", json!("pending")),
        ("sid", Value::Null),
    ] {
        let mut invalid = claims("student");
        invalid[key] = value;
        assert_eq!(
            app.send(Request::get("/me"), &token(&invalid), Value::Null)
                .await
                .status(),
            StatusCode::UNAUTHORIZED,
            "{key}"
        );
    }
    // The Clerk `friend` claim is no longer read: an ordinary signed-in student reaches every
    // route, and the scope inside each read decides what they see.
    let member = app.student("student", "student_one").await;
    assert_eq!(app.get("/me", &member).await["id"], "student");
    assert!(
        app.get("/me", &member).await.get("isFriend").is_none(),
        "the flag is gone from the session shape"
    );
    for (request, body) in [
        (Request::get("/leaderboard"), Value::Null),
        (Request::put("/leaderboard/mark"), mark_input(80.0)),
        (Request::get("/leaderboard/mark"), Value::Null),
        (Request::delete("/leaderboard/mark"), Value::Null),
        (Request::get("/presence"), Value::Null),
        (Request::put("/presence"), Value::Null),
        (Request::get("/schedules"), Value::Null),
        (Request::get("/friends"), Value::Null),
    ] {
        let status = app.send(request, &member, body).await.status();
        assert!(
            status != StatusCode::FORBIDDEN && status != StatusCode::UNAUTHORIZED,
            "{status}"
        );
    }
    let events = app
        .send(Request::get("/events"), &member, Value::Null)
        .await;
    assert_eq!(events.status(), StatusCode::OK);
    assert_eq!(events.headers()[header::CONTENT_TYPE], "text/event-stream");
    // An account with no username still reads its own (empty) board but cannot publish a mark.
    let unnamed = token(&claims("unnamed"));
    assert_eq!(
        app.send(
            Request::put("/leaderboard/mine"),
            &unnamed,
            mark_input(70.0)
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(app.get("/leaderboard", &unnamed).await, json!([]));
}

#[tokio::test]
async fn restored_gradebook_binds_once_to_the_imported_external_id() {
    let app = TestApp::new();
    app.db.run(|db| {
        db.execute_batch("INSERT INTO users(id,email,name,email_verified,enabled,created_at) VALUES
            ('old','student@example.test','Old',1,1,'2026-01-01'), ('blocked','off@example.test','',1,0,'2026-01-01');
            INSERT INTO user_data VALUES ('old','Old','{\"subjects\":[]}', '2026-01-02');")?;
        Ok(())
    }).await.unwrap();
    let mut user = claims("user_new");
    user["email"] = json!("STUDENT@example.test");
    assert_eq!(
        app.send(Request::get("/me"), &token(&user), Value::Null)
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    user["sapphire_id"] = json!("old");
    let owner = token(&user);
    assert_eq!(app.get("/me", &owner).await["id"], "old");
    assert_eq!(
        app.get("/me/data", &owner).await["payload"],
        "{\"subjects\":[]}"
    );
    let updated = json!({"userName": "Preferred", "payload": "{\"subjects\":[{\"id\":1}]}"});
    assert_eq!(
        app.send(Request::put("/me/data"), &owner, updated.clone())
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    let other = token(&claims("another"));
    assert_eq!(
        app.send(Request::get("/me/data"), &other, Value::Null)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    app.send(Request::delete("/me/data"), &other, Value::Null)
        .await;
    assert_eq!(
        app.get("/me/data", &owner).await["payload"],
        updated["payload"]
    );
    user["sub"] = json!("user_other");
    for id in ["old", "blocked", "unimported"] {
        user["sapphire_id"] = json!(id);
        assert_eq!(
            app.send(Request::get("/me"), &token(&user), Value::Null)
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
    }
    app.send(Request::delete("/me/data"), &owner, Value::Null)
        .await;
    assert_eq!(
        app.send(Request::get("/me/data"), &owner, Value::Null)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn shared_marks_keep_their_id_and_owner_across_retries_and_paging() {
    let app = TestApp::new();
    let owner = app.student("one", "student_one").await;
    let other = app.student("two", "student_two").await;
    app.befriend(&owner, "student_one", &other, "student_two")
        .await;
    let fields = json!({"subjectName":"Maths", "assessmentName":"Exam",
        "score":84, "total":100, "percent":84, "weight":null});
    for id in ["saved", "saved", "another"] {
        assert_eq!(
            app.send(
                Request::put(format!("/leaderboard/{id}")),
                &owner,
                fields.clone()
            )
            .await
            .status(),
            StatusCode::NO_CONTENT
        );
    }
    let mark = app.get("/leaderboard/saved", &other).await;
    assert_eq!(
        (&mark["id"], &mark["username"]),
        (&json!("saved"), &json!("student_one"))
    );
    assert_eq!(
        app.get("/leaderboard?limit=1", &owner).await[0]["id"],
        "another"
    );
    assert_eq!(
        app.get("/leaderboard?cursor=another&limit=1", &owner).await,
        json!([mark])
    );
    let path = "/leaderboard/saved";
    assert_eq!(
        app.send(Request::put(path), &other, fields.clone())
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        app.send(Request::delete(path), &other, Value::Null)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        app.send(
            Request::put(path).header(header::IF_MATCH, "*"),
            &owner,
            fields.clone()
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        app.send(Request::delete(path), &owner, Value::Null)
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        app.send(
            Request::put(path).header(header::IF_MATCH, "*"),
            &owner,
            fields
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn leaderboard_and_presence_notify_streams() {
    let app = TestApp::new();
    let member = token(&claims("friend"));
    let stream = app
        .send(Request::get("/events"), &member, Value::Null)
        .await;
    assert_eq!(stream.headers()[header::CONTENT_TYPE], "text/event-stream");
    assert_eq!(
        stream.headers()[header::CACHE_CONTROL],
        "private, no-store, no-transform"
    );
    let mut events = stream.into_body().into_data_stream();
    assert_eq!(
        events.next().await.unwrap().unwrap().as_ref(),
        b"data: refresh\n\n"
    );
    let writer = app.student("other-friend", "other_friend").await;
    let mark = json!({"subjectName":"Math","assessmentName":"Average","score":85,"total":100,"percent":85});
    for (request, payload, expected) in [
        (Request::put("/presence"), Value::Null, "data: presence\n\n"),
        (
            Request::put("/leaderboard/live"),
            mark,
            "data: leaderboard\n\n",
        ),
        (
            Request::delete("/leaderboard/live"),
            Value::Null,
            "data: leaderboard\n\n",
        ),
    ] {
        assert_eq!(
            app.send(request, &writer, payload).await.status(),
            StatusCode::NO_CONTENT
        );
        let message = tokio::time::timeout(Duration::from_secs(2), events.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(message.as_ref(), expected.as_bytes());
    }
    let list = app.get("/presence", &writer).await;
    assert_eq!(list[0]["username"], "other_friend");
    assert!(list[0]["lastSeen"].as_str().unwrap().ends_with('Z'));
}

#[tokio::test]
async fn a_reconnecting_client_keeps_the_fresh_row_it_just_wrote() {
    let app = TestApp::new();
    let student = app.student("reconnect", "reconnector").await;
    app.send(Request::put("/presence"), &student, Value::Null)
        .await;
    // The tab sleeps past the window, then beats again on waking: the upsert rewrites last_seen,
    // so the sweep leaves the row it just refreshed alone.
    app.age_presence(PRESENCE_TTL_SECONDS * 2).await;
    assert_eq!(
        app.send(Request::put("/presence"), &student, Value::Null)
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(api::prune_presence(&app.db).await.unwrap(), 0);
    let list = app.get("/presence", &student).await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert!(
        app.presence_age_ms("reconnect").await < 5_000.0,
        "a reconnect must leave a heartbeat-fresh row"
    );
}

#[tokio::test]
async fn a_row_past_the_window_is_removed_and_a_fresh_one_stays() {
    let app = TestApp::pooled(1);
    let stale = app.student("stale", "stale_one").await;
    let fresh = app.student("fresh", "fresh_one").await;
    for user in [&stale, &fresh] {
        app.send(Request::put("/presence"), user, Value::Null).await;
    }
    // Both rows were written together; only "fresh" beats again, so only "stale" expires.
    app.age_presence(PRESENCE_TTL_SECONDS + 1).await;
    app.send(Request::put("/presence"), &fresh, Value::Null)
        .await;
    assert_eq!(api::prune_presence(&app.db).await.unwrap(), 1);
    let list = app.get("/presence", &fresh).await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["username"], "fresh_one");
    // The sweep's cutoff is compared against the indexed column, so its cost stays flat.
    let indexed: i64 = app
        .db
        .run(|db| {
            Ok(db.query_row(
                "SELECT count(*) FROM pragma_index_list('presence') WHERE name='presence_last_seen'",
                [],
                |r| r.get(0),
            )?)
        })
        .await
        .unwrap();
    assert_eq!(indexed, 1);
}

#[tokio::test]
async fn the_clients_60s_offline_threshold_still_holds() {
    // js/presence.js reads a row as offline at PRESENCE_ONLINE_MS = 60 s, off a 25 s heartbeat.
    // A row the app calls offline must still be served, and the window must sit well past it.
    const CLIENT_OFFLINE_MS: f64 = 60_000.0;
    assert!(
        (PRESENCE_TTL_SECONDS as f64) * 1000.0 > CLIENT_OFFLINE_MS * 4.0,
        "the sweep window must leave the offline threshold far behind"
    );
    let app = TestApp::new();
    let student = app.student("lapsed", "lapsed_one").await;
    app.send(Request::put("/presence"), &student, Value::Null)
        .await;
    app.age_presence(61).await;
    let list = app.get("/presence", &student).await;
    assert_eq!(list[0]["username"], "lapsed_one");
    let age = app.presence_age_ms("lapsed").await;
    assert!(age >= CLIENT_OFFLINE_MS, "the row must read offline: {age}");
    // Offline in the UI, and still there: the leaderboard keeps saying when they were last seen
    // until the row is old enough to prune.
    assert_eq!(api::prune_presence(&app.db).await.unwrap(), 0);
}

#[tokio::test]
async fn schedules_are_newest_first_and_read_only() {
    let app = TestApp::new();
    let member = token(&claims("friend"));
    app.db.run(|db| {
        db.execute_batch("INSERT INTO schedules VALUES ('a','Term 1',NULL,'{}','2026-01-01'),('b','Term 2','New','{}','2026-04-01');")?;
        Ok(())
    }).await.unwrap();
    assert_eq!(
        app.get("/schedules?limit=1", &member).await,
        json!([{"id":"b","title":"Term 2","description":"New","data":"{}"}])
    );
    assert_eq!(
        app.send(Request::put("/schedules"), &member, json!({}))
            .await
            .status(),
        StatusCode::METHOD_NOT_ALLOWED
    );
}

const CLIENT: &str = "cf-connecting-ip";

fn from(ip: &'static str) -> Builder {
    Request::get("/me").header(CLIENT, ip)
}

#[tokio::test]
async fn rate_buckets_refill_by_time_and_stay_bounded() {
    let limiter = Limiter::new(
        UNAUTHENTICATED_PER_MINUTE,
        AUTHENTICATED_PER_MINUTE,
        USER_PER_MINUTE,
    );
    let ip = "203.0.113.7".parse().unwrap();
    let start = std::time::Instant::now();
    for _ in 0..30 {
        assert_eq!(limiter.check(ip, Class::Unauthenticated, start), None);
    }
    let retry = limiter.check(ip, Class::Unauthenticated, start).unwrap();
    assert!(
        retry > Duration::from_millis(900) && retry <= Duration::from_secs(1),
        "{retry:?}"
    );
    // One token per second, so three seconds buys three requests rather than a fresh burst.
    let later = start + Duration::from_secs(3);
    for _ in 0..3 {
        assert_eq!(limiter.check(ip, Class::Unauthenticated, later), None);
    }
    assert!(limiter.check(ip, Class::Unauthenticated, later).is_some());
    // Addresses are independent, and so are the two classes.
    assert_eq!(
        limiter.check(
            "198.51.100.9".parse().unwrap(),
            Class::Unauthenticated,
            later
        ),
        None
    );
    assert_eq!(limiter.check(ip, Class::Authenticated, later), None);
    // A rate low enough to leave a bucket under one token still admits a request.
    let slow = Limiter::new(2.0, 2.0, 2.0);
    assert_eq!(slow.check(ip, Class::Unauthenticated, start), None);
    // An address flood is capped instead of growing the map without limit.
    for index in 0..(MAX_TRACKED as u32 + 500) {
        let ip = std::net::Ipv4Addr::from(index | 0x0a00_0000).into();
        limiter.check(ip, Class::Unauthenticated, later);
    }
    assert!(limiter.tracked() <= MAX_TRACKED, "{}", limiter.tracked());
}

#[tokio::test]
async fn unauthenticated_flood_is_throttled_but_students_and_preflights_are_not() {
    let app = TestApp::new();
    for _ in 0..30 {
        assert_eq!(
            app.send(from("203.0.113.7"), "", Value::Null)
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
    }
    let response = app.send(from("203.0.113.7"), "", Value::Null).await;
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        response.headers()[header::CACHE_CONTROL],
        "private, no-store"
    );
    let retry: u64 = response.headers()[header::RETRY_AFTER]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((1..=2).contains(&retry), "{retry}");
    // A neighbour on another address is untouched.
    assert_eq!(
        app.send(from("198.51.100.9"), "", Value::Null)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    // A signed-in student behind the throttled address has their own generous bucket.
    let student = token(&claims("student"));
    for _ in 0..40 {
        assert_eq!(app.get("/me", &student).await["id"], "student");
    }
    // Preflights carry no work, so an exhausted address still gets its CORS answer.
    for _ in 0..31 {
        app.send(from("198.51.100.20"), "", Value::Null).await;
    }
    let preflight = Request::builder()
        .method(Method::OPTIONS)
        .uri("/me/data")
        .header(CLIENT, "198.51.100.20")
        .header(header::ORIGIN, ORIGIN)
        .header(header::ACCESS_CONTROL_REQUEST_METHOD, "PUT");
    assert_eq!(
        app.send(preflight, "", Value::Null).await.status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn a_classroom_of_thirty_stays_inside_the_authenticated_policy() {
    // js/presence.js: every client sends a heartbeat every 25 s, each heartbeat is broadcast, and
    // every subscribed client refetches the whole presence list. Thirty students on one school
    // address are 30 heartbeats plus 900 refetches per 25 s, about 37 requests a second.
    let limiter = Limiter::new(
        UNAUTHENTICATED_PER_MINUTE,
        AUTHENTICATED_PER_MINUTE,
        USER_PER_MINUTE,
    );
    let address = "203.0.113.10".parse().unwrap();
    let students: Vec<String> = (0..30).map(|index| format!("student-{index}")).collect();
    let window = Duration::from_secs(25);
    let events = 30 * 31;
    let step = window.as_secs_f64() / events as f64;
    let start = std::time::Instant::now();
    let mut limited = 0;
    for round in 0..6 {
        for index in 0..events {
            let now = start + Duration::from_secs_f64(round as f64 * 25.0 + index as f64 * step);
            let student = &students[index % students.len()];
            limited += limiter.check(address, Class::Authenticated, now).is_some() as usize;
            limited += limiter.check_user(student, now).is_some() as usize;
        }
    }
    assert_eq!(limited, 0);
}

#[tokio::test]
async fn the_ceiling_covers_a_second_presence_page_at_a_stated_friend_count() {
    // 20 devices behind one address and 120 heartbeating users: listAll pages at 100, so every
    // broadcast costs each client two requests. 20 x 120 x 2 / 25 = 192 requests a second, inside
    // the 200/s ceiling, and each of the 20 accounts sits at 9.6/s, inside the 10/s account rate.
    let limiter = Limiter::new(
        UNAUTHENTICATED_PER_MINUTE,
        AUTHENTICATED_PER_MINUTE,
        USER_PER_MINUTE,
    );
    let address = "203.0.113.12".parse().unwrap();
    let devices = 20;
    let per_second = devices as f64 * 120.0 * 2.0 / 25.0;
    let start = std::time::Instant::now();
    let (mut issued, mut limited) = (0usize, 0usize);
    for tick in 0..600 {
        let now = start + Duration::from_millis(tick * 100);
        let due = ((tick + 1) as f64 * per_second / 10.0) as usize - issued;
        for _ in 0..due {
            let account = format!("student-{}", issued % devices);
            limited += limiter.check(address, Class::Authenticated, now).is_some() as usize;
            limited += limiter.check_user(&account, now).is_some() as usize;
            issued += 1;
        }
    }
    assert!(issued > 11_000, "{issued}");
    assert_eq!(limited, 0);
}

#[tokio::test]
async fn one_account_cannot_spend_a_classrooms_allowance() {
    let limiter = Limiter::new(
        UNAUTHENTICATED_PER_MINUTE,
        AUTHENTICATED_PER_MINUTE,
        USER_PER_MINUTE,
    );
    let address = "203.0.113.11".parse().unwrap();
    let now = std::time::Instant::now();
    let mut served = 0;
    for second in 0..120 {
        let at = now + Duration::from_secs(second);
        for _ in 0..60 {
            // The address ceiling is generous; the account bucket is what bites.
            assert_eq!(limiter.check(address, Class::Authenticated, at), None);
            served += limiter.check_user("one-account", at).is_none() as usize;
        }
    }
    // 600 per minute plus the 30-second burst: two minutes buy about 1,500 requests, not 7,200.
    assert!((1_400..=1_550).contains(&served), "{served}");
}

#[tokio::test]
async fn an_unverified_bearer_token_does_not_buy_the_signed_in_ceiling() {
    let app = TestApp::new();
    for _ in 0..crate::limit::UNVERIFIED_PER_MINUTE as usize / 2 {
        assert_eq!(
            app.send(from("203.0.113.30"), "not-a-token", Value::Null)
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
    }
    let response = app
        .send(from("203.0.113.30"), "not-a-token", Value::Null)
        .await;
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        response.headers()[header::CACHE_CONTROL],
        "private, no-store"
    );
    assert!(response.headers().contains_key(header::RETRY_AFTER));
}

impl Drop for TestApp {
    fn drop(&mut self) {
        if let Some(path) = &self.path {
            let stem = path
                .to_string_lossy()
                .trim_end_matches(".sqlite3")
                .to_string();
            for suffix in ["", "-wal", "-shm"] {
                let _ = std::fs::remove_file(format!("{stem}.sqlite3{suffix}"));
            }
        }
    }
}

fn mark_input(percent: f64) -> Value {
    json!({"subjectName":"Maths", "assessmentName":"Exam", "score":percent, "total":100,
        "percent":percent, "weight":10})
}

fn large_payload(assessments: usize) -> String {
    let items: Vec<String> = (0..assessments)
        .map(|index| format!(r#"{{"id":"a{index}","name":"Assessment {index}","score":8{index:02},"total":100,"date":"2026-03-0{}"}}"#, index % 9 + 1))
        .collect();
    format!(
        r#"{{"subjects":[{{"id":"s1","name":"Maths","assessments":[{}]}}],"timetable":{{"lessons":[]}}}}"#,
        items.join(",")
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pooled_connections_take_concurrent_writes_without_losing_upserts() {
    let app = TestApp::pooled(4);
    let owner = app.student("writer", "the_writer").await;
    let responses = futures_util::future::join_all((0..64).map(|index| {
        app.send(
            Request::put(format!("/leaderboard/mark{index:02}")),
            &owner,
            mark_input(index as f64),
        )
    }))
    .await;
    assert!(
        responses
            .iter()
            .all(|response| response.status() == StatusCode::NO_CONTENT),
        "{:?}",
        responses.iter().map(|r| r.status()).collect::<Vec<_>>()
    );

    let beacons: Vec<String> = (0..40)
        .map(|index| token(&claims(&format!("beat{index:02}"))))
        .collect();
    let presences = futures_util::future::join_all(
        beacons
            .iter()
            .map(|user| app.send(Request::put("/presence"), user, Value::Null)),
    )
    .await;
    assert!(
        presences
            .iter()
            .all(|response| response.status() == StatusCode::NO_CONTENT),
        "{:?}",
        presences.iter().map(|r| r.status()).collect::<Vec<_>>()
    );

    let counts = app
        .db
        .run(|db| {
            Ok((
                db.query_row("SELECT count(*) FROM leaderboard", [], |r| {
                    r.get::<_, i64>(0)
                })?,
                db.query_row("SELECT count(*) FROM presence", [], |r| r.get::<_, i64>(0))?,
            ))
        })
        .await
        .unwrap();
    assert_eq!(counts, (64, 40));
    let mark = app.get("/leaderboard/mark63", &owner).await;
    assert_eq!(
        (&mark["percent"], &mark["username"]),
        (&json!(63.0), &json!("the_writer"))
    );
    assert_eq!(
        app.get("/leaderboard/mark07?limit=1", &owner).await["percent"],
        7.0
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_saves_of_one_gradebook_keep_a_single_intact_row() {
    let app = TestApp::pooled(4);
    let owner = token(&claims("saver"));
    let payloads: Vec<String> = (0..24).map(|index| large_payload(4 + index)).collect();
    let responses = futures_util::future::join_all(payloads.iter().map(|payload| {
        app.send(
            Request::put("/me/data"),
            &owner,
            json!({"userName": "Saver", "payload": payload}),
        )
    }))
    .await;
    assert!(responses
        .iter()
        .all(|response| response.status() == StatusCode::NO_CONTENT));
    let stored = app.get("/me/data", &owner).await;
    let payload = stored["payload"].as_str().unwrap();
    assert!(payloads.iter().any(|candidate| candidate == payload));
    let rows: i64 = app
        .db
        .run(|db| Ok(db.query_row("SELECT count(*) FROM user_data", [], |r| r.get(0))?))
        .await
        .unwrap();
    assert_eq!(rows, 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pooled_reads_answer_identically_under_contention() {
    let app = TestApp::pooled(2);
    let owner = token(&claims("reader"));
    app.db.run(|db| {
        db.execute("INSERT INTO users (id,clerk_id,email,name,email_verified,enabled,created_at)
            VALUES ('reader','reader','reader@example.test','Student',1,1,'2026-01-01')", [])?;
        db.execute("INSERT INTO profiles (user_id,username,username_key,real_name,created_at,updated_at)
            VALUES ('reader','reader_one','reader_one','Student','2026-01-01','2026-01-01')", [])?;
        for index in 0..8 {
            db.execute(
                "INSERT INTO leaderboard (id,user_id,user_name,subject_name,assessment_name,score,total,percent,weight,updated_at)
                 VALUES (?1,'reader','Student','Maths','Exam',80,100,80,NULL,'2026-01-01')",
                [format!("row{index:02}")],
            )?;
        }
        Ok(())
    }).await.unwrap();
    let responses = futures_util::future::join_all(
        (0..32).map(|_| app.send(Request::get("/leaderboard?limit=8"), &owner, Value::Null)),
    )
    .await;
    let mut bodies = Vec::new();
    for response in responses {
        assert_eq!(response.status(), StatusCode::OK);
        bodies.push(to_bytes(response.into_body(), 1024 * 1024).await.unwrap());
    }
    assert!(bodies.windows(2).all(|pair| pair[0] == pair[1]));
    assert_eq!(
        serde_json::from_slice::<Value>(&bodies[0])
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        8
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_200_kb_gradebook_round_trips_through_the_pool() {
    let app = TestApp::pooled(2);
    let owner = token(&claims("heavy"));
    let payload = large_payload(2400);
    assert!(payload.len() > 200_000, "{}", payload.len());
    assert_eq!(
        app.send(
            Request::put("/me/data"),
            &owner,
            json!({"userName": "Heavy", "payload": payload})
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    let stored = app.get("/me/data", &owner).await;
    assert_eq!(stored["payload"].as_str().unwrap().len(), payload.len());
    assert_eq!(stored["payload"], payload);
}

#[tokio::test]
async fn compression_touches_large_json_only() {
    let app = TestApp::new();
    let owner = token(&claims("zipper"));
    app.send(
        Request::put("/me/data"),
        &owner,
        json!({"userName": "Zip", "payload": large_payload(60)}),
    )
    .await;
    let compressed = app
        .send(
            Request::get("/me/data").header(header::ACCEPT_ENCODING, "gzip"),
            &owner,
            Value::Null,
        )
        .await;
    assert_eq!(compressed.status(), StatusCode::OK);
    assert_eq!(compressed.headers()[header::CONTENT_ENCODING], "gzip");
    let body = to_bytes(compressed.into_body(), 1024 * 1024).await.unwrap();
    assert!(body.len() < 8 * 1024, "{}", body.len());

    let small = app
        .send(
            Request::get("/leaderboard").header(header::ACCEPT_ENCODING, "gzip, br"),
            &owner,
            Value::Null,
        )
        .await;
    assert_eq!(small.status(), StatusCode::OK);
    assert!(small.headers().get(header::CONTENT_ENCODING).is_none());

    let events = app
        .send(
            Request::get("/events").header(header::ACCEPT_ENCODING, "gzip, br"),
            &owner,
            Value::Null,
        )
        .await;
    assert_eq!(events.headers()[header::CONTENT_TYPE], "text/event-stream");
    assert!(events.headers().get(header::CONTENT_ENCODING).is_none());
}

#[tokio::test]
async fn the_storage_contract_the_admin_snapshot_reads_is_unchanged() {
    let app = TestApp::pooled(1);
    let owner = token(&claims("contract"));
    app.send(
        Request::put("/me/data"),
        &owner,
        json!({"userName": "Contract", "payload": large_payload(2)}),
    )
    .await;
    app.send(
        Request::put("/leaderboard/contract"),
        &owner,
        mark_input(91.0),
    )
    .await;
    app.send(Request::put("/presence"), &owner, Value::Null)
        .await;
    let report = app
        .db
        .run(|db| {
            let columns = |table: &str| -> rusqlite::Result<Vec<String>> {
                let mut query = db.prepare(&format!(
                    "SELECT name FROM pragma_table_info('{table}') ORDER BY cid"
                ))?;
                query.query_map([], |r| r.get(0))?.collect()
            };
            let mut tables = std::collections::BTreeMap::new();
            for table in ["users", "user_data", "leaderboard", "presence", "schedules"] {
                tables.insert(table.to_string(), columns(table)?);
            }
            let payload_type: String = db.query_row(
                "SELECT json_type(payload) FROM user_data WHERE user_id='contract'",
                [],
                |r| r.get(0),
            )?;
            let indexes: Vec<String> = db
                .prepare("SELECT name FROM pragma_index_list('leaderboard')")?
                .query_map([], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            let user_index: i64 = db.query_row(
                "SELECT count(*) FROM pragma_index_list('users') WHERE name='users_email'",
                [],
                |r| r.get(0),
            )?;
            Ok((tables, payload_type, indexes, user_index))
        })
        .await
        .unwrap();
    assert_eq!(
        report.0["user_data"],
        ["user_id", "user_name", "payload", "updated_at"]
    );
    assert_eq!(report.0["presence"], ["user_id", "user_name", "last_seen"]);
    assert_eq!(report.0["users"][..2], ["id", "clerk_id"]);
    assert_eq!(report.1, "object");
    assert!(report.2.contains(&"leaderboard_user".to_string()));
    assert_eq!(report.3, 1);
}

#[tokio::test]
async fn a_profile_is_optional_until_it_is_set_and_then_read_back() {
    let app = TestApp::new();
    let student = token(&claims("newcomer"));
    // Every signed-in student can reach their profile; it is not a friends feature.
    assert_eq!(
        app.get("/me/profile", &student).await,
        json!({"username": null, "realName": null, "changesRemaining": 3, "canChangeAt": null})
    );
    assert_eq!(
        app.send(
            Request::put("/me/profile"),
            &student,
            json!({"username": "newcomer"})
        )
        .await
        .status(),
        StatusCode::BAD_REQUEST,
        "sign-up always asks for a real name, so a profile without one is rejected"
    );
    let saved = app
        .send(
            Request::put("/me/profile"),
            &student,
            json!({"username": "newcomer", "realName": "  New   Comer "}),
        )
        .await;
    assert_eq!(saved.status(), StatusCode::OK);
    assert_eq!(
        app.get("/me/profile", &student).await,
        json!({"username": "newcomer", "realName": "New Comer", "changesRemaining": 3, "canChangeAt": null})
    );
    // Unauthenticated is still a 401, on both verbs.
    for request in [Request::get("/me/profile"), Request::put("/me/profile")] {
        assert_eq!(
            app.send(request, "", json!({"username": "someone"}))
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
    }
    assert_eq!(app.get("/me", &student).await["id"], "newcomer");
}

#[tokio::test]
async fn usernames_are_unique_case_insensitively_and_checked_against_the_rules() {
    let app = TestApp::new();
    for (index, candidate) in [
        "",
        "ab",
        "abcdefghijklmnopqrstu",
        "1abc",
        "ab-c",
        "ab c",
        "ab.c",
        "admin",
        "staff_sam",
        "sam_staff",
        "sapphire_ed",
        "neonxsl",
        "big_fuck",
        "Jöhn",
        "_alice",
    ]
    .into_iter()
    .enumerate()
    {
        let token = token(&claims(&format!("rules{index}")));
        assert_eq!(
            app.send(
                Request::put("/me/profile"),
                &token,
                json!({"username": candidate, "realName": "Rule Tester"})
            )
            .await
            .status(),
            StatusCode::BAD_REQUEST,
            "{candidate:?}"
        );
    }
    for (index, candidate) in [
        "abc",
        "a_bc",
        "Alice",
        "student_2026",
        "abcdefghijklmnopqrst",
    ]
    .into_iter()
    .enumerate()
    {
        let token = token(&claims(&format!("valid{index}")));
        let saved = app
            .send(
                Request::put("/me/profile"),
                &token,
                json!({"username": candidate, "realName": "Valid Tester"}),
            )
            .await;
        assert_eq!(saved.status(), StatusCode::OK, "{candidate:?}");
        assert_eq!(
            app.get("/me/profile", &token).await["username"],
            candidate,
            "the case the student typed is kept"
        );
    }
    // Case-insensitive uniqueness: a different account cannot take "ALICE".
    let rival = token(&claims("rival"));
    assert_eq!(
        app.send(
            Request::put("/me/profile"),
            &rival,
            json!({"username": "ALICE", "realName": "Rival"})
        )
        .await
        .status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        app.send(
            Request::put("/me/profile"),
            &rival,
            json!({"username": "alice_2", "realName": "Rival"})
        )
        .await
        .status(),
        StatusCode::OK
    );
    // Rewriting your own username in another case is not a collision with yourself.
    let owner = token(&claims("valid2"));
    assert_eq!(
        app.send(
            Request::put("/me/profile"),
            &owner,
            json!({"username": "ALICE", "realName": "Valid Tester"})
        )
        .await
        .status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn a_case_only_username_change_is_stored_without_charging_a_change() {
    let app = TestApp::new();
    let student = token(&claims("case_fixer"));
    assert_eq!(
        app.send(
            Request::put("/me/profile"),
            &student,
            json!({"username": "quiet_case", "realName": "Case Tester"})
        )
        .await
        .status(),
        StatusCode::OK
    );
    // Correcting the capitalisation must not depend on a name riding along: the spelling the
    // student typed is the one stored.
    assert_eq!(
        app.send(
            Request::put("/me/profile"),
            &student,
            json!({"username": "Quiet_Case"})
        )
        .await
        .status(),
        StatusCode::OK
    );
    let profile = app.get("/me/profile", &student).await;
    assert_eq!(profile["username"], "Quiet_Case");
    assert_eq!(profile["realName"], "Case Tester");
    assert_eq!(
        profile["changesRemaining"], 3,
        "a case-only rewrite is not a change and takes nothing off the daily limit"
    );
}

#[tokio::test]
async fn a_username_can_be_changed_but_the_days_limit_stops_churn() {
    let app = TestApp::new();
    let student = token(&claims("renamer"));
    let set = |username: &'static str| {
        app.send(
            Request::put("/me/profile"),
            &student,
            json!({"username": username, "realName": "Renamer"}),
        )
    };
    assert_eq!(set("first_name").await.status(), StatusCode::OK);
    assert_eq!(set("second_name").await.status(), StatusCode::OK);
    assert_eq!(set("third_name").await.status(), StatusCode::OK);
    assert_eq!(set("fourth_name").await.status(), StatusCode::OK);
    assert_eq!(
        app.get("/me/profile", &student).await["changesRemaining"],
        0
    );
    let blocked = set("fifth_name").await;
    assert_eq!(blocked.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        blocked.headers()[header::CACHE_CONTROL],
        "private, no-store"
    );
    let retry: u64 = blocked.headers()[header::RETRY_AFTER]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!(
        (86_000..=86_400).contains(&retry),
        "a change waits out the rolling day: {retry}"
    );
    let profile = app.get("/me/profile", &student).await;
    assert_eq!(profile["username"], "fourth_name");
    assert!(profile["canChangeAt"].as_str().unwrap().ends_with('Z'));
    // A case-only rewrite is the same name, so it is free and does not spend the window.
    assert_eq!(set("FOURTH_NAME").await.status(), StatusCode::OK);
    assert_eq!(
        app.get("/me/profile", &student).await["changesRemaining"],
        0
    );
    // The limit is per account: a classmate can still choose one.
    let other = token(&claims("other_renamer"));
    assert_eq!(
        app.send(
            Request::put("/me/profile"),
            &other,
            json!({"username": "fifth_name", "realName": "Other"})
        )
        .await
        .status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn a_real_name_reaches_accepted_friends_and_nobody_else() {
    let app = TestApp::new();
    let owner = app.student("named", "quiet_panda").await;
    let friend = app.student("viewer", "viewer_one").await;
    let stranger = app.student("stranger", "stranger_one").await;
    app.befriend(&owner, "quiet_panda", &friend, "viewer_one")
        .await;
    // The owner's real name is "named Realname", from the sign-up step.
    assert_eq!(
        app.get("/me/profile", &owner).await["realName"],
        "named Realname"
    );
    app.send(
        Request::put("/leaderboard/shared"),
        &owner,
        mark_input(91.0),
    )
    .await;
    app.send(Request::put("/presence"), &owner, Value::Null)
        .await;

    // The name is what a friend reads, with the username beside it on the same row.
    for path in ["/leaderboard", "/leaderboard/shared", "/presence"] {
        let body = app.get(path, &friend).await.to_string();
        assert!(body.contains("named Realname"), "{path} hid the name");
        assert!(body.contains("quiet_panda"), "{path} hid the username");
        assert!(!body.contains("named@example.test"), "{path} leaked email");
    }
    let mark = app.get("/leaderboard/shared", &friend).await;
    assert_eq!(mark["name"], "named Realname");
    assert_eq!(mark["username"], "quiet_panda");
    assert!(
        mark.get("userId").is_none(),
        "no account id on a social read"
    );

    // A non-friend gets neither the row nor the name, on either surface.
    for path in ["/leaderboard", "/presence"] {
        let body = app.get(path, &stranger).await.to_string();
        assert!(!body.contains("Realname"), "{path} leaked a real name");
        assert!(!body.contains("quiet_panda"), "{path} leaked the row");
    }
    assert_eq!(
        app.send(Request::get("/leaderboard/shared"), &stranger, Value::Null)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );

    // The popup's entry point, and the rest of the read, still need a session.
    for path in ["/leaderboard", "/leaderboard/shared", "/presence"] {
        assert_eq!(
            app.send(Request::get(path), "", Value::Null).await.status(),
            StatusCode::UNAUTHORIZED,
            "{path} served a signed-out caller"
        );
    }

    // The stored copy keeps the name the gradebook wrote: only the read path changed.
    assert_eq!(
        app.rows("SELECT user_name FROM leaderboard", 1).await.len(),
        1
    );
}

#[tokio::test]
async fn a_profile_without_a_real_name_falls_back_to_the_username() {
    let app = TestApp::new();
    let owner = app.student("quiet_panda", "quiet_panda").await;
    app.send(
        Request::put("/leaderboard/shared"),
        &owner,
        mark_input(88.0),
    )
    .await;
    app.send(Request::put("/presence"), &owner, Value::Null)
        .await;
    // A record written without a name on it, as an older account would be.
    app.db
        .run(|db| {
            db.execute(
                "UPDATE profiles SET real_name='' WHERE user_id='quiet_panda'",
                [],
            )?;
            Ok(())
        })
        .await
        .unwrap();

    let mark = app.get("/leaderboard/shared", &owner).await;
    assert_eq!(mark["name"], "quiet_panda");
    assert_eq!(mark["username"], "quiet_panda");
    let presence = app.get("/presence", &owner).await;
    assert_eq!(presence[0]["name"], "quiet_panda");
    assert_eq!(presence[0]["username"], "quiet_panda");
}
#[tokio::test]
async fn an_account_without_a_username_is_not_on_the_leaderboard() {
    let app = TestApp::new();
    let quiet = token(&claims("quiet"));
    let viewer = app.student("viewer", "viewer_two").await;
    // Nothing to publish under, so the write is refused and the board is empty.
    assert_eq!(
        app.send(
            Request::put("/leaderboard/hidden"),
            &quiet,
            mark_input(70.0)
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(app.get("/leaderboard", &quiet).await, json!([]));
    assert_eq!(app.get("/leaderboard", &viewer).await, json!([]));
    assert_eq!(
        app.send(Request::get("/leaderboard/hidden"), &viewer, Value::Null)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    // Once they pick a username they can publish, their own row shows to them, and the viewer —
    // not a friend — still sees nothing.
    app.student("quiet", "now_visible").await;
    assert_eq!(
        app.send(
            Request::put("/leaderboard/hidden"),
            &quiet,
            mark_input(70.0)
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        app.get("/leaderboard", &quiet).await[0]["username"],
        "now_visible"
    );
    assert_eq!(app.get("/leaderboard", &viewer).await, json!([]));
}

#[tokio::test]
async fn a_restored_version_1_database_upgrades_in_place() {
    let path = scratch("upgrade");
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch(include_str!("../migrations/schema-v1.sql"))
            .unwrap();
        conn.execute_batch(
            "INSERT INTO users (id,clerk_id,email,name,email_verified,enabled,created_at)
                VALUES ('legacy','legacy','legacy@example.test','Legacy Learner',1,1,'2026-01-01');
            INSERT INTO user_data VALUES ('legacy','Legacy','{\"subjects\":[]}','2026-01-02');
            INSERT INTO leaderboard VALUES ('row','legacy','Legacy Learner','Maths','Exam',88,100,88,10,'2026-01-03');
            INSERT INTO presence VALUES ('legacy','Legacy Learner','2026-01-03');",
        )
        .unwrap();
    }
    let app = TestApp::with(Database::open(&path).unwrap(), Some(path.clone()));
    let version: u32 = app
        .db
        .run(|db| Ok(db.query_row("PRAGMA user_version", [], |r| r.get(0))?))
        .await
        .unwrap();
    assert_eq!(version, db::SCHEMA_VERSION);
    let student = token(&claims("legacy"));
    // Existing rows survive, and the account is prompted for a username.
    assert_eq!(
        app.get("/me/profile", &student).await["username"],
        Value::Null
    );
    assert_eq!(
        app.get("/me/data", &student).await["payload"],
        "{\"subjects\":[]}"
    );
    app.student("legacy", "legacy_learner").await;
    assert_eq!(app.get("/leaderboard/row", &student).await["percent"], 88.0);
    assert_eq!(
        app.get("/presence", &student).await[0]["username"],
        "legacy_learner"
    );
    // Reopening a migrated database changes nothing.
    let reopened = Database::open(&path).unwrap();
    let version: u32 = reopened
        .run(|db| Ok(db.query_row("PRAGMA user_version", [], |r| r.get(0))?))
        .await
        .unwrap();
    assert_eq!(version, db::SCHEMA_VERSION);
    // The staff view still maps the username back to the real name.
    let identities = app
        .rows("SELECT username,real_name,email FROM profile_identities", 3)
        .await;
    assert_eq!(identities.len(), 1);
    assert_eq!(
        identities[0][0],
        rusqlite::types::Value::Text("legacy_learner".into())
    );
    // An empty file is a configuration error, not a database to migrate.
    let empty = scratch("empty");
    std::fs::File::create(&empty).unwrap();
    assert!(Database::open(&empty).is_err());
}

impl TestApp {
    /// Makes the pair accepted friends through the API, so the tests exercise the real writes.
    async fn befriend(
        &self,
        requester: &str,
        requester_name: &str,
        addressee: &str,
        addressee_name: &str,
    ) {
        let asked = self
            .send(
                Request::post("/friends"),
                requester,
                json!({"username": addressee_name}),
            )
            .await;
        assert_eq!(asked.status(), StatusCode::CREATED, "{addressee_name}");
        let accepted = self
            .send(
                Request::post(format!("/friends/{requester_name}/accept")),
                addressee,
                Value::Null,
            )
            .await;
        assert_eq!(accepted.status(), StatusCode::NO_CONTENT);
    }
}

#[tokio::test]
async fn shared_calendars_enforce_invites_roles_and_private_planners() {
    let app = TestApp::new();
    let host = app.student("host", "host_student").await;
    let editor = app.student("editor", "edit_student").await;
    let reader = app.student("reader", "read_student").await;
    let outsider = app.student("other", "other_student").await;
    let root = "/calendars";
    let created = app
        .send(Request::post(root), &host, json!({"name":"Science"}))
        .await;
    assert_eq!(created.status(), StatusCode::OK);
    let id = app.get(root, &host).await[0]["id"].clone();
    let path = format!("{root}/{}", id.as_str().unwrap());
    let change = |who, body| app.send(Request::post(&path), who, body);
    let mut invite = json!({"action":"invite","friendship":"missing","role":"editor"});
    let add =
        json!({"action":"save","subject":"Physics","title":"Exam","date":"2099-05-02","weight":25});
    let ok = StatusCode::NO_CONTENT;
    let denied = StatusCode::NOT_FOUND;
    assert_eq!(
        app.send(Request::get(root), "", Value::Null).await.status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(change(&host, invite.clone()).await.status(), denied);
    app.befriend(&host, "host_student", &editor, "edit_student")
        .await;
    app.befriend(&host, "host_student", &reader, "read_student")
        .await;
    let friends = app.get("/friends", &host).await;
    let editor_edge = &friends["friends"][0]["friendship"];
    let reader_edge = &friends["friends"][1]["friendship"];
    invite["friendship"] = editor_edge.clone();
    assert_eq!(change(&host, invite.clone()).await.status(), ok);
    assert_eq!(change(&host, add.clone()).await.status(), ok);
    assert_eq!(app.get(root, &outsider).await, json!([]));
    assert_eq!(app.get(root, &reader).await, json!([]));
    assert_eq!(
        app.get(root, &editor).await,
        json!([{"id":id,"name":"Science","host":"host_student",
        "role":"pending","access":"editor","revision":null,"title":null,"date":null}])
    );
    for who in [&editor, &reader, &outsider] {
        assert_eq!(
            app.send(Request::get(&path), who, Value::Null)
                .await
                .status(),
            denied
        );
        assert_eq!(change(who, add.clone()).await.status(), denied);
    }
    assert_eq!(
        change(&outsider, json!({"action":"join"})).await.status(),
        denied
    );
    assert_eq!(
        change(&editor, json!({"action":"decline"})).await.status(),
        ok
    );
    assert_eq!(
        change(&editor, json!({"action":"join"})).await.status(),
        denied
    );
    assert_eq!(change(&host, invite.clone()).await.status(), ok);
    assert_eq!(
        change(
            &host,
            json!({"action":"invite","friendship":reader_edge,"role":"reader"})
        )
        .await
        .status(),
        ok
    );
    for who in [&reader, &editor] {
        assert_eq!(change(who, json!({"action":"join"})).await.status(), ok);
        assert_eq!(app.get(&path, who).await["members"], json!([]));
        assert_eq!(change(who, invite.clone()).await.status(), denied);
        assert_eq!(
            change(who, json!({"action":"delete"})).await.status(),
            denied
        );
        assert_eq!(
            change(
                who,
                json!({"action":"permission","friendship":reader_edge,"role":"editor"})
            )
            .await
            .status(),
            denied
        );
    }
    assert_eq!(change(&reader, add.clone()).await.status(), denied);
    let mut private = add.clone();
    private["notes"] = json!("secret");
    assert_eq!(
        change(&editor, private).await.status(),
        StatusCode::UNPROCESSABLE_ENTITY
    );
    let mut edit = add.clone();
    let item = app.get(&path, &editor).await["items"][0]["id"].clone();
    edit["item"] = item.clone();
    edit["title"] = json!("Test");
    assert_eq!(change(&editor, edit.clone()).await.status(), ok);
    assert_eq!(
        app.get(&path, &reader).await["items"],
        json!([{"id":item,"title":"Test",
        "date":"2099-05-02","subject":"Physics","weight":25.0,"dateRevision":0}])
    );
    assert_eq!(app.get(root, &reader).await[0]["revision"], 2);
    assert_eq!(app.get(root, &reader).await[0]["title"], "Test");
    assert_eq!(app.get(root, &editor).await[0]["revision"], Value::Null);
    assert_eq!(change(&editor, add.clone()).await.status(), ok);
    assert_eq!(
        change(
            &host,
            json!({"action":"permission","friendship":editor_edge,"role":"reader"})
        )
        .await
        .status(),
        ok
    );
    assert_eq!(change(&editor, edit.clone()).await.status(), denied);
    let erase = json!({"action":"erase","item":item});
    assert_eq!(change(&editor, erase.clone()).await.status(), denied);
    assert_eq!(change(&host, erase).await.status(), ok);
    assert_eq!(app.get(root, &reader).await[0]["revision"], 4);
    assert_eq!(
        app.get(&path, &reader).await["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        app.send(
            Request::put("/friends/edit_student/block"),
            &reader,
            Value::Null
        )
        .await
        .status(),
        ok
    );
    assert_eq!(app.get(&path, &reader).await["items"], json!([]));
    assert_eq!(
        app.send(
            Request::put("/friends/host_student/block"),
            &reader,
            Value::Null
        )
        .await
        .status(),
        ok
    );
    assert_eq!(app.get(root, &reader).await, json!([]));
    assert_eq!(
        app.send(Request::delete("/friends/edit_student"), &host, Value::Null)
            .await
            .status(),
        ok
    );
    assert_eq!(app.get(root, &editor).await, json!([]));
    app.befriend(&host, "host_student", &editor, "edit_student")
        .await;
    assert_eq!(app.get(root, &editor).await, json!([]));
    assert_eq!(change(&host, json!({"action":"delete"})).await.status(), ok);
    assert_eq!(app.get(root, &host).await, json!([]));
    assert!(
        app.rows("SELECT user_id FROM user_data", 1)
            .await
            .is_empty()
    );
}

#[tokio::test]
async fn stale_calendar_controls_follow_the_friendship_not_a_reassigned_username() {
    let app = TestApp::new();
    let host = app.student("host", "host_student").await;
    let first = app.student("one", "first_student").await;
    let second = app.student("two", "second_student").await;
    app.befriend(&first, "first_student", &host, "host_student")
        .await;
    app.befriend(&host, "host_student", &second, "second_student")
        .await;
    let friends = app.get("/friends", &host).await;
    let original = &friends["friends"][0]["friendship"];
    let other = &friends["friends"][1]["friendship"];
    app.send(Request::post("/calendars"), &host, json!({"name":"Class"}))
        .await;
    let calendars = app.get("/calendars", &host).await;
    let path = format!("/calendars/{}", calendars[0]["id"].as_str().unwrap());
    let change = |body| app.send(Request::post(&path), &host, body);
    let invite = |edge: &Value| json!({"action":"invite","friendship":edge,"role":"reader"});
    let ok = StatusCode::NO_CONTENT;
    for (student, name) in [(&first, "changed_student"), (&second, "first_student")] {
        assert_eq!(
            app.send(
                Request::put("/me/profile"),
                student,
                json!({"username":name})
            )
            .await
            .status(),
            StatusCode::OK
        );
    }
    assert_eq!(
        change(json!({"action":"invite","username":"first_student","role":"editor"}))
            .await
            .status(),
        StatusCode::UNPROCESSABLE_ENTITY
    );
    assert_eq!(change(invite(original)).await.status(), ok);
    assert_eq!(app.get("/calendars", &second).await, json!([]));
    assert_eq!(change(invite(other)).await.status(), ok);
    let members = app.get(&path, &host).await;
    assert_eq!(members["members"][0]["friendship"], *original);
    assert_eq!(
        change(json!({"action":"permission","friendship":original,"role":"editor"}))
            .await
            .status(),
        ok
    );
    assert_eq!(app.get("/calendars", &first).await[0]["access"], "editor");
    assert_eq!(app.get("/calendars", &second).await[0]["access"], "reader");
    assert_eq!(
        change(json!({"action":"remove","friendship":original}))
            .await
            .status(),
        ok
    );
    assert_eq!(app.get("/calendars", &first).await, json!([]));
    assert_eq!(app.get("/calendars", &second).await[0]["access"], "reader");
    app.send(
        Request::delete("/friends/changed_student"),
        &host,
        Value::Null,
    )
    .await;
    app.befriend(&host, "host_student", &first, "changed_student")
        .await;
    assert_eq!(
        change(invite(original)).await.status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn calendar_dates_track_only_visible_reschedules() {
    let app = TestApp::new();
    let host = app.student("host", "host_student").await;
    let guest = app.student("guest", "guest_student").await;
    app.befriend(&host, "host_student", &guest, "guest_student")
        .await;
    let root = "/calendars";
    app.send(Request::post(root), &host, json!({"name":"Class"}))
        .await;
    let path = format!(
        "{root}/{}",
        app.get(root, &host).await[0]["id"].as_str().unwrap()
    );
    let edge = app.get("/friends", &host).await["friends"][0]["friendship"].clone();
    let change = |who, body| app.send(Request::post(&path), who, body);
    change(
        &host,
        json!({"action":"invite","friendship":edge,"role":"reader"}),
    )
    .await;
    let mut save = json!({"action":"save","title":"Exam","subject":"Physics","date":"2099-11-04"});
    change(&host, save.clone()).await;
    let item = app.get(&path, &host).await["items"][0]["id"].clone();
    save["item"] = item.clone();
    save["date"] = json!("2099-11-08");
    change(&host, save.clone()).await;
    assert!(app.get(root, &guest).await[0]["dateChanges"].is_null());
    change(&guest, json!({"action":"join"})).await;
    save["title"] = json!("Final exam");
    change(&host, save.clone()).await;
    assert_eq!(
        app.get(root, &guest).await[0]["dateChanges"],
        json!([{"id":item,"date":"2099-11-08","revision":2}])
    );
    save["date"] = json!("2099-11-04");
    change(&host, save).await;
    assert_eq!(app.get(&path, &guest).await["items"][0]["dateRevision"], 4);
    assert_eq!(
        app.get(root, &guest).await[0]["dateChanges"],
        json!([{"id":item,"date":"2099-11-04","revision":4}])
    );
    change(&host, json!({"action":"erase","item":item})).await;
    assert!(app.get(root, &guest).await[0]["dateChanges"].is_null());
}

#[tokio::test]
async fn calendar_items_cannot_cross_calendars_and_leaving_revokes_access() {
    let app = TestApp::new();
    let host = app.student("host", "host_student").await;
    let guest = app.student("guest", "guest_student").await;
    app.befriend(&host, "host_student", &guest, "guest_student")
        .await;
    for name in ["A", "B"] {
        app.send(Request::post("/calendars"), &host, json!({"name":name}))
            .await;
    }
    let calendars = app.get("/calendars", &host).await;
    let path = |index: usize| format!("/calendars/{}", calendars[index]["id"].as_str().unwrap());
    let save = json!({"action":"save","title":"Exam","subject":"Physics","date":"2099-11-04"});
    let ok = StatusCode::NO_CONTENT;
    assert_eq!(
        app.send(Request::post(path(0)), &host, save).await.status(),
        ok
    );
    let item = app.get(&path(0), &host).await["items"][0]["id"].clone();
    let edge = app.get("/friends", &host).await["friends"][0]["friendship"].clone();
    for exit in ["leave", "remove"] {
        let invite = json!({"action":"invite","friendship":edge,"role":"editor"});
        assert_eq!(
            app.send(Request::post(path(1)), &host, invite)
                .await
                .status(),
            ok
        );
        assert_eq!(
            app.send(Request::post(path(1)), &guest, json!({"action":"join"}))
                .await
                .status(),
            ok
        );
        assert_eq!(app.get(&path(1), &guest).await["items"], json!([]));
        let erase = json!({"action":"erase","item":item});
        assert_eq!(
            app.send(Request::post(path(1)), &guest, erase)
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
        let (actor, body) = if exit == "leave" {
            (&guest, json!({"action":"leave"}))
        } else {
            (&host, json!({"action":"remove","friendship":edge}))
        };
        assert_eq!(
            app.send(Request::post(path(1)), actor, body).await.status(),
            ok
        );
        assert_eq!(app.get("/calendars", &guest).await, json!([]));
        assert_eq!(
            app.send(Request::get(path(1)), &guest, Value::Null)
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
    }
    assert_eq!(app.get(&path(0), &host).await["items"][0]["id"], item);
}

#[tokio::test]
async fn assessment_invitations_require_a_live_friendship_and_the_recipient() {
    let app = TestApp::new();
    let one = app.student("one", "one_student").await;
    let two = app.student("two", "two_student").await;
    let three = app.student("three", "third_student").await;
    let path = "/assessment-shares";
    let share = json!({"title":"Exam","subject":"English","date":"2099-05-02","weight":25,
        "recipients":["two_student"]});
    let send = |body| app.send(Request::post(path), &one, body);
    assert_eq!(send(share.clone()).await.status(), StatusCode::NOT_FOUND);
    app.befriend(&one, "one_student", &two, "two_student").await;
    let mut private = share.clone();
    private["notes"] = json!("private");
    assert_eq!(
        send(private).await.status(),
        StatusCode::UNPROCESSABLE_ENTITY
    );
    let mut invalid = share.clone();
    invalid["date"] = json!("2099-02-29");
    assert_eq!(send(invalid).await.status(), StatusCode::BAD_REQUEST);
    let mut batch = share.clone();
    batch["recipients"] = json!(["two_student", "third_student"]);
    assert_eq!(send(batch.clone()).await.status(), StatusCode::NOT_FOUND);
    assert_eq!(app.get(path, &two).await, json!([]));
    for _ in 0..2 {
        assert_eq!(send(share.clone()).await.status(), StatusCode::NO_CONTENT);
    }
    assert_eq!(app.get(path, &one).await, json!([]));
    assert_eq!(app.get(path, &three).await, json!([]));
    let inbox = app.get(path, &two).await;
    let id = inbox[0]["id"].as_str().unwrap();
    assert_eq!(
        inbox,
        json!([{"id":id,"sender":"one_student","title":"Exam",
        "subject":"English","date":"2099-05-02","weight":25.0}])
    );
    let resolve = || Request::delete(format!("{path}/{id}"));
    for token in [&one, &three] {
        assert_eq!(
            app.send(resolve(), token, Value::Null).await.status(),
            StatusCode::NOT_FOUND
        );
    }
    assert_eq!(
        app.send(resolve(), &two, Value::Null).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        app.send(resolve(), &two, Value::Null).await.status(),
        StatusCode::NOT_FOUND
    );
    app.send(
        Request::post("/friends"),
        &three,
        json!({"username":"one_student"}),
    ).await;
    assert_eq!(send(batch.clone()).await.status(), StatusCode::NOT_FOUND);
    app.send(Request::post("/friends/third_student/accept"), &one, Value::Null).await;
    assert_eq!(send(batch).await.status(), StatusCode::NO_CONTENT);
    assert_eq!(app.get(path, &two).await.as_array().unwrap().len(), 1);
    assert_eq!(app.get(path, &three).await.as_array().unwrap().len(), 1);
    for action in [
        Request::delete("/friends/two_student"),
        Request::put("/friends/two_student/block"),
    ] {
        assert_eq!(send(share.clone()).await.status(), StatusCode::NO_CONTENT);
        let inbox = app.get(path, &two).await;
        let stale = Request::delete(format!("{path}/{}", inbox[0]["id"].as_str().unwrap()));
        assert_eq!(
            app.send(action, &one, Value::Null).await.status(),
            StatusCode::NO_CONTENT
        );
        assert_eq!(app.get(path, &two).await, json!([]));
        assert_eq!(app.get(path, &three).await.as_array().unwrap().len(), 1);
        assert_eq!(
            app.send(stale, &two, Value::Null).await.status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(send(share.clone()).await.status(), StatusCode::NOT_FOUND);
        if app.get("/friends", &one).await["blocked"] == json!([]) {
            app.befriend(&one, "one_student", &two, "two_student").await;
            assert_eq!(app.get(path, &two).await, json!([]));
        }
    }
}

#[tokio::test]
async fn badge_pins_are_opt_in_and_only_accepted_friends_see_them() {
    let app = TestApp::new();
    let one = app.student("one", "one_student").await;
    let two = app.student("two", "two_student").await;
    let put = || Request::put("/me/badges");
    for invalid in [
        json!(["made-up"]),
        json!(["first", "first"]),
        json!(["first", "ten", "fifty", "veteran"]),
    ] {
        assert_eq!(
            app.send(put(), &one, invalid).await.status(),
            StatusCode::BAD_REQUEST
        );
    }
    let pins = json!(["first", "scholar", "roll"]);
    assert_eq!(
        app.send(put(), &one, pins.clone()).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(app.get("/me/profile", &one).await["badges"], pins);
    app.send(
        Request::post("/friends"),
        &one,
        json!({"username":"two_student"}),
    )
    .await;
    assert!(
        app.get("/friends", &two).await["incoming"][0]
            .get("badges")
            .is_none()
    );
    app.send(
        Request::post("/friends/one_student/accept"),
        &two,
        Value::Null,
    )
    .await;
    assert_eq!(
        app.get("/friends", &two).await["friends"][0]["badges"],
        pins
    );
    assert!(
        app.get("/friends", &one).await["friends"][0]
            .get("badges")
            .is_none()
    );
    app.send(
        Request::put("/friends/one_student/block"),
        &two,
        Value::Null,
    )
    .await;
    assert!(
        app.get("/friends", &two).await["blocked"][0]
            .get("badges")
            .is_none()
    );
    app.send(Request::delete("/me/data"), &one, Value::Null)
        .await;
    assert!(app.get("/me/profile", &one).await.get("badges").is_none());
}

#[tokio::test]
async fn a_friend_request_is_mutual_only_after_it_is_accepted() {
    let app = TestApp::new();
    let one = app.student("one", "one_student").await;
    let two = app.student("two", "two_student").await;
    let asked = app
        .send(
            Request::post("/friends"),
            &one,
            json!({"username": "two_student"}),
        )
        .await;
    assert_eq!(asked.status(), StatusCode::CREATED);
    assert_eq!(
        serde_json::from_slice::<Value>(&to_bytes(asked.into_body(), 1024).await.unwrap()).unwrap(),
        json!({"state": "pending"})
    );
    // Until it is accepted neither side sees the other's marks.
    app.send(
        Request::put("/leaderboard/two_mark"),
        &two,
        mark_input(93.0),
    )
    .await;
    assert_eq!(app.get("/leaderboard", &one).await, json!([]));
    assert_eq!(
        app.send(Request::get("/leaderboard/two_mark"), &one, Value::Null)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    // The asked student sees an incoming request and the asker an outgoing one.
    assert_eq!(
        app.get("/friends", &two).await,
        json!({"friends": [], "incoming": [{"username": "one_student", "at": app.get("/friends", &two).await["incoming"][0]["at"]}], "outgoing": [], "blocked": []})
    );
    assert_eq!(
        app.get("/friends", &one).await["outgoing"][0]["username"],
        "two_student"
    );
    assert_eq!(
        app.send(
            Request::post("/friends/two_student/accept"),
            &one,
            Value::Null
        )
        .await
        .status(),
        StatusCode::CONFLICT,
        "only the student who was asked can accept"
    );
    assert_eq!(
        app.send(
            Request::post("/friends/one_student/accept"),
            &two,
            Value::Null
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    // Accepted: the friendship is mutual and both directions see the marks.
    let names = |value: &Value, key: &str| -> Vec<String> {
        value[key]
            .as_array()
            .unwrap()
            .iter()
            .map(|friend| friend["username"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(
        names(&app.get("/friends", &one).await, "friends"),
        ["two_student"]
    );
    assert_eq!(
        names(&app.get("/friends", &two).await, "friends"),
        ["one_student"]
    );
    assert_eq!(
        app.get("/leaderboard", &one).await[0]["username"],
        "two_student"
    );
    assert_eq!(
        app.get("/leaderboard/two_mark", &one).await["percent"],
        93.0
    );
    // A second request in either direction is a conflict, not a duplicate row.
    for (token, name) in [(&one, "two_student"), (&two, "one_student")] {
        assert_eq!(
            app.send(Request::post("/friends"), token, json!({"username": name}))
                .await
                .status(),
            StatusCode::CONFLICT
        );
    }
    // Only the caller's own row plus friends are returned, never the whole table.
    let three = app.student("three", "three_student").await;
    app.send(
        Request::put("/leaderboard/three_mark"),
        &three,
        mark_input(60.0),
    )
    .await;
    assert!(
        app.get("/leaderboard", &one)
            .await
            .as_array()
            .unwrap()
            .iter()
            .all(|mark| mark["username"] != "three_student"),
        "a stranger's marks must not leak"
    );
}

#[tokio::test]
async fn identity_is_earned_by_acceptance() {
    let app = TestApp::new();
    let one = app.student("one", "one_student").await;
    let two = app.student("two", "two_student").await;
    let asked = app
        .send(
            Request::post("/friends"),
            &one,
            json!({"username": "two_student"}),
        )
        .await;
    assert_eq!(asked.status(), StatusCode::CREATED);

    // Pending either way, the username is all either side gets: no name key at all.
    let mine = app.get("/friends", &one).await;
    assert_eq!(mine["outgoing"][0]["username"], "two_student");
    assert!(
        mine["outgoing"][0].get("name").is_none(),
        "an outgoing request must not carry the name"
    );
    let theirs = app.get("/friends", &two).await;
    assert_eq!(theirs["incoming"][0]["username"], "one_student");
    assert!(
        theirs["incoming"][0].get("name").is_none(),
        "an incoming request must not carry the name"
    );
    assert!(
        !mine.to_string().contains("Realname"),
        "a request leaked a name"
    );
    assert!(
        !theirs.to_string().contains("Realname"),
        "a request leaked a name"
    );

    // Acceptance earns it, in both directions, on the list and on the board.
    assert_eq!(
        app.send(
            Request::post("/friends/one_student/accept"),
            &two,
            Value::Null
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        app.get("/friends", &one).await["friends"][0]["name"],
        "two Realname"
    );
    assert_eq!(
        app.get("/friends", &two).await["friends"][0]["name"],
        "one Realname"
    );
    app.send(
        Request::put("/leaderboard/two_mark"),
        &two,
        mark_input(93.0),
    )
    .await;
    app.send(
        Request::put("/leaderboard/one_mark"),
        &one,
        mark_input(70.0),
    )
    .await;
    assert!(app
        .get("/leaderboard", &one)
        .await
        .to_string()
        .contains("two Realname"));
    assert!(app
        .get("/leaderboard", &two)
        .await
        .to_string()
        .contains("one Realname"));

    // Removing the friendship takes the name away on the next read, not just the marks.
    assert_eq!(
        app.send(Request::delete("/friends/two_student"), &one, Value::Null)
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        app.get("/friends", &one).await,
        json!({"friends": [], "incoming": [], "outgoing": [], "blocked": []})
    );
    assert!(!app
        .get("/leaderboard", &one)
        .await
        .to_string()
        .contains("two Realname"));
    assert!(!app
        .get("/leaderboard", &two)
        .await
        .to_string()
        .contains("one Realname"));

    // A block hides the name the same way, and hides itself from the blocked student.
    app.send(
        Request::post("/friends"),
        &one,
        json!({"username": "two_student"}),
    )
    .await;
    app.send(
        Request::post("/friends/one_student/accept"),
        &two,
        Value::Null,
    )
    .await;
    assert_eq!(
        app.send(
            Request::put("/friends/two_student/block"),
            &one,
            Value::Null
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    let blocked = app.get("/friends", &one).await;
    assert_eq!(blocked["blocked"][0]["username"], "two_student");
    assert!(
        blocked["blocked"][0].get("name").is_none(),
        "a blocked student's name must not come back with the block"
    );
    assert_eq!(app.get("/friends", &two).await["blocked"], json!([]));
    assert!(!app
        .get("/leaderboard", &one)
        .await
        .to_string()
        .contains("two Realname"));
}

#[tokio::test]
async fn two_students_who_ask_at_once_become_friends_without_a_second_step() {
    let app = TestApp::new();
    let one = app.student("one", "one_student").await;
    let two = app.student("two", "two_student").await;
    app.send(
        Request::post("/friends"),
        &one,
        json!({"username": "two_student"}),
    )
    .await;
    let crossed = app
        .send(
            Request::post("/friends"),
            &two,
            json!({"username": "one_student"}),
        )
        .await;
    assert_eq!(crossed.status(), StatusCode::CREATED);
    assert_eq!(
        serde_json::from_slice::<Value>(&to_bytes(crossed.into_body(), 1024).await.unwrap())
            .unwrap(),
        json!({"state": "accepted"})
    );
    assert_eq!(
        app.get("/friends", &one).await["friends"][0]["username"],
        "two_student"
    );
}

#[tokio::test]
async fn declining_and_removing_take_visibility_back_both_ways() {
    let app = TestApp::new();
    let one = app.student("one", "one_student").await;
    let two = app.student("two", "two_student").await;
    app.send(
        Request::post("/friends"),
        &one,
        json!({"username": "two_student"}),
    )
    .await;
    assert_eq!(
        app.send(
            Request::post("/friends/one_student/decline"),
            &two,
            Value::Null
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(app.get("/friends", &one).await["outgoing"], json!([]));
    assert_eq!(app.get("/friends", &two).await["incoming"], json!([]));

    app.send(
        Request::post("/friends"),
        &one,
        json!({"username": "two_student"}),
    )
    .await;
    app.send(
        Request::post("/friends/one_student/accept"),
        &two,
        Value::Null,
    )
    .await;
    app.send(Request::put("/leaderboard/shared"), &two, mark_input(77.0))
        .await;
    assert_eq!(
        app.get("/leaderboard", &one)
            .await
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        app.send(Request::delete("/friends/two_student"), &one, Value::Null)
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(app.get("/leaderboard", &one).await, json!([]));
    let own = app.get("/leaderboard", &two).await;
    assert_eq!(
        own.as_array().unwrap().len(),
        1,
        "only their own row is left"
    );
    assert_eq!(own[0]["username"], "two_student");
}

#[tokio::test]
async fn a_block_hides_everything_and_cannot_be_worked_around() {
    let app = TestApp::new();
    let blocker = app.student("blocker", "blocker_one").await;
    let other = app.student("other", "other_one").await;
    app.befriend(&blocker, "blocker_one", &other, "other_one")
        .await;
    app.send(
        Request::put("/leaderboard/other_mark"),
        &other,
        mark_input(80.0),
    )
    .await;
    assert_eq!(
        app.get("/leaderboard", &blocker)
            .await
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        app.send(
            Request::put("/friends/other_one/block"),
            &blocker,
            Value::Null
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    // The block removed the friendship, so neither side sees the other. Everyone always sees
    // their own rows, so the blocked student's list holds exactly their own mark.
    assert_eq!(app.get("/leaderboard", &blocker).await, json!([]));
    let visible = app.get("/leaderboard", &other).await;
    assert_eq!(visible.as_array().unwrap().len(), 1);
    assert_eq!(visible[0]["username"], "other_one");
    assert_eq!(
        app.get("/friends", &blocker).await["blocked"][0]["username"],
        "other_one"
    );
    assert_eq!(
        app.get("/friends", &other).await["blocked"],
        json!([]),
        "a block is invisible to the blocked"
    );
    // The blocked student cannot request, accept, or discover the blocker.
    for request in [
        Request::post("/friends"),
        Request::post("/friends/blocker_one/accept"),
        Request::put("/friends/blocker_one/block"),
    ] {
        assert_eq!(
            app.send(request, &other, json!({"username": "blocker_one"}))
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
    }
    // The blocker cannot quietly re-request either, and unblocking allows a fresh request.
    assert_eq!(
        app.send(
            Request::post("/friends"),
            &blocker,
            json!({"username": "other_one"})
        )
        .await
        .status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        app.send(
            Request::delete("/friends/other_one/block"),
            &blocker,
            Value::Null
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        app.send(
            Request::post("/friends"),
            &blocker,
            json!({"username": "other_one"})
        )
        .await
        .status(),
        StatusCode::CREATED
    );
}

#[tokio::test]
async fn a_block_lands_without_any_friendship_to_act_on() {
    let app = TestApp::new();
    let one = app.student("one", "one_student").await;
    let stranger = app.student("two", "two_student").await;
    // Nothing was ever asked, so the pair shares no edge at all: a block is the stop-gap against
    // abuse rather than a step a friendship unlocks, so it still has to land.
    assert_eq!(
        app.send(
            Request::put("/friends/two_student/block"),
            &one,
            Value::Null
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        app.get("/friends", &one).await["blocked"][0]["username"],
        "two_student"
    );
    assert_eq!(
        app.get("/friends", &stranger).await["blocked"],
        json!([]),
        "a block is invisible to the blocked"
    );
    // And it does its job: the blocked student cannot ask, and cannot see why.
    assert_eq!(
        app.send(
            Request::post("/friends"),
            &stranger,
            json!({"username": "one_student"})
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    // Unblocking leaves nothing behind, and the pair can befriend again.
    assert_eq!(
        app.send(
            Request::delete("/friends/two_student/block"),
            &one,
            Value::Null
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(app.get("/friends", &one).await["blocked"], json!([]));
    assert_eq!(
        app.send(
            Request::post("/friends"),
            &stranger,
            json!({"username": "one_student"})
        )
        .await
        .status(),
        StatusCode::CREATED
    );
}

#[tokio::test]
async fn a_block_still_lands_right_after_a_friendship_is_removed() {
    let app = TestApp::new();
    let one = app.student("one", "one_student").await;
    let two = app.student("two", "two_student").await;
    app.befriend(&one, "one_student", &two, "two_student").await;
    assert_eq!(
        app.send(Request::delete("/friends/two_student"), &one, Value::Null)
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    // "Remove, then block" is the natural answer to abuse, and the removal has already deleted
    // the edge, so the block arrives with nothing to update.
    assert_eq!(
        app.send(
            Request::put("/friends/two_student/block"),
            &one,
            Value::Null
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(app.get("/friends", &one).await["friends"], json!([]));
    assert_eq!(
        app.get("/friends", &one).await["blocked"][0]["username"],
        "two_student"
    );
    assert_eq!(app.get("/friends", &two).await["blocked"], json!([]));
    assert_eq!(
        app.send(
            Request::post("/friends"),
            &two,
            json!({"username": "one_student"})
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn a_rename_keeps_the_friendship_and_the_board_follows_the_new_name() {
    let app = TestApp::new();
    let one = app.student("one", "one_student").await;
    let two = app.student("two", "two_student").await;
    app.befriend(&one, "one_student", &two, "two_student").await;
    app.send(Request::put("/leaderboard/kept"), &two, mark_input(64.0))
        .await;
    // Renaming the friend leaves the edge alone: it keys on the account, not the name.
    let renamed = app
        .send(
            Request::put("/me/profile"),
            &two,
            json!({"username": "two_renamed", "realName": "Two Student"}),
        )
        .await;
    assert_eq!(renamed.status(), StatusCode::OK);
    assert_eq!(
        app.get("/friends", &one).await["friends"][0]["username"],
        "two_renamed"
    );
    assert_eq!(
        app.get("/leaderboard/kept", &one).await["username"],
        "two_renamed",
        "the row follows the account, not the old name"
    );
    // And a rename does not lose what the friendship grants.
    assert_eq!(
        app.get("/leaderboard", &one)
            .await
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn friend_routes_are_signed_in_only_and_lookups_are_throttled() {
    let app = TestApp::new();
    app.student("member", "member_one").await;
    for (request, body) in [
        (Request::post("/friends"), json!({"username": "member_one"})),
        (Request::get("/friends"), Value::Null),
        (Request::delete("/friends/member_one"), Value::Null),
        (Request::post("/friends/member_one/accept"), Value::Null),
        (Request::post("/friends/member_one/decline"), Value::Null),
        (Request::put("/friends/member_one/block"), Value::Null),
        (Request::delete("/friends/member_one/block"), Value::Null),
    ] {
        assert_eq!(
            app.send(request, "", body).await.status(),
            StatusCode::UNAUTHORIZED
        );
    }
    // A student cannot add themselves, and an unknown username is a plain 404.
    let student = app.student("loner", "loner_one").await;
    for (name, expected) in [
        ("loner_one", StatusCode::BAD_REQUEST),
        ("nobody_here", StatusCode::NOT_FOUND),
    ] {
        assert_eq!(
            app.send(
                Request::post("/friends"),
                &student,
                json!({"username": name})
            )
            .await
            .status(),
            expected,
            "{name}"
        );
    }
    // The lookup bucket is small and per account, so the username space cannot be walked.
    assert_eq!(
        app.send(
            Request::post("/friends"),
            &student,
            json!({"username": "member_one"})
        )
        .await
        .status(),
        StatusCode::CREATED
    );
    let mut throttled = None;
    for _ in 0..crate::limit::LOOKUP_PER_MINUTE as usize {
        let response = app
            .send(
                Request::post("/friends"),
                &student,
                json!({"username": "guess_name"}),
            )
            .await;
        if response.status() == StatusCode::TOO_MANY_REQUESTS {
            throttled = Some(response);
            break;
        }
    }
    let throttled = throttled.expect("the lookup bucket must bind");
    assert!(throttled.headers().contains_key(header::RETRY_AFTER));
    // A different account keeps its own allowance, and reading my own list is not a lookup.
    let neighbour = app.student("neighbour", "neighbour_one").await;
    assert_eq!(
        app.send(
            Request::post("/friends"),
            &neighbour,
            json!({"username": "member_one"})
        )
        .await
        .status(),
        StatusCode::CREATED
    );
    assert_eq!(
        app.get("/friends", &student).await["outgoing"][0]["username"],
        "member_one"
    );
}

#[tokio::test]
async fn the_legacy_friends_seed_carries_the_flagged_circle_over_once() {
    let app = TestApp::new();
    let one = app.student("legacy_one", "legacy_one").await;
    let two = app.student("legacy_two", "legacy_two").await;
    let outsider = app.student("legacy_three", "legacy_three").await;
    let list = "legacy_one@example.test, LEGACY_TWO@example.test, nobody@example.test";
    let applied = app
        .db
        .run_write(move |db| {
            db::seed_legacy_friends(db, Some(list))
                .map_err(|_| Error::new(StatusCode::INTERNAL_SERVER_ERROR))?;
            // A second run must do nothing: the step is recorded.
            db::seed_legacy_friends(db, Some(list))
                .map_err(|_| Error::new(StatusCode::INTERNAL_SERVER_ERROR))?;
            Ok(db.query_row("SELECT count(*) FROM friendships", [], |r| {
                r.get::<_, i64>(0)
            })?)
        })
        .await
        .unwrap();
    assert_eq!(applied, 1, "one pair, created once");
    // Both sides of the pair see each other, and the outsider sees nothing.
    app.send(Request::put("/leaderboard/legacy"), &two, mark_input(88.0))
        .await;
    assert_eq!(
        app.get("/leaderboard", &one).await[0]["username"],
        "legacy_two"
    );
    assert_eq!(app.get("/leaderboard", &outsider).await, json!([]));
    // The audit trail names exactly the pair the seed created.
    let seeded = app
        .rows(
            "SELECT p1.username, p2.username FROM friendship_seed s
            JOIN profiles p1 ON p1.user_id=s.requester
            JOIN profiles p2 ON p2.user_id=s.addressee
            WHERE s.run='legacy-friends-v1'",
            2,
        )
        .await;
    assert_eq!(seeded.len(), 1);
    assert_eq!(
        (seeded[0][0].clone(), seeded[0][1].clone()),
        (
            rusqlite::types::Value::Text("legacy_one".into()),
            rusqlite::types::Value::Text("legacy_two".into())
        )
    );
}

#[tokio::test]
async fn an_empty_seed_list_leaves_the_step_pending() {
    let app = TestApp::new();
    app.student("pending_one", "pending_one").await;
    let markers = app
        .db
        .run_write(|db| {
            // No list yet: the deploy has not supplied one, so the step must stay runnable.
            db::seed_legacy_friends(db, None)
                .map_err(|_| Error::new(StatusCode::INTERNAL_SERVER_ERROR))?;
            db::seed_legacy_friends(db, Some("  ,  "))
                .map_err(|_| Error::new(StatusCode::INTERNAL_SERVER_ERROR))?;
            Ok(
                db.query_row("SELECT count(*) FROM data_migrations", [], |r| {
                    r.get::<_, i64>(0)
                })?,
            )
        })
        .await
        .unwrap();
    assert_eq!(markers, 0);
}

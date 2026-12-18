use std::sync::{
    OnceLock,
    atomic::{AtomicUsize, Ordering},
};

use axum::{
    body::{Body, to_bytes},
    http::{Request, request::Builder},
};
use futures_util::StreamExt;
use jsonwebtoken::{Algorithm, EncodingKey, Header, encode, get_current_timestamp};
use rsa::{
    RsaPrivateKey,
    pkcs8::{EncodePrivateKey, EncodePublicKey, LineEnding},
};
use serde_json::{Value, json};
use tower::ServiceExt;

use super::*;
use crate::api::PRESENCE_TTL_SECONDS;
use crate::limit::{
    AUTHENTICATED_PER_MINUTE, Class, MAX_TRACKED, UNAUTHENTICATED_PER_MINUTE, USER_PER_MINUTE,
};

const ORIGIN: &str = "https://sapphire.example";
const ISSUER: &str = "https://clerk.example";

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

fn claims(id: &str, friend: bool) -> Value {
    let now = get_current_timestamp();
    json!({"sub": id, "sapphire_id": id, "sid": "session_test", "iss": ISSUER, "azp": ORIGIN,
        "aud": "sapphire-api", "nbf": now-5, "exp": now+120, "friend": friend,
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
async fn session_and_friend_checks_cover_all_collections_and_events() {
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
        let mut invalid = claims("student", true);
        invalid[key] = value;
        assert_eq!(
            app.send(Request::get("/me"), &token(&invalid), Value::Null)
                .await
                .status(),
            StatusCode::UNAUTHORIZED,
            "{key}"
        );
    }
    let member = token(&claims("student", false));
    assert_eq!(app.get("/me", &member).await["isFriend"], false);
    for route in [
        Request::get("/leaderboard"),
        Request::get("/leaderboard/mark"),
        Request::put("/leaderboard/mark"),
        Request::delete("/leaderboard/mark"),
        Request::get("/presence"),
        Request::put("/presence"),
        Request::get("/events"),
        Request::get("/schedules"),
    ] {
        assert_eq!(
            app.send(route, &member, Value::Null).await.status(),
            StatusCode::FORBIDDEN
        );
    }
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
    let mut user = claims("user_new", false);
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
    let other = token(&claims("another", true));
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
    let owner = token(&claims("one", true));
    let other = token(&claims("two", true));
    let fields = json!({"userId":"two", "userName":"Other", "subjectName":"Maths", "assessmentName":"Exam",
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
        (&mark["id"], &mark["userId"], &mark["userName"]),
        (&json!("saved"), &json!("one"), &json!("Student"))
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
    let member = token(&claims("friend", true));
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
    let writer = token(&claims("other-friend", true));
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
    let list = app.get("/presence", &member).await;
    assert_eq!(list[0]["userId"], "other-friend");
    assert!(list[0]["lastSeen"].as_str().unwrap().ends_with('Z'));
}

#[tokio::test]
async fn a_reconnecting_client_keeps_the_fresh_row_it_just_wrote() {
    let app = TestApp::new();
    let student = token(&claims("reconnect", true));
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
    let stale = token(&claims("stale", true));
    let fresh = token(&claims("fresh", true));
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
    assert_eq!(list[0]["userId"], "fresh");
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
    let student = token(&claims("lapsed", true));
    app.send(Request::put("/presence"), &student, Value::Null)
        .await;
    app.age_presence(61).await;
    let list = app.get("/presence", &student).await;
    assert_eq!(list[0]["userId"], "lapsed");
    let age = app.presence_age_ms("lapsed").await;
    assert!(age >= CLIENT_OFFLINE_MS, "the row must read offline: {age}");
    // Offline in the UI, and still there: the leaderboard keeps saying when they were last seen
    // until the row is old enough to prune.
    assert_eq!(api::prune_presence(&app.db).await.unwrap(), 0);
}

#[tokio::test]
async fn schedules_are_newest_first_and_read_only() {
    let app = TestApp::new();
    let member = token(&claims("friend", true));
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
    let student = token(&claims("student", false));
    for _ in 0..40 {
        assert_eq!(app.get("/me", &student).await["isFriend"], false);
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
    let owner = token(&claims("writer", true));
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
        .map(|index| token(&claims(&format!("beat{index:02}"), true)))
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
        (&mark["percent"], &mark["userId"]),
        (&json!(63.0), &json!("writer"))
    );
    assert_eq!(
        app.get("/leaderboard/mark07?limit=1", &owner).await["percent"],
        7.0
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_saves_of_one_gradebook_keep_a_single_intact_row() {
    let app = TestApp::pooled(4);
    let owner = token(&claims("saver", true));
    let payloads: Vec<String> = (0..24).map(|index| large_payload(4 + index)).collect();
    let responses = futures_util::future::join_all(payloads.iter().map(|payload| {
        app.send(
            Request::put("/me/data"),
            &owner,
            json!({"userName": "Saver", "payload": payload}),
        )
    }))
    .await;
    assert!(
        responses
            .iter()
            .all(|response| response.status() == StatusCode::NO_CONTENT)
    );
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
    let owner = token(&claims("reader", true));
    app.db.run(|db| {
        db.execute("INSERT INTO users (id,clerk_id,email,name,email_verified,enabled,created_at)
            VALUES ('reader','reader','reader@example.test','Student',1,1,'2026-01-01')", [])?;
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
    let owner = token(&claims("heavy", true));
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
    let owner = token(&claims("zipper", true));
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
    let owner = token(&claims("contract", true));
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

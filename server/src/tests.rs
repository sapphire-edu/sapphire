use std::sync::OnceLock;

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
}

impl TestApp {
    fn new() -> Self {
        let db = Database::in_memory();
        let clerk = Clerk::new(ISSUER.into(), ORIGIN.into(), keys().1.as_bytes()).unwrap();
        let app = App {
            db: db.clone(),
            clerk: Arc::new(clerk),
            changes: broadcast::channel(8).0,
        };
        Self {
            router: router(app, ORIGIN.parse().unwrap()),
            db,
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

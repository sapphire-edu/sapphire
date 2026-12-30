use super::*;

async fn timetable(app: &TestApp, token: &str, year: i64, code: &str) {
    let lessons: Vec<_> = [
        ("Biology", "11BIO1"),
        ("Physics", code),
        ("English Advanced", ""),
        ("English Standard", "11EST1"),
        ("Secret", "Hidden"),
    ]
    .into_iter()
    .map(|(subject, class)| {
        json!({"dateKey":format!("{year}-03-01"),"subject":subject,
            "classCode":class,"room":"Private Room","teacher":"Private Teacher","startMinutes":500})
    })
    .collect();
    let payload = json!({"schoolYear":year,"timetable":{"lessons":lessons}});
    let result = app
        .send(
            Request::put("/me/data"),
            token,
            json!({"userName":"Student","payload":payload.to_string()}),
        )
        .await;
    assert_eq!(result.status(), StatusCode::NO_CONTENT);
}

async fn settings(app: &TestApp, token: &str, skip: &str) -> Value {
    let data = app.get("/classes", token).await;
    let courses: Vec<_> = data["courses"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["label"] != skip)
        .map(|c| &c["course"])
        .collect();
    json!({"year":data["year"],"excluded":[],"courses":courses,"revision":data["revision"]})
}

#[tokio::test]
async fn class_privacy_and_mutual_confirmation() {
    let app = TestApp::new();
    let a = app.student("alice", "alice_one").await;
    let b = app.student("bobby", "bobby_two").await;
    let year = app.get("/classes", &a).await["year"].as_i64().unwrap();
    timetable(&app, &a, year, "11PHY1").await;
    timetable(&app, &b, year, "11PHY2").await;
    let put = |token, body| app.send(Request::put("/classes"), token, body);
    let first = settings(&app, &a, "Secret").await;
    assert_eq!(
        put(&a, first.clone()).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(put(&a, first).await.status(), StatusCode::CONFLICT);
    assert_eq!(app.get("/classes", &b).await["matches"], json!([]));
    let shared = settings(&app, &b, "English Standard").await;
    assert_eq!(put(&b, shared).await.status(), StatusCode::NO_CONTENT);
    assert_eq!(app.get("/classes", &a).await["matches"], json!([]));
    app.befriend(&a, "alice_one", &b, "bobby_two").await;
    let friendship = app.get("/friends", &a).await["friends"][0]["friendship"].clone();
    let mut excluded = settings(&app, &a, "Secret").await;
    excluded["excluded"] = json!([friendship]);
    assert_eq!(put(&a, excluded).await.status(), StatusCode::NO_CONTENT);
    for token in [&a, &b] {
        assert_eq!(app.get("/classes", token).await["matches"], json!([]));
    }
    let restored = settings(&app, &a, "Secret").await;
    assert_eq!(put(&a, restored).await.status(), StatusCode::NO_CONTENT);
    let data = app.get("/classes", &a).await;
    let pairs = data["matches"].as_array().unwrap();
    assert_eq!(pairs.len(), 3);
    for hidden in ["11PHY2", "Private", "Hidden", "startMinutes"] {
        assert!(!data.to_string().contains(hidden));
    }
    for kind in ["same", "different", "possible"] {
        assert_eq!(pairs.iter().filter(|p| p["kind"] == kind).count(), 1);
    }
    let mut possible = pairs
        .iter()
        .find(|p| p["kind"] == "possible")
        .unwrap()
        .clone();
    possible["confirm"] = json!(true);
    assert_eq!(
        app.send(Request::post("/classes"), &b, possible.clone())
            .await
            .status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        app.send(Request::post("/classes"), &a, possible.clone())
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    let other = app.get("/classes", &b).await;
    let mut reply = other["matches"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["kind"] == "possible")
        .unwrap()
        .clone();
    reply["confirm"] = json!(true);
    assert_eq!(
        app.send(Request::post("/classes"), &b, reply)
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    assert!(
        !app.get("/classes", &a).await["matches"]
            .to_string()
            .contains("possible")
    );
    app.send(Request::delete("/friends/bobby_two"), &a, Value::Null)
        .await;
    assert_eq!(app.get("/classes", &a).await["matches"], json!([]));
    app.befriend(&a, "alice_one", &b, "bobby_two").await;
    assert!(
        app.get("/classes", &a).await["matches"]
            .to_string()
            .contains("possible")
    );
    let mut off = settings(&app, &b, "English Standard").await;
    let restore = off.clone();
    off["courses"] = json!([]);
    assert_eq!(put(&b, off).await.status(), StatusCode::NO_CONTENT);
    assert_eq!(app.get("/classes", &a).await["matches"], json!([]));
    assert_eq!(put(&b, restore).await.status(), StatusCode::CONFLICT);
    let body = settings(&app, &b, "English Standard").await;
    assert_eq!(put(&b, body).await.status(), StatusCode::NO_CONTENT);
    timetable(&app, &b, year, "12PHY4").await;
    assert_eq!(app.get("/classes", &a).await["matches"], json!([]));
    let body = settings(&app, &b, "English Standard").await;
    assert_eq!(put(&b, body).await.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        app.get("/classes", &a).await["matches"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    app.send(Request::put("/friends/bobby_two/block"), &a, Value::Null)
        .await;
    assert_eq!(app.get("/classes", &b).await["matches"], json!([]));
    timetable(&app, &a, year - 1, "11PHY1").await;
    assert_eq!(app.get("/classes", &a).await["courses"], json!([]));
}

use super::*;

impl TestApp {
    async fn study(&self, token: &str, action: Value) -> Value {
        let response = self
            .send(Request::post("/study"), token, action.clone())
            .await;
        assert_eq!(response.status(), StatusCode::OK, "{action}");
        serde_json::from_slice(&to_bytes(response.into_body(), 1024 * 1024).await.unwrap()).unwrap()
    }

    async fn age_study(&self, ms: i64) {
        self.db
            .run_write(move |db| {
                db.execute(
                    "UPDATE study_sessions SET running_since=running_since-?1",
                    [ms],
                )?;
                Ok(())
            })
            .await
            .unwrap();
    }

    async fn invited(&self) -> (String, String, Value, Value) {
        let a = self.student("a", "alice_one").await;
        let b = self.student("b", "bob_two").await;
        self.befriend(&a, "alice_one", &b, "bob_two").await;
        let edge = self.get("/friends", &a).await["friends"][0]["friendship"].clone();
        let state = self
            .study(&a, json!({"action":"create","name":"Group"}))
            .await;
        let id = state["circles"][0]["id"].clone();
        self.study(
            &a,
            json!({"action":"invite","circleId":id,"friendship":edge}),
        )
        .await;
        (a, b, id, edge)
    }
}

fn start(id: &Value) -> Value {
    json!({"action":"start","subject":"Chemistry","assessmentId":"private-link",
        "mode":"countdown","duration":600,"circleId":id})
}

fn join(id: &Value, state: &Value) -> Value {
    json!({"action":"join","userId":state["userId"],"circleId":id,
        "startedAt":state["session"]["startedAt"]})
}

#[tokio::test]
async fn circle_membership_does_not_override_friendships_or_relay_a_hosts_subject() {
    let app = TestApp::new();
    let (a, b, id, _) = app.invited().await;
    let c = app.student("c", "charlie_three").await;
    app.befriend(&a, "alice_one", &c, "charlie_three").await;
    let friends = app.get("/friends", &a).await;
    let edge = &friends["friends"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["username"] == "charlie_three")
        .unwrap()["friendship"];
    let invite = json!({"action":"invite","circleId":id,"friendship":edge});
    app.study(&a, invite.clone()).await;
    let accepted = json!({"action":"accept","circleId":id});
    app.study(&b, accepted.clone()).await;
    let declined = app
        .study(&c, json!({"action":"decline","circleId":id}))
        .await;
    assert_eq!(declined["circles"], json!([]));
    app.study(&a, invite).await;
    app.study(&c, accepted).await;
    let host = app.study(&b, start(&id)).await;
    app.study(&a, join(&id, &host)).await;
    let state = app.get("/study", &c).await;
    assert_eq!(state["live"], json!([]));
    assert!(!state.to_string().contains("bob_two"));
    assert_eq!(
        app.send(Request::post("/study"), &c, join(&id, &host))
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    app.befriend(&b, "bob_two", &c, "charlie_three").await;
    let state = app.get("/study", &c).await;
    assert_eq!(state["live"].as_array().unwrap().len(), 1);
    app.study(&c, join(&id, &host)).await;
    assert_eq!(
        app.send(Request::put("/friends/bob_two/block"), &c, Value::Null)
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    let blocked = app.get("/study", &c).await;
    assert!(blocked["session"].is_null());
    assert_eq!(blocked["live"], json!([]));
    assert_eq!(blocked["circles"].as_array().unwrap().len(), 1);
    assert_eq!(app.get("/study", &a).await["session"]["hostId"], "bob_two");
    let independent = app.study(&c,json!({"action":"start","subject":"French","mode":"pomodoro","duration":1500,"circleId":id})).await;
    app.study(&b, json!({"action":"finish"})).await;
    let state = app.get("/study", &c).await;
    assert_eq!(
        state["session"]["startedAt"],
        independent["session"]["startedAt"]
    );
    assert_eq!(state["session"]["subject"], "French");
    assert_eq!(app.get("/study", &b).await["live"], json!([]));
}

#[tokio::test]
async fn solo_study_is_server_timed_capped_and_private_without_a_profile() {
    let app = TestApp::new();
    let a = token(&claims("solo"));
    assert_eq!(
        app.send(Request::get("/study"), "", Value::Null)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let initial = app.get("/study", &a).await;
    assert!(initial["userId"].is_null());
    assert_eq!(initial["goal"], 0);
    assert_eq!(
        app.study(&a, json!({"action":"goal","goal":25})).await["goal"],
        25
    );
    for action in [
        json!({"action":"goal","goal":1441}),
        json!({"action":"start","mode":"countdown","subject":"Test","duration":0}),
        json!({"action":"start","mode":"stopwatch","subject":"Test","duration":10}),
        json!({"action":"start","mode":"pomodoro","subject":"Test","duration":60,"elapsed":60}),
    ] {
        assert!(
            app.send(Request::post("/study"), &a, action)
                .await
                .status()
                .is_client_error()
        );
    }
    let session = app.study(&a, start(&Value::Null)).await;
    assert!(session["session"]["circleId"].is_null());
    assert_eq!(
        app.send(Request::post("/study"), &a, start(&Value::Null))
            .await
            .status(),
        StatusCode::CONFLICT
    );
    app.age_study(45000).await;
    let paused = app.study(&a, json!({"action":"pause"})).await;
    assert_eq!(paused["session"]["paused"], true);
    app.age_study(999000).await;
    assert_eq!(paused["session"], app.get("/study", &a).await["session"]);
    app.study(&a, json!({"action":"resume"})).await;
    app.age_study(700000).await;
    let done = app.study(&a, json!({"action":"finish"})).await;
    let history = done["history"].as_array().unwrap();
    let compact = app.get("/study?compact=true", &a).await;
    assert!(compact.get("history").is_none());
    assert_eq!(compact["session"], Value::Null);
    assert_eq!(history.len(), 2);
    assert_eq!(history[0]["assessmentId"], "private-link");
    assert_eq!(
        history
            .iter()
            .map(|s| s["seconds"].as_f64().unwrap())
            .sum::<f64>(),
        600.
    );
    app.study(
        &a,
        json!({"action":"start","mode":"stopwatch","subject":"Test","duration":0}),
    )
    .await;
    app.age_study(99999999).await;
    assert_eq!(app.get("/study", &a).await["session"]["elapsed"], 28800.);
    assert_eq!(
        app.send(
            Request::post("/study"),
            &a,
            json!({"action":"finish","startedAt":0})
        )
        .await
        .status(),
        StatusCode::CONFLICT
    );
    app.study(&a, json!({"action":"pause"})).await;
    assert_eq!(
        app.study(&a, json!({"action":"discard"})).await["history"],
        done["history"]
    );
    assert_eq!(
        app.send(Request::delete("/me/data"), &a, Value::Null)
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    let cleared = app.get("/study", &a).await;
    assert_eq!(cleared["history"], json!([]));
    assert_eq!(cleared["goal"], 0);
}

#[tokio::test]
async fn study_circles_require_consent_and_sync_only_actual_participation() {
    let app = TestApp::new();
    let (a, b, id, edge) = app.invited().await;
    let c = app.student("outsider", "other_student").await;
    let host = app.study(&a, start(&id)).await;
    let pending = app.get("/study", &b).await;
    assert_eq!(pending["circles"][0]["status"], "pending");
    assert_eq!(pending["live"], json!([]));
    assert_eq!(app.get("/study", &c).await["circles"], json!([]));
    for (who, action) in [
        (&b, start(&id)),
        (&b, join(&id, &host)),
        (&c, join(&id, &host)),
        (&c, json!({"action":"accept","circleId":id})),
        (&b, json!({"action":"delete","circleId":id})),
        (
            &b,
            json!({"action":"remove","circleId":id,"friendship":edge}),
        ),
    ] {
        assert_eq!(
            app.send(Request::post("/study"), who, action)
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
    }
    app.age_study(90000).await;
    let accepted = app
        .study(&b, json!({"action":"accept","circleId":id}))
        .await;
    assert_eq!(accepted["live"][0]["subject"], "Chemistry");
    assert!(accepted["live"][0].get("assessmentId").is_none());
    let joined = app.study(&b, join(&id, &host)).await;
    assert_eq!(joined["session"]["hostId"], "alice_one");
    assert!(joined["session"]["elapsed"].as_f64().unwrap() >= 90.);
    assert!(joined["session"]["credited"].as_f64().unwrap() < 3.);
    assert!(!joined.to_string().contains("private-link"));
    assert_eq!(
        app.send(Request::post("/study"), &b, json!({"action":"pause"}))
            .await
            .status(),
        StatusCode::CONFLICT
    );
    app.age_study(30000).await;
    app.study(&a, json!({"action":"pause"})).await;
    let follower = app.get("/study", &b).await;
    assert_eq!(follower["session"]["paused"], true);
    assert_eq!(
        follower["session"]["elapsed"],
        follower["live"][0]["elapsed"]
    );
    app.study(&a, json!({"action":"resume"})).await;
    app.age_study(999000).await;
    assert_eq!(app.get("/study", &b).await["live"], json!([]));
    app.study(&a, json!({"action":"discard"})).await;
    let done = app.get("/study", &b).await;
    assert!(done["session"].is_null());
    let seconds = done["history"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["seconds"].as_f64().unwrap())
        .sum::<f64>();
    assert!((507.0..=510.0).contains(&seconds), "{seconds}");
    assert!(!done.to_string().contains("private-link"));
    assert_eq!(app.get("/study", &a).await["history"], json!([]));
}

#[tokio::test]
async fn going_private_gives_followers_their_own_clock_and_cap() {
    let app = TestApp::new();
    let (a, b, id, _) = app.invited().await;
    app.study(&b, json!({"action":"accept","circleId":id}))
        .await;
    let host = app
        .study(
            &a,
            json!({"action":"start","mode":"stopwatch",
        "subject":"Science","duration":0,"circleId":id}),
        )
        .await;
    app.age_study(3600000).await;
    app.study(&b, join(&id, &host)).await;
    app.age_study(30000).await;
    app.study(&a, json!({"action":"pause"})).await;
    let private = app.study(&b, json!({"action":"private"})).await;
    let session = &private["session"];
    assert!(session["hostId"].is_null());
    assert_eq!(session["elapsed"], session["credited"]);
    assert!((30.0..33.0).contains(&session["elapsed"].as_f64().unwrap()));
    app.study(&b, json!({"action":"resume"})).await;
    app.age_study(27000000).await;
    let running = app.get("/study", &b).await;
    assert!((27030.0..27035.0).contains(&running["session"]["elapsed"].as_f64().unwrap()));
    app.age_study(2000000).await;
    let done = app.study(&b, json!({"action":"finish"})).await;
    let total: f64 = done["history"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["seconds"].as_f64().unwrap())
        .sum();
    assert_eq!(total, 28800.);
}

#[tokio::test]
async fn changing_study_access_stops_followers_and_never_revives_sharing() {
    for change in [
        "remove", "leave", "delete", "block", "unfriend", "private", "reset",
    ] {
        let app = TestApp::new();
        let (a, b, id, edge) = app.invited().await;
        app.study(&b, json!({"action":"accept","circleId":id}))
            .await;
        let host = app.study(&b, start(&id)).await;
        app.study(&a, join(&id, &host)).await;
        app.age_study(15000).await;
        match change {
            "block" | "unfriend" | "reset" => {
                let request = match change {
                    "block" => Request::put("/friends/bob_two/block"),
                    "unfriend" => Request::delete("/friends/bob_two"),
                    _ => Request::delete("/me/data"),
                };
                assert_eq!(
                    app.send(request, &a, Value::Null).await.status(),
                    StatusCode::NO_CONTENT
                );
            }
            "remove" => {
                app.study(
                    &a,
                    json!({"action":"remove","circleId":id,"friendship":edge}),
                )
                .await;
            }
            "private" => {
                app.study(&b, json!({"action":"private"})).await;
            }
            _ => {
                app.study(
                    if change == "leave" { &b } else { &a },
                    json!({"action":change,"circleId":id}),
                )
                .await;
            }
        }
        let follower = app.get("/study", &a).await;
        assert_eq!(follower["live"], json!([]), "{change}");
        assert!(follower["session"].is_null(), "{change}");
        if change != "reset" {
            assert!(
                follower["history"][0]["seconds"].as_f64().unwrap() >= 15.,
                "{change}"
            );
        } else {
            assert_eq!(follower["history"], json!([]));
        }
        let host = app.get("/study", &b).await;
        assert_eq!(host["session"]["subject"], "Chemistry");
        assert!(host["session"]["circleId"].is_null(), "{change}");
        if change != "private" {
            assert_eq!(host["circles"], json!([]), "{change}");
        }
    }
}

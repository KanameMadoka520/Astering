use super::*;
const SHARES: &str = "/api/v2/ai/connection-shares";

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "uses an isolated .81 schema with encrypted synthetic settings"]
async fn sharing_and_credential_boundaries() {
    isolated(run).await
}

async fn checked(app: &Router, auth: &str, v: &Value, version: &str) -> u16 {
    let request = Request::builder()
        .method("POST")
        .uri(SETTINGS)
        .header("content-type", "application/json")
        .header("x-astering-settings-version", version)
        .header("authorization", auth)
        .body(Body::from(v.to_string()))
        .unwrap();
    let result = app.clone().oneshot(request).await.unwrap();
    result.status().as_u16()
}

fn recipient(id: i64) -> Value {
    json!({"id":id,"username":format!("synthetic-{id}")})
}

async fn run(db: PgPool, _: String) {
    prep(&db).await;
    sqlx::query(
        "CREATE TABLE ai_connection_shares (LIKE public.ai_connection_shares INCLUDING ALL)",
    )
    .execute(&db)
    .await
    .unwrap();
    let lab = Lab::new();
    let identity = Identity::new(
        db.clone(),
        IdentityConfig::new(
            Uuid::new_v4().simple().to_string(),
            "https://synthetic.example.test/",
        )
        .unwrap(),
    );
    let app = Router::new().nest(
        "/api/v2",
        identity.router().merge(lab.1.configured(
            identity.clone(),
            vec![A.0],
            Arc::new(TestTools {
                catalog_owner: Some(Owner(73)),
                ..Default::default()
            }),
            Arc::new(Fixture),
        )),
    );
    let a = user(&db, &app, A, true).await;
    let b = user(&db, &app, B, false).await;
    let c = user(&db, &app, Owner(73), true).await;
    let d = user(&db, &app, Owner(74), false).await;
    let empty = api(&app, &b, "GET", SETTINGS, Value::Null, 200).await;
    assert!(empty.get("shared_connections").is_none() && empty.get("persona").is_none());
    for input in [
        "connection_id=missing&version=1".to_string(),
        format!("connection_id=&version={}", "a".repeat(64)),
        format!(
            "connection_id={}&version={}",
            "x".repeat(81),
            "a".repeat(64)
        ),
    ] {
        let path = format!("{SHARES}?{input}");
        for (actor, status) in [("", 401), (a.as_str(), 422), (b.as_str(), 422)] {
            api(&app, actor, "GET", &path, Value::Null, status).await;
        }
    }
    let providers = api(
        &app,
        &a,
        "GET",
        "/api/v2/ai/speech/providers",
        Value::Null,
        200,
    )
    .await;
    assert_eq!(providers.as_array().unwrap().len(), 7);
    let mut presets = vec![];
    for p in providers.as_array().unwrap() {
        for m in p["models"].as_array().unwrap() {
            presets.push(json!({"id":format!("asr-{}",presets.len()),"kind":"transcription","protocol":m["protocol"],"name":m["name"],"model":m["id"],"base_url":m["base_url"],"speech":{"provider":p["id"]}}))
        }
    }
    assert_eq!(presets.len(), 13);
    api(
        &app,
        &c,
        "POST",
        SETTINGS,
        json!({"connections":presets}),
        200,
    )
    .await;
    let cfg = json!({"preferences":{"revision":8},"voice_aliases":{"future":"never-export"},"future_private":"never-export"});
    settings(&lab, A)
        .save_settings(serde_json::to_vec(&cfg).unwrap(), || Ok(()))
        .unwrap();
    let mut body = json!({"assistant":"chat","persona":"none","transcription":"asr","connections":[
        {"id":"chat","name":"Share","input_types":["text","image"],"model":"lab","api_key":"never-export","kind":"chat","base_url":"https://synthetic.example.test/owner/v1/","web_search_protocol":"openai-chat"},
        {"id":"asr","name":"Speech","api_key":"never-export","kind":"transcription","protocol":"qwen-asr-realtime",
         "base_url":"wss://{workspace_id}.example.test/v1","speech":{"workspace_id":"owner-only","hotwords":["Aster"]},"model":"realtime"}]});
    let res = api(&app, &a, "POST", SETTINGS, body.clone(), 200).await;
    assert_eq!(res["preferences"]["revision"], 8);
    assert_eq!(res["persona"], "none");
    assert_eq!(res["connections"][0]["protocol"], "openai-chat");
    assert_eq!(res["connections"][1]["has_key"], true);
    let controls = &res["share_controls"];
    assert_eq!(controls.as_array().unwrap().len(), 2);
    let version = controls[0]["version"].as_str().unwrap();
    let search = format!("{SHARES}?connection_id=chat&version={version}");
    let query = format!("{search}&shared_only=true");
    let list = api(
        &app,
        &a,
        "GET",
        &format!("{search}&page=2&per_page=1"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(list["total"], 3);
    assert_eq!(list["total_pages"], 3);
    assert_eq!(list["items"][0]["id"], 73);
    assert!(!list.to_string().contains("email"));
    let none = api(
        &app,
        &a,
        "GET",
        &format!("{search}&q=example.test"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(none["total"], 0);
    api(&app, &c, "GET", &query, Value::Null, 403).await;
    api(&app, &b, "GET", &query, Value::Null, 403).await;
    let grant = json!({"connection_id":"chat","version":version,"recipients":[recipient(B.0),recipient(73)],"days":0,"allow_automations":true});
    api(&app, &b, "POST", SHARES, grant.clone(), 403).await;
    api(&app, &c, "POST", SHARES, grant.clone(), 403).await;
    let mut wrong = grant.clone();
    wrong["recipients"][1]["username"] = "stale".into();
    api(&app, &a, "POST", SHARES, wrong, 409).await;
    let mut dup = grant.clone();
    dup["recipients"][1] = recipient(B.0);
    api(&app, &a, "POST", SHARES, dup, 422).await;
    let mut bad = grant.clone();
    bad["recipients"][1] = recipient(A.0);
    api(&app, &a, "POST", SHARES, bad, 422).await;
    let mut speech = grant.clone();
    speech["connection_id"] = "asr".into();
    speech["version"] = controls[1]["version"].clone();
    api(&app, &a, "POST", SHARES, speech.clone(), 409).await;
    assert_eq!(
        api(&app, &a, "GET", &query, Value::Null, 200).await["total"],
        0
    );
    assert_eq!(
        api(&app, &a, "POST", SHARES, grant.clone(), 201).await["added"],
        2
    );
    let mut partial = grant.clone();
    partial["recipients"][1] = recipient(74);
    api(&app, &a, "POST", SHARES, partial, 409).await;
    let people = api(&app, &a, "GET", &query, Value::Null, 200).await;
    assert_eq!(people["total"], 2);
    let first = people["items"][0]["grant_id"].as_str().unwrap();
    let available = api(&app, &b, "GET", SETTINGS, Value::Null, 200).await;
    assert!(available["share_controls"].is_null());
    assert_eq!(
        available["shared_connections"][0]["allow_automations"],
        true
    );
    assert_eq!(
        available["shared_connections"][0]["host"],
        "synthetic.example.test"
    );
    assert!(!available.to_string().contains("/owner"));
    let shared_id = format!("shared-{first}");
    assert_eq!(available["shared_connections"][0]["id"], shared_id);
    api(
        &app,
        &b,
        "POST",
        SETTINGS,
        json!({"connections":[],"assistant":shared_id}),
        200,
    )
    .await;
    let revoke = format!("{SHARES}/{first}");
    api(&app, &c, "DELETE", &revoke, Value::Null, 403).await;
    sqlx::query("UPDATE users SET status=1 WHERE id=$1")
        .bind(B.0)
        .execute(&db)
        .await
        .unwrap();
    let disabled = api(&app, &a, "GET", &query, Value::Null, 200).await;
    assert_eq!(disabled["items"][0]["available"], false);
    sqlx::query("UPDATE users SET status=0 WHERE id=$1")
        .bind(B.0)
        .execute(&db)
        .await
        .unwrap();
    sqlx::query("UPDATE ai_connection_shares SET expires_at=now()-interval '1 minute' WHERE id=$1")
        .bind(first)
        .execute(&db)
        .await
        .unwrap();
    let mut timed = grant.clone();
    timed["days"] = 1.into();
    timed["recipients"] = json!([recipient(B.0)]);
    api(&app, &a, "POST", SHARES, timed, 201).await;
    api(&app, &a, "DELETE", &revoke, Value::Null, 404).await;
    let fresh = api(&app, &a, "GET", &query, Value::Null, 200).await;
    let next = fresh["items"][0]["grant_id"].as_str().unwrap();
    assert_ne!(next, first);
    assert!(
        api(&app, &a, "GET", SETTINGS, Value::Null, 200).await["share_controls"][0]["next_expiry"]
            .is_string()
    );
    api(
        &app,
        &a,
        "DELETE",
        &format!("{SHARES}/{next}"),
        Value::Null,
        204,
    )
    .await;
    assert!(
        api(&app, &b, "GET", SETTINGS, Value::Null, 200)
            .await
            .get("shared_connections")
            .is_none()
    );
    api(
        &app,
        &b,
        "POST",
        SETTINGS,
        json!({"connections":[],"assistant":shared_id}),
        200,
    )
    .await;
    speech["allow_automations"] = false.into();
    api(&app, &a, "POST", SHARES, speech, 201).await;
    let speech_set = api(&app, &b, "GET", SETTINGS, Value::Null, 200).await;
    assert!(!speech_set.to_string().contains("owner-only"));
    assert!(!speech_set.to_string().contains("workspace_id"));
    assert_eq!(
        speech_set["shared_connections"][0]["protocol"],
        "qwen-asr-realtime"
    );

    for c in body["connections"].as_array_mut().unwrap() {
        c.as_object_mut().unwrap().remove("api_key");
    }
    body["connections"][0]["name"] = "Renamed".into();
    let mut copied = body["connections"][0].clone();
    copied["id"] = "copy".into();
    copied["copy_key_from"] = "chat".into();
    body["connections"].as_array_mut().unwrap().push(copied);
    for (index, field, value) in [
        (0, "base_url", json!("https://other.invalid")),
        (0, "web_search_base_url", json!("https://other.invalid")),
        (
            1,
            "speech",
            json!({"workspace_id":"owner-only","disabled":true}),
        ),
        (2, "copy_key_from", json!(shared_id)),
        (2, "protocol", json!("anthropic")),
        (
            2,
            "base_url",
            json!("https://synthetic.example.test/different"),
        ),
        (2, "api_key", json!("never-export")),
        (2, "id", json!("shared-fake")),
        (2, "max_output_tokens", json!(9007199254740992_u64)),
        (2, "input_types", json!(["image"])),
        (2, "resolved", json!({"input_types":["text"]})),
    ] {
        let mut bad = body.clone();
        bad["connections"][index][field] = value;
        // A live grant blocks a new provider before key inheritance. A
        // cross-origin search URL is invalid even for a private connection.
        if index == 0 && field == "base_url" {
            let blocked = api(&app, &a, "POST", SETTINGS, bad, 409).await;
            assert_eq!(blocked["detail"], "ai_shared_destination_changed");
        } else {
            api(&app, &a, "POST", SETTINGS, bad, 422).await;
        }
    }
    let mut injection = body.clone();
    injection["share_sources"] = json!({"chat":first});
    api(&app, &a, "POST", SETTINGS, injection, 422).await;
    let update = api(&app, &a, "POST", SETTINGS, body.clone(), 200).await;
    assert_eq!(update["share_controls"][0]["count"], 1);
    assert_eq!(update["connections"][2]["has_key"], true);
    assert_eq!(update["connections"][1]["has_key"], true);
    api(&app, &a, "GET", &query, Value::Null, 409).await;
    api(&app, &a, "POST", SHARES, grant, 409).await;
    let saved: Value = serde_json::from_slice(&settings(&lab, A).load_settings().unwrap()).unwrap();
    assert_eq!(saved["connections"][2]["api_key"], "never-export");
    assert!(saved["connections"][2]["copy_key_from"].is_null());
    assert_eq!(saved["voice_aliases"], cfg["voice_aliases"]);
    assert_eq!(saved["future_private"], cfg["future_private"]);
    body["connections"][2]
        .as_object_mut()
        .unwrap()
        .remove("copy_key_from");
    let revision = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(SETTINGS)
                .header("authorization", &a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap()
        .headers()["x-astering-settings-version"]
        .to_str()
        .unwrap()
        .to_owned();
    let recipient_cfg = api(&app, &c, "GET", SETTINGS, Value::Null, 200).await;
    let borrowed = &recipient_cfg["shared_connections"][0];
    assert_eq!(borrowed["name"], "Renamed");
    assert!(!recipient_cfg.to_string().contains("never-export"));
    let old_id = borrowed["id"].as_str().unwrap();
    let voice_id = speech_set["shared_connections"][0]["id"].as_str().unwrap();
    let review = update["share_controls"][0]["version"].as_str().unwrap();
    let mut share_more = json!({"connection_id":"chat","version":review,
        "recipients":[recipient(B.0),recipient(74)],"days":7,"allow_automations":false});
    api(&app, &a, "POST", SHARES, share_more.clone(), 201).await;
    let outsider = user(&db, &app, Owner(75), false).await;
    let mut everyone = Vec::new();
    for who in [&b, &c, &d] {
        let current = api(&app, who, "GET", SETTINGS, Value::Null, 200).await;
        let chat = current["shared_connections"]
            .as_array()
            .unwrap()
            .iter()
            .find(|share| share["kind"] == "chat")
            .unwrap();
        let id = chat["id"].as_str().unwrap();
        api(&app, who, "POST", SETTINGS, json!({"assistant":id}), 200).await;
        api(
            &app,
            who,
            "POST",
            PREFS,
            json!({"default_profile":"custom-share","profiles":[{
                "id":"custom-share","name":"Shared scenario","options":{
                    "connection_id":id,"mode":"read","approval":"smart","tool_modules":{"notes":"read"},
                    "max_rounds":2,"max_operations":5,"timeout_seconds":10
                }
            }]}),
            200,
        )
        .await;
        everyone.push((who, chat.clone()));
    }
    let mut altered = body.clone();
    altered["connections"][0]["model"] = "new-model".into();
    altered["connections"][0]["non_streaming"] = true.into();
    altered["connections"][0]["input_types"] = json!(["text"]);
    altered["connections"][0]["context_window"] = 32768.into();
    altered["connections"][0]["max_output_tokens"] = 4096.into();
    altered["connections"][0]["auto_compact_tokens"] = 24000.into();
    altered["connections"][0]["web_search_model"] = "new-search-model".into();
    altered["connections"][1]["model"] = "updated-recognizer".into();
    altered["connections"][1]["speech"]["hotwords"] = json!(["Updated"]);
    let (a1, a2) = tokio::join!(
        checked(&app, &a, &altered, &revision),
        checked(&app, &a, &altered, &revision)
    );
    assert!(matches!((a1, a2), (200, 409) | (409, 200)));
    share_more["recipients"] = json!([recipient(75)]);
    api(&app, &a, "POST", SHARES, share_more, 409).await;
    api(
        &app,
        &a,
        "GET",
        &format!("{SHARES}?connection_id=chat&version={review}"),
        Value::Null,
        409,
    )
    .await;
    for (who, previous) in everyone {
        let refreshed = api(&app, who, "GET", SETTINGS, Value::Null, 200).await;
        let current = refreshed["shared_connections"]
            .as_array()
            .unwrap()
            .iter()
            .find(|share| share["kind"] == "chat")
            .unwrap();
        for field in ["id", "expires_at", "allow_automations"] {
            assert_eq!(current[field], previous[field]);
        }
        assert_eq!(current["model"], "new-model");
        assert_eq!(current["non_streaming"], true);
        assert_eq!(current["resolved"]["max_output_tokens"], 4096);
        assert_eq!(current["resolved"]["input_types"], json!(["text"]));
        assert_eq!(current["web_search_protocol"], "openai-chat");
        assert_eq!(refreshed["assistant"], previous["id"]);
        assert_eq!(refreshed["preferences"]["default_profile"], "custom-share");
        assert_eq!(
            refreshed["preferences"]["profiles"][0]["options"]["connection_id"],
            previous["id"]
        );
        assert_eq!(
            refreshed["preferences"]["profiles"][0]["options"]["tool_modules"]["notes"],
            "read"
        );
    }
    let chat = api(&app, &c, "POST", BASE, json!({"title":"kept-source"}), 201).await;
    let path = format!("{BASE}/{}", chat["id"].as_str().unwrap());
    let send = format!("{path}/messages");
    api(
        &app,
        &c,
        "POST",
        &send,
        json!({"request_id":Uuid::new_v4(),"message":"Use the current shared model"}),
        201,
    )
    .await;
    let called = wait_for(&app, &c, &path, "completed").await;
    assert_eq!(called["result"]["requested_model"], "new-model");

    for (index, field, value) in [
        (0, "base_url", json!("https://new-upstream.invalid/changed")),
        (
            0,
            "web_search_base_url",
            json!("https://synthetic.example.test/search"),
        ),
        (0, "web_search_protocol", json!("openai-responses")),
        (0, "protocol", json!("openai-responses")),
        (1, "speech", json!({"workspace_id":"changed"})),
    ] {
        let mut moved = altered.clone();
        moved["connections"][index][field] = value;
        let blocked = api(&app, &a, "POST", SETTINGS, moved, 409).await;
        assert_eq!(blocked["detail"], "ai_shared_destination_changed");
    }
    let mut changed_kind = altered.clone();
    changed_kind["connections"][0]["kind"] = "transcription".into();
    changed_kind["connections"][0]["protocol"] = "openai-transcription".into();
    changed_kind["connections"][0]["web_search_protocol"] = "".into();
    let blocked = api(&app, &a, "POST", SETTINGS, changed_kind, 409).await;
    assert_eq!(blocked["detail"], "ai_shared_destination_changed");
    let current = api(&app, &a, "GET", SETTINGS, Value::Null, 200).await;
    assert_eq!(
        current["connections"][0]["base_url"],
        "https://synthetic.example.test/owner/v1"
    );
    assert_eq!(current["share_controls"][0]["count"], 3);
    assert_eq!(
        current["connections"][0]["web_search_model"],
        "new-search-model"
    );

    sqlx::query("UPDATE ai_connection_shares SET expires_at=now() AT TIME ZONE 'UTC' - interval '1 minute' WHERE owner_id=$1 AND recipient_id=$2")
        .bind(A.0)
        .bind(74_i64)
        .execute(&db)
        .await
        .unwrap();

    altered["connections"][1]["speech"]["disabled"] = true.into();
    altered["transcription"] = "".into();
    let paused = api(&app, &a, "POST", SETTINGS, altered.clone(), 200).await;
    let voice_control = &paused["share_controls"][1];
    assert_eq!(voice_control["count"], 2);
    assert_eq!(voice_control["revoke_only"], true);
    let paused_query = format!(
        "{SHARES}?connection_id=asr&version={}&shared_only=true",
        voice_control["version"].as_str().unwrap()
    );
    let paused_grants = api(&app, &a, "GET", &paused_query, Value::Null, 200).await;
    api(
        &app,
        &a,
        "POST",
        SHARES,
        json!({"connection_id":"asr","version":voice_control["version"],
        "recipients":[recipient(75)],"days":7,"allow_automations":false}),
        409,
    )
    .await;
    api(
        &app,
        &a,
        "DELETE",
        &format!(
            "{SHARES}/{}",
            paused_grants["items"][1]["grant_id"].as_str().unwrap()
        ),
        Value::Null,
        204,
    )
    .await;
    let paused_reader = api(&app, &b, "GET", SETTINGS, Value::Null, 200).await;
    assert_eq!(
        paused_reader["shared_connections"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(paused_reader["shared_connections"][0]["kind"], "chat");
    altered["connections"][1]["speech"]["disabled"] = false.into();
    altered["connections"][0]["name"] = "Edited again".into();
    api(&app, &a, "POST", SETTINGS, altered, 200).await;
    let restarted = api(&app, &b, "GET", SETTINGS, Value::Null, 200).await;
    assert!(
        restarted["shared_connections"]
            .as_array()
            .unwrap()
            .iter()
            .any(|share| share["id"] == voice_id && share["model"] == "updated-recognizer")
    );
    let revoked = api(&app, &c, "GET", SETTINGS, Value::Null, 200).await;
    assert_eq!(revoked["shared_connections"].as_array().unwrap().len(), 1);
    let expired = api(&app, &d, "GET", SETTINGS, Value::Null, 200).await;
    assert!(expired["shared_connections"].is_null());
    let unshared = api(&app, &outsider, "GET", SETTINGS, Value::Null, 200).await;
    assert!(unshared["shared_connections"].is_null());

    api(
        &app,
        &a,
        "POST",
        SETTINGS,
        json!({"connections":[body["connections"][2]]}),
        200,
    )
    .await;
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM ai_connection_shares")
            .fetch_one(&db)
            .await
            .unwrap(),
        0
    );
    api(
        &app,
        &c,
        "POST",
        &send,
        json!({"request_id":Uuid::new_v4(),"connection_id":old_id,"message":"must not send"}),
        400,
    )
    .await;
    let unchanged = api(&app, &c, "GET", &path, Value::Null, 200).await;
    assert_eq!(unchanged["turns"].as_array().unwrap().len(), 1);
    body["connections"][0]["api_key"] = "never-export".into();
    body["connections"][1]["api_key"] = "never-export".into();
    api(&app, &a, "POST", SETTINGS, body, 200).await;
    assert!(
        api(&app, &c, "GET", SETTINGS, Value::Null, 200)
            .await
            .get("shared_connections")
            .is_none()
    );
}

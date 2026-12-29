use super::*;
const PLANS: &str = "/api/v2/ai/automations";
#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
#[ignore = "uses a disposable .81 schema with no external model or notification destinations"]
async fn shared_model_and_private_schedule() {
    isolated(check).await
}
async fn terminal(app: &Router, auth: &str, path: &str, id: &Value) -> Value {
    let url = format!("{path}/runs/{}", id.as_str().unwrap());
    for _ in 0..160 {
        let row = api(app, auth, "GET", &url, Value::Null, 200).await;
        if row["status"] != "running" && row["notification_status"] != "unknown" {
            return row;
        }
        tokio::time::sleep(Duration::from_millis(80)).await
    }
    panic!("automation did not stop")
}
async fn check(db: PgPool, _: String) {
    prep(&db).await;
    for table in ["ai_connection_shares", "notifications"] {
        sqlx::QueryBuilder::<sqlx::Postgres>::new("CREATE TABLE ")
            .push(table)
            .push(" (LIKE public.")
            .push(table)
            .push(" INCLUDING ALL)")
            .build()
            .execute(&db)
            .await
            .unwrap();
    }
    sqlx::query("CREATE SEQUENCE test_notice_seq")
        .execute(&db)
        .await
        .unwrap();
    sqlx::query("ALTER TABLE notifications ALTER COLUMN id SET DEFAULT nextval('test_notice_seq')")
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
            Arc::new(TestTools::default()),
            Arc::new(Fixture),
        )),
    );
    let a = user(&db, &app, A, true).await;
    let b = user(&db, &app, B, false).await;
    for path in [
        format!("{PLANS}/{}", 1),
        format!("{PLANS}/{}/runs/1", Uuid::new_v4()),
    ] {
        for (actor, status) in [("", 401), (a.as_str(), 422), (b.as_str(), 422)] {
            api(&app, actor, "GET", &path, Value::Null, status).await;
        }
    }
    let source = Uuid::new_v4();
    let grant = Uuid::new_v4();
    let cfg = json!({"assistant":"own","connections":[{"id":"own","name":"Share","protocol":"openai-chat","model":"lab","api_key":"never-export","kind":"chat","base_url":"https://synthetic.example.test/v1"}],"share_sources":{"own":source}});
    settings(&lab, A)
        .save_settings(serde_json::to_vec(&cfg).unwrap(), || Ok(()))
        .unwrap();
    sqlx::query("INSERT INTO ai_connection_shares(id,owner_id,recipient_id,source_id,created,allow_automations) VALUES($1,$2,$3,$4,now(),false)")
      .bind(grant.to_string()).bind(A.0).bind(B.0).bind(source.to_string()).execute(&db).await.unwrap();
    let mut options = json!(
        astering_agent_runtime::Options::default()
            .normalized()
            .unwrap()
    );
    options["connection_id"] = format!("shared-{grant}").into();
    options["approval"] = "unattended".into();
    let mut spec = json!({"title":"Daily briefing","enabled":false,"kind":"agent","prompt":"wait",
        "schedule":{"kind":"daily","time":"09:15"},"timezone":"Asia/Shanghai","options":options,"notify_on_success":true,"notify_on_failure":false});
    let row = api(&app, &b, "POST", PLANS, spec.clone(), 201).await;
    let path = format!("{PLANS}/{}", row["id"].as_str().unwrap());
    let run = format!("{path}/run");
    let input = || json!({"request_id":Uuid::new_v4()});
    api(&app, &a, "GET", &path, Value::Null, 404).await;
    let denied = api(&app, &b, "POST", &run, input(), 201).await;
    let summary = terminal(&app, &b, &path, &denied["id"]).await;
    assert_eq!(summary["status"], "failed");
    assert_eq!(summary["conversation_id"], "");
    assert_eq!(summary["error_code"], "MODEL_AUTOMATION_DENIED");
    assert_eq!(
        api(&app, &b, "GET", BASE, Value::Null, 200).await["total"],
        0
    );
    sqlx::query("UPDATE ai_connection_shares SET allow_automations=true")
        .execute(&db)
        .await
        .unwrap();
    let key = input();
    let (one, two) = tokio::join!(
        api(&app, &b, "POST", &run, key.clone(), 201),
        api(&app, &b, "POST", &run, key, 201)
    );
    assert_eq!(one["id"], two["id"]);
    spec["expected_revision"] = 1.into();
    spec["prompt"] = "do not substitute an active prompt".into();
    api(&app, &b, "PUT", &path, spec.clone(), 200).await;
    let done = terminal(&app, &b, &path, &one["id"]).await;
    assert_eq!(done["status"], "succeeded", "{}", done["error_code"]);
    assert_eq!(done["automation_revision"], 1);
    assert_eq!(done["notification_status"], "sent");
    let chat = format!("{BASE}/{}", done["conversation_id"].as_str().unwrap());
    let detail = api(&app, &b, "GET", &chat, Value::Null, 200).await;
    assert!(detail["turns"][0].to_string().contains("已完成 wait"));
    api(&app, &a, "GET", &chat, Value::Null, 404).await;
    let notice=sqlx::query_scalar::<_,String>("SELECT notification::text FROM notifications WHERE name='ai.automation' AND notifiable_id=$1").bind(B.0).fetch_one(&db).await.unwrap();
    assert!(!notice.contains("wait") && !notice.contains("never-export"));
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM sessions WHERE device_info LIKE 'Astering automation/%'"
        )
        .fetch_one(&db)
        .await
        .unwrap(),
        0
    );
    let mut ask = spec.clone();
    ask["prompt"] = "clarify-fixture".into();
    ask["expected_revision"] = 2.into();
    api(&app, &b, "PUT", &path, ask, 200).await;
    let asked = api(&app, &b, "POST", &run, input(), 201).await;
    let waiting = terminal(&app, &b, &path, &asked["id"]).await;
    assert_eq!(
        waiting["status"], "needs_attention",
        "{}",
        waiting["error_code"]
    );
    let query = format!("{BASE}/{}", waiting["conversation_id"].as_str().unwrap());
    assert_eq!(
        api(&app, &b, "GET", &query, Value::Null, 200).await["turns"][0]["status"],
        "awaiting_input"
    );
    sqlx::query("UPDATE ai_connection_shares SET allow_automations=false")
        .execute(&db)
        .await
        .unwrap();
    let denied = api(&app, &b, "POST", &run, input(), 201).await;
    let revoked = terminal(&app, &b, &path, &denied["id"]).await;
    assert_eq!(revoked["error_code"], "MODEL_AUTOMATION_DENIED");
    assert_eq!(revoked["conversation_id"], "");
    api(
        &app,
        &b,
        "DELETE",
        &path,
        json!({"expected_revision":3}),
        204,
    )
    .await;
    api(&app, &b, "GET", &chat, Value::Null, 200).await;
    api(&app, &b, "GET", &query, Value::Null, 200).await;
    assert_eq!(
        api(&app, &b, "GET", BASE, Value::Null, 200).await["total"],
        2
    );
}

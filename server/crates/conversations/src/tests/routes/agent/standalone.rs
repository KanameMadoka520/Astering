use super::*;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "uses an isolated .81 schema, authenticated accounts and local model"]
async fn standalone_restart() {
    isolated(check).await
}

async fn check(db: PgPool, _: String) {
    let h = harness(&db).await;
    // Rebuild every in-memory lease and response table. The authenticated
    // session, encrypted storage and the mock write counter survive.
    let endpoint = "/api/v2/ai/run";
    let key = Uuid::new_v4().to_string();
    let command = json!({"request_id":key,"connection_id":h.shared,"message":"move","mode":"write",
       "approval":"unattended","write_project_ids":[4]});
    let ack = api(&h.app, &h.b, "POST", endpoint, command.clone(), 200).await;
    assert_eq!(h.tools.calls.lock().len(), 1);
    let mut altered = command.clone();
    altered["message"] = "different".into();
    api(&reopen(&h), &h.b, "POST", endpoint, altered, 409).await;
    let restarted = reopen(&h);
    let replay = api(&restarted, &h.b, "POST", endpoint, command.clone(), 200).await;
    assert_eq!(ack, replay);
    assert!(!replay.to_string().contains("never-export"));
    assert_eq!(h.tools.calls.lock().len(), 1);
    // A surviving grant ID alone does not bind an upstream selection.
    for field in ["model", "base_url"] {
        let mut changed = h.cfg.clone();
        changed["connections"][0][field] = if field == "model" {
            "different-model".into()
        } else {
            "https://synthetic.example.test/different/v1".into()
        };
        settings(&h.lab, A)
            .save_settings(serde_json::to_vec(&changed).unwrap(), || Ok(()))
            .unwrap();
        api(&reopen(&h), &h.b, "POST", endpoint, command.clone(), 409).await;
    }
    settings(&h.lab, A)
        .save_settings(serde_json::to_vec(&h.cfg).unwrap(), || Ok(()))
        .unwrap();
    let name = format!("synthetic-{}", B.0);
    let login = api(
        &h.app,
        "",
        "POST",
        "/api/v2/login",
        json!({"username":name,"password":name}),
        200,
    )
    .await;
    let other = format!("Bearer {}", login["token"].as_str().unwrap());
    api(&reopen(&h), &other, "POST", endpoint, command.clone(), 409).await;
    api(&reopen(&h), &h.c, "POST", endpoint, command.clone(), 400).await;
    let unconfigured = json!({"request_id":key,"message":"move"});
    let unavailable = api(
        &reopen(&h),
        &h.c,
        "POST",
        endpoint,
        unconfigured.clone(),
        200,
    )
    .await;
    assert_eq!(unavailable["error_code"], "CONNECTION_UNAVAILABLE");
    assert_eq!(
        api(&reopen(&h), &h.c, "POST", endpoint, unconfigured, 200).await,
        unavailable
    );
    // A published marker must never be treated as grounds to launch a
    // second write. Simulate damage after the process delivered its response.
    let folder = h
        .lab
        .0
        .path()
        .join(".tcymc-ai/conversations")
        .join(B.0.to_string())
        .join(".run-receipts");
    let file = std::fs::read_dir(folder)
        .unwrap()
        .map(|row| row.unwrap())
        .find(|row| row.file_name().len() == 64)
        .unwrap()
        .path();
    let sealed = std::fs::read(&file).unwrap();
    std::fs::remove_file(&file).unwrap();
    for service in [&h.app, &restarted] {
        let response = api(service, &h.b, "POST", endpoint, command.clone(), 503).await;
        assert_eq!(response["detail"], "conversation_outcome_unknown");
    }
    std::fs::write(&file, b"broken").unwrap();
    for service in [&h.app, &reopen(&h)] {
        let response = api(service, &h.b, "POST", endpoint, command.clone(), 503).await;
        assert_eq!(response["detail"], "conversation_outcome_unknown");
    }
    std::fs::write(&file, &sealed).unwrap();
    assert_eq!(
        api(&h.app, &h.b, "POST", endpoint, command.clone(), 200).await,
        ack
    );
    assert_eq!(h.tools.calls.lock().len(), 1);
    sqlx::query("DELETE FROM ai_connection_shares WHERE id=$1")
        .bind(h.grant.to_string())
        .execute(&db)
        .await
        .unwrap();
    api(&reopen(&h), &h.b, "POST", endpoint, command, 400).await;
    assert_eq!(h.tools.calls.lock().len(), 1);
}

fn reopen(h: &Harness) -> Router {
    let dir = Directory::new(h.lab.0.path(), SECRET, 4).unwrap();
    let service = dir.configured(
        h.identity.clone(),
        vec![A.0],
        h.tools.clone(),
        Arc::new(Fixture),
    );
    Router::new().nest("/api/v2", h.identity.router().merge(service))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "uses isolated .81 schema and local write barrier"]
async fn standalone_restart_after_disconnect() {
    isolated(disconnect).await
}

async fn disconnect(db: PgPool, _: String) {
    let h = harness(&db).await;
    let endpoint = "/api/v2/ai/run";
    let command = json!({"request_id":Uuid::new_v4(),"connection_id":h.shared,"message":"move","mode":"write",
       "approval":"unattended","write_project_ids":[4]});
    let fence = Arc::new(WriteFence::default());
    *h.tools.fence.lock() = Some(fence.clone());
    let interrupted = tokio::spawn({
        let app = h.app.clone();
        let token = h.b.clone();
        let request = command.clone();
        async move { api(&app, &token, "POST", endpoint, request, 200).await }
    });
    let pause = Duration::from_secs(8);
    tokio::time::timeout(pause, fence.entered.notified())
        .await
        .unwrap();
    interrupted.abort();
    assert!(interrupted.await.is_err_and(|e| e.is_cancelled()));
    // The server detached the tool. A retry in this process sees an
    // active entry. A second process can only see the advisory lease.
    api(&h.app, &h.b, "POST", endpoint, command.clone(), 409).await;
    api(&reopen(&h), &h.b, "POST", endpoint, command.clone(), 429).await;
    assert_eq!(h.tools.calls.lock().len(), 1);
    fence.settle.notify_one();
    // Wait for the worker to finish publishing its status. Never inspect
    // production storage or mutate this status from the fixture.
    tokio::time::timeout(pause, async {
        let key = crate::storage::Key::from_secret(SECRET).unwrap();
        let files = crate::storage::commands::open(h.lab.0.path(), &key, B, false).unwrap();
        loop {
            let ready = crate::storage::commands::cleanup(&files, chrono::Utc::now().timestamp());
            if ready != Err(Error::Busy) {
                ready.unwrap();
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let result = api(&reopen(&h), &h.b, "POST", endpoint, command.clone(), 200).await;
    assert_eq!(result["error_code"], "WRITE_UNCERTAIN");
    assert_eq!(
        api(&h.app, &h.b, "POST", endpoint, command, 200).await,
        result
    );
    assert!(
        result["operations"]
            .as_array()
            .unwrap()
            .iter()
            .any(|op| op["status"] == "unknown")
    );
    assert_eq!(h.tools.calls.lock().len(), 1);
}

mod interruption;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "uses isolated .81 schema and account cleanup marker"]
async fn standalone_retirement() {
    isolated(retire).await
}

async fn retire(db: PgPool, _: String) {
    let h = harness(&db).await;
    let endpoint = "/api/v2/ai/run";
    let key = Uuid::new_v4();
    let command = json!({"request_id":key,"connection_id":h.shared,"message":"move","mode":"write",
       "approval":"unattended","write_project_ids":[4]});
    let other = json!({"request_id":key,"message":"move"});
    let setup = api(&h.app, &h.c, "POST", endpoint, other.clone(), 200).await;
    sqlx::query("CREATE TABLE astering_account_cleanup (owner_id bigint PRIMARY KEY)")
        .execute(&db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO astering_account_cleanup(owner_id) VALUES ($1)")
        .bind(B.0)
        .execute(&db)
        .await
        .unwrap();
    let fence = Arc::new(WriteFence::default());
    *h.tools.fence.lock() = Some(fence.clone());
    let pending = tokio::spawn({
        let app = h.app.clone();
        let token = h.b.clone();
        let body = command.clone();
        async move { api(&app, &token, "POST", endpoint, body, 401).await }
    });
    tokio::time::timeout(Duration::from_secs(8), fence.entered.notified())
        .await
        .unwrap();
    let folder = h
        .lab
        .0
        .path()
        .join(".tcymc-ai/conversations")
        .join(B.0.to_string());
    assert_eq!(h.lab.1.cleanup_retired(&db, B).await, Err(Error::Forbidden));
    assert!(folder.join(".run-receipts").is_dir());
    sqlx::query("DELETE FROM users WHERE id=$1")
        .bind(B.0)
        .execute(&db)
        .await
        .unwrap();
    let cleanup = h.lab.1.cleanup_retired(&db, B);
    tokio::pin!(cleanup);
    assert!(
        tokio::time::timeout(Duration::from_millis(100), &mut cleanup)
            .await
            .is_err()
    );
    fence.settle.notify_one();
    pending.await.unwrap();
    cleanup.await.unwrap();
    api(&reopen(&h), &h.b, "POST", endpoint, command, 401).await;
    assert!(!folder.exists());
    assert_eq!(
        api(&reopen(&h), &h.c, "POST", endpoint, other, 200).await,
        setup
    );
    assert_eq!(h.tools.calls.lock().len(), 1);
}

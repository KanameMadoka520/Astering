use super::*;

pub(super) async fn run(app: Application) {
    let Lab {
        app,
        owner,
        reader,
        token,
        ..
    } = lab(app).await;
    // The domain fixture supplies the Drive schema, but not the meal tables.
    // Keep the ownership trigger fully qualified inside this isolated schema.
    let schema: String = sqlx::query_scalar("SELECT current_schema()")
        .fetch_one(&app.0.pool)
        .await
        .unwrap();
    assert!(schema.starts_with("live_") && schema[5..].parse::<uuid::Uuid>().is_ok());
    let prefix = format!("{schema}.");
    for migration in [
        include_str!("../../../../../../migrations/0014_wellness.up.sql"),
        include_str!("../../../../../../migrations/0015_wellness_rest.up.sql"),
        include_str!("../../../../../../migrations/0017_wellness_gallery.up.sql"),
        include_str!("../../../../../../migrations/0019_wellness_drive.up.sql"),
    ] {
        sqlx::raw_sql(sqlx::AssertSqlSafe(migration.replace("public.", &prefix)))
            .execute(&app.0.pool)
            .await
            .unwrap();
    }
    assert!(
        app.catalog(&owner, &Options::default())
            .await
            .unwrap()
            .iter()
            .all(|tool| tool.module != Module::Wellness)
    );
    let chat = Chat::new(&app, &token).await;
    let photo = chat.upload().await;
    let mut opts = json!({"tool_modules":{"project_tasks":"off","wellness":"write"}});
    let meal = json!({"kind":"lunch","description":"饭和菜","water_ml":250,
        "attachment_id":photo["id"],"local_time":"2023-08-08T12:05"});
    let draft = chat
        .dispatch("log_wellness", meal.clone(), opts.clone(), "completed")
        .await;
    assert_eq!(action(&draft)["success"], false);
    opts["attachment_ids"] = json!([photo["id"]]);
    opts["approval"] = "review".into();
    let pending = chat
        .dispatch("log_wellness", meal, opts, "awaiting_approval")
        .await;
    let after: Value =
        serde_json::from_str(pending["result"]["pending"]["after"].as_str().unwrap()).unwrap();
    assert_eq!(after["water_ml"], 250);
    assert_eq!(after["has_photo"], true);
    let logged = chat.approve(&pending).await;
    verified(&logged);
    let receipt = reply(&logged);
    let id = receipt["entry_id"].as_i64().unwrap();
    assert_eq!(receipt["entries"][0]["id"], id);
    assert_eq!(receipt["entries"][1]["kind"], "water");
    assert_eq!(receipt["entries"][1]["water_ml"], 250);
    assert!(!receipt.to_string().contains(photo["id"].as_str().unwrap()));
    let summary = invoke(
        &app,
        &owner,
        "get_wellness_summary",
        json!({"date_from":"2023-08-08"}),
    )
    .await
    .unwrap();
    assert_eq!(summary["totals"]["meal_count"], 1);
    assert_eq!(summary["totals"]["water_ml"], 250);
    assert!(summary["totals"]["kcal_low"].is_null());
    let by_id = json!({"id":id});
    sqlx::query("INSERT INTO astering_wellness_shares(owner_id,viewer_id,allow_analysis) VALUES(72,73,true)")
        .execute(&app.0.pool).await.unwrap();
    assert_eq!(
        invoke(&app, &reader, "list_wellness_entries", by_id.clone()).await,
        Err(ToolError::Missing)
    );
    let item = invoke(&app, &owner, "list_wellness_entries", by_id)
        .await
        .unwrap();
    assert!(item["items"][0].get("comments").is_none());
    assert_eq!(item["items"][0]["local_time"], "2023-08-08T12:05");
    api(
        &chat.service,
        &token,
        "DELETE",
        &chat.path,
        Value::Null,
        204,
    )
    .await;
    let mut conn = app.0.pool.acquire().await.unwrap();
    let original = crate::drive::meals::Original::lookup(&mut conn, 72, id, None, 0)
        .await
        .unwrap();
    drop(conn);
    let bytes = original.read(&app.0.drive).await.unwrap();
    assert_eq!(
        image::guess_format(&bytes).unwrap(),
        image::ImageFormat::Jpeg
    );
    let patch = json!({"id":id,"expected_revision":1,"kcal":450});
    let call = request("update_wellness_entry", patch.clone());
    assert!(app.prepare(&reader, &call).await.is_err());
    let stale = app.prepare(&owner, &call).await.unwrap();
    let updated = invoke(&app, &owner, "update_wellness_entry", patch)
        .await
        .unwrap();
    assert_eq!(updated["entries"][0]["has_photo"], true);
    assert_eq!(updated["entries"][0]["revision"], 2);
    assert_eq!(
        app.execute(&owner, &call, &stale, Uuid::new_v4()).await,
        Err(ToolError::Conflict)
    );
    let erased = invoke(
        &app,
        &owner,
        "update_wellness_entry",
        json!({
            "id":id,"expected_revision":2,"clear_photo":true,"clear_kcal":true
        }),
    )
    .await
    .unwrap();
    assert_eq!(erased["entries"][0]["has_photo"], false);
    assert!(erased["entries"][0]["kcal"].is_null());

    let create = request(
        "log_wellness",
        json!({"kind":"water","water_ml":100,"local_time":"2023-08-10T12:00"}),
    );
    let plan = app.prepare(&owner, &create).await.unwrap();
    let op = Uuid::new_v4();
    let mut wrong = plan.clone();
    wrong.after["water_ml"] = 500.into();
    assert_eq!(
        app.execute(&owner, &create, &wrong, op).await,
        Err(ToolError::Conflict)
    );
    let created = app.execute(&owner, &create, &plan, op).await.unwrap();
    assert_eq!(
        app.execute(&owner, &create, &plan, op).await,
        Err(ToolError::AlreadyVerified)
    );
    let removed = invoke(
        &app,
        &owner,
        "delete_wellness_entry",
        json!({"id":created["entry_id"],"expected_revision":1}),
    )
    .await
    .unwrap();
    assert_eq!(removed["deleted"], true);
    assert_eq!(
        app.execute(&owner, &create, &plan, op).await,
        Err(ToolError::AlreadyVerified)
    );
    failed_pair_rolls_back(&app, &owner).await;
    sleep_actions(&app, &token, &owner, &reader).await;
}

async fn sleep_actions(app: &Application, token: &str, owner: &Principal, reader: &Principal) {
    let api_service = app.routes();
    sqlx::query("UPDATE users SET timezone='America/New_York' WHERE id=72")
        .execute(&app.0.pool)
        .await
        .unwrap();
    let record = json!({"kind":"night","start_local":"2023-03-11T23:00",
        "end_local":"2023-03-12T07:00","quality":4,"client_id":Uuid::new_v4()});
    let manual = api(
        &api_service,
        token,
        "POST",
        "/wellness/sleep",
        record.clone(),
        201,
    )
    .await;
    let id = manual["id"].as_i64().unwrap();
    assert_eq!(
        api(&api_service, token, "POST", "/wellness/sleep", record, 201).await,
        manual
    );
    let conflict =
        json!({"kind":"nap","start_local":"2023-03-12T06:59","end_local":"2023-03-12T08:00"});
    assert_eq!(
        invoke(app, owner, "log_wellness_sleep", conflict).await,
        Err(ToolError::Conflict)
    );
    let nap = json!({"kind":"nap","start_local":"2023-03-12T07:00","end_local":"2023-03-12T07:30"});
    let (a, b) = tokio::join!(
        invoke(app, owner, "log_wellness_sleep", nap.clone()),
        invoke(app, owner, "log_wellness_sleep", nap)
    );
    assert!(matches!(
        (a, b),
        (Ok(_), Err(ToolError::Conflict)) | (Err(ToolError::Conflict), Ok(_))
    ));
    let day = api(
        &api_service,
        token,
        "GET",
        "/wellness/sleep?start=2023-03-11&end=2023-03-12",
        Value::Null,
        200,
    )
    .await;
    assert_eq!(day["items"].as_array().unwrap().len(), 2);
    assert_eq!(day["days"][0]["night_minutes"], 420);
    assert_eq!(day["days"][0]["duration_minutes"], 450);
    assert_eq!(day["days"][0]["quality"].as_f64(), Some(4.0));
    assert_eq!(
        invoke(app, reader, "list_wellness_sleep", json!({"id":id})).await,
        Err(ToolError::Missing)
    );
    sqlx::query("UPDATE users SET timezone='Asia/Shanghai' WHERE id=72")
        .execute(&app.0.pool)
        .await
        .unwrap();
    let changed = invoke(
        app,
        owner,
        "update_wellness_sleep",
        json!({"id":id,"expected_revision":1,"clear_quality":true,"description":"rest"}),
    )
    .await
    .unwrap();
    assert_eq!(changed["entries"][0]["timezone"], "America/New_York");
    assert_eq!(changed["entries"][0]["duration_minutes"], 420);
    assert!(changed["entries"][0]["quality"].is_null());
    assert_eq!(
        invoke(
            app,
            owner,
            "delete_wellness_sleep",
            json!({"id":id,"expected_revision":1})
        )
        .await,
        Err(ToolError::Conflict)
    );
    let deleted = invoke(
        app,
        owner,
        "delete_wellness_sleep",
        json!({"id":id,"expected_revision":2}),
    )
    .await
    .unwrap();
    assert_eq!(deleted["deleted"], true);
}

async fn failed_pair_rolls_back(app: &Application, owner: &Principal) {
    // Force only the second INSERT to fail in this isolated schema.
    sqlx::query(
        "ALTER TABLE astering_wellness_entries ADD CONSTRAINT fail_second CHECK(water_ml <> 301)",
    )
    .execute(&app.0.pool)
    .await
    .unwrap();
    let create = request(
        "log_wellness",
        json!({"kind":"breakfast","description":"oats",
        "water_ml":301,"local_time":"2023-08-11T08:00"}),
    );
    let recipe = app.prepare(owner, &create).await.unwrap();
    let op = Uuid::new_v4();
    assert!(app.execute(owner, &create, &recipe, op).await.is_err());
    let list = invoke(
        app,
        owner,
        "list_wellness_entries",
        json!({"date_from":"2023-08-11"}),
    )
    .await
    .unwrap();
    assert_eq!(list["items"], json!([]));
    sqlx::query("ALTER TABLE astering_wellness_entries DROP CONSTRAINT fail_second")
        .execute(&app.0.pool)
        .await
        .unwrap();
    let retried = app.execute(owner, &create, &recipe, op).await.unwrap();
    assert_eq!(retried["entries"].as_array().unwrap().len(), 2);
}

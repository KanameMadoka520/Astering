use super::*;
pub(super) async fn run(app: Application) {
    let Lab {
        app,
        project,
        task,
        owner,
        reader,
        visitor,
        token,
        _headers,
        ..
    } = lab(app).await;
    let chat = Chat::new(&app, &token).await;
    let target = post(&app, "/projects", &_headers, json!({"title":"目标项目"})).await["id"]
        .as_i64()
        .unwrap();
    let second = invoke(
        &app,
        &owner,
        "create_task",
        json!({"project_id":project,"title":"跟进"}),
    )
    .await
    .unwrap()["id"]
        .as_i64()
        .unwrap();
    let rule = json!({"title":"跨项目核对","filters":{"filter":format!("project = {project} || project = {target}")}});
    let filter = api(&app.routes(), &token, "POST", "/filters", rule, 201).await["id"]
        .as_i64()
        .unwrap();
    let saved = -filter - 1;
    let views = invoke(
        &app,
        &owner,
        "list_project_views",
        json!({"project_id":saved}),
    )
    .await
    .unwrap();
    let view = views["views"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["view_kind"] == "kanban")
        .unwrap()["id"]
        .as_i64()
        .unwrap();
    let board = json!({"project_id":saved,"view_id":view});
    let before = invoke(&app, &owner, "list_buckets", board.clone())
        .await
        .unwrap();
    let doing = before["buckets"][1]["id"].as_i64().unwrap();
    for id in [task, second] {
        invoke(
            &app,
            &owner,
            "move_task_to_bucket",
            json!({"project_id":saved,"view_id":view,"task_id":id,"bucket_id":doing}),
        )
        .await
        .unwrap();
    }
    let a = json!({"id":task,"changes":{"project_id":target,"title":"移动后"}});
    let b = json!({"id":second,"changes":{"priority":4}});
    let both = json!({"updates":[a,b]});
    let name = "bulk_update_tasks";
    let call = request(name, both.clone());
    let duplicate = request(name, json!({"updates":[a,a]}));
    assert!(matches!(
        app.prepare(&owner, &duplicate).await,
        Err(ToolError::Invalid)
    ));
    for principal in [&reader, &visitor] {
        assert!(app.prepare(principal, &call).await.is_err());
    }
    let old = app.prepare(&owner, &call).await.unwrap();
    let restricted: Options =
        serde_json::from_value(json!({"mode":"write","write_project_ids":[project]})).unwrap();
    let defs = app.catalog(&owner, &restricted).await.unwrap();
    let batch = defs.iter().find(|d| d.name == name).unwrap();
    assert_eq!(restricted.review(batch, &old), Err(ToolError::Denied));
    assert!(!defs.iter().any(|d| d.name == "delete_task"));
    let changed = invoke(
        &app,
        &owner,
        "update_task",
        json!({"id":second,"priority":1}),
    )
    .await
    .unwrap();
    assert_eq!(changed["priority"], 1);
    assert_eq!(
        app.execute(&owner, &call, &old, Uuid::new_v4()).await,
        Err(ToolError::Conflict)
    );
    let invalid =
        json!({"updates":[a,{"id":second,"changes":{"cover_image_attachment_id":999999}}]});
    assert!(invoke(&app, &owner, name, invalid).await.is_err());
    let original = invoke(&app, &owner, "get_task", json!({"id":task}))
        .await
        .unwrap();
    assert_eq!(original["project_id"], project);
    assert_eq!(original["title"], "测绘");
    let retained = invoke(&app, &owner, "list_buckets", board.clone())
        .await
        .unwrap();
    assert_eq!(retained["buckets"][1]["task_count"], 2);
    let requested = chat
        .dispatch(name, both, json!({"approval":"smart"}), "awaiting_approval")
        .await;
    let accepted = chat.approve(&requested).await;
    verified(&accepted);
    let response = reply(&accepted);
    assert_eq!(response["updated"], 2);
    assert_eq!(response["items"][0]["project_id"], target);
    assert_eq!(response["items"][0]["previous_project_id"], project);
    assert_eq!(response["items"][1]["priority"], 4);
    let placed = invoke(&app, &owner, "list_buckets", board).await.unwrap();
    assert_eq!(placed["buckets"][0]["task_count"], 1);
    assert_eq!(placed["buckets"][1]["task_count"], 1);
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT bucket_id FROM task_buckets WHERE task_id=$1 AND project_view_id=$2"
        )
        .bind(task)
        .bind(view)
        .fetch_one(&app.0.pool)
        .await
        .unwrap(),
        placed["buckets"][0]["id"].as_i64().unwrap()
    );
    assert!(
        invoke(&app, &reader, "get_task", json!({"id":task}))
            .await
            .is_err()
    );
    // Only the stored and sanitized text can attest what was committed.
    // The request and the first visible preview are deliberately different.
    use sha2::{Digest, Sha256};
    let text = format!("<p>{}</p><script>drop</script>", "核对 🌊 ".repeat(600));
    let written = invoke(
        &app,
        &owner,
        "update_task",
        json!({"id":second,"description":text}),
    )
    .await
    .unwrap();
    let actual = invoke(&app, &owner, "get_task", json!({"id":second}))
        .await
        .unwrap();
    let body = actual["description"].as_str().unwrap();
    assert_ne!(body, text);
    assert!(!body.contains("script"));
    assert_eq!(written["description"]["stored"], true);
    assert_eq!(
        written["description"]["sha256"],
        format!("{:x}", Sha256::digest(body.as_bytes()))
    );
    assert_eq!(written["description"]["characters"], body.chars().count());
    assert_eq!(
        written["description"]["preview"],
        body.chars().take(500).collect::<String>()
    );
    assert_eq!(written["description"]["bytes"], body.len());
    assert_eq!(written["index"], actual["index"]);
    assert_eq!(written["created"], actual["created"]);
    let deletion = chat
        .dispatch(
            "delete_task",
            json!({"id":task}),
            json!({"approval":"smart","allow_delete":true}),
            "awaiting_approval",
        )
        .await;
    assert!(
        invoke(&app, &owner, "get_task", json!({"id":task}))
            .await
            .is_ok()
    );
    let accepted = chat.approve(&deletion).await;
    verified(&accepted);
    assert_eq!(reply(&accepted)["deleted"], true);
    assert!(
        invoke(&app, &owner, "get_task", json!({"id":task}))
            .await
            .is_err()
    );
    assert!(
        sqlx::query_scalar::<_, bool>("SELECT deleted_at IS NOT NULL FROM tasks WHERE id=$1")
            .bind(task)
            .fetch_one(&app.0.pool)
            .await
            .unwrap()
    );
}

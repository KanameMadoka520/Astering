use super::*;

pub(super) async fn run(app: Application) {
    let Lab {
        app,
        project,
        task,
        owner,
        reader,
        token,
        ..
    } = lab(app).await;
    let (editor_key, _, editor) = account(&app, 75).await;
    let grant = || {
        sqlx::query("INSERT INTO users_projects(user_id,project_id,permission,created,updated) VALUES(75,$1,1,now(),now())").bind(project)
    };
    grant().execute(&app.0.pool).await.unwrap();
    let service = app.routes();
    let base = json!({"title":"私人筛选","filters":{"s":"测绘"}});
    let id = api(&service, &editor_key, "POST", "/filters", base.clone(), 201).await["id"]
        .as_i64()
        .unwrap();
    let p = -1 - id;
    let views = invoke(&app, &editor, "list_project_views", json!({"project_id":p}))
        .await
        .unwrap();
    assert_eq!(views["saved_filter"]["title"], "私人筛选");
    let v = views["views"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["view_kind"] == "kanban")
        .unwrap()["id"]
        .as_i64()
        .unwrap();
    let path = format!("/projects/{p}/views/{v}/buckets");
    let query = json!({"project_id":p,"view_id":v});
    let list = invoke(&app, &editor, "list_buckets", query.clone())
        .await
        .unwrap();
    let first = list["buckets"][0]["id"].as_i64().unwrap();
    let done = list["buckets"][2]["id"].as_i64().unwrap();
    assert_eq!(list["buckets"][0]["task_count"], 1);
    let add = json!({"project_id":p,"view_id":v,"title":"布局","limit":1});
    for foreign in [&owner, &reader] {
        assert!(
            invoke(&app, foreign, "list_buckets", query.clone())
                .await
                .is_err()
        );
        assert!(
            invoke(&app, foreign, "create_bucket", add.clone())
                .await
                .is_err()
        );
        assert!(
            invoke(&app, foreign, "list_project_views", json!({"project_id":p}))
                .await
                .is_err()
        );
    }
    api(
        &service,
        &token,
        "POST",
        &path,
        json!({"title":"denied"}),
        403,
    )
    .await;
    let created = invoke(&app, &editor, "create_bucket", add).await.unwrap();
    let dest = created["bucket_id"].as_i64().unwrap();
    let target = format!("{path}/{dest}/tasks");
    api(
        &service,
        &token,
        "PUT",
        &target,
        json!({"task_id":task}),
        403,
    )
    .await;
    invoke(
        &app,
        &editor,
        "update_bucket",
        json!({"project_id":p,"view_id":v,"bucket_id":dest,"title":"复核"}),
    )
    .await
    .unwrap();
    invoke(
        &app,
        &editor,
        "set_view_buckets",
        json!({"project_id":p,"view_id":v,"default_bucket_id":first,"done_bucket_id":done}),
    )
    .await
    .unwrap();
    let place =
        |id: i64, bucket: i64| json!({"project_id":p,"view_id":v,"task_id":id,"bucket_id":bucket});
    let place_tool = request("move_task_to_bucket", place(task, dest));
    let def = catalog::TOOLS
        .iter()
        .find(|d| d.name == "move_task_to_bucket")
        .unwrap();
    let policy: Options = serde_json::from_value(
        json!({"mode":"write","approval":"unattended","write_project_ids":[project]}),
    )
    .unwrap();
    let version = app.prepare(&editor, &place_tool).await.unwrap();
    assert!(matches!(
        policy.review(def, &version),
        Err(ToolError::Denied)
    ));
    // A transfer of the source project between preview and apply invalidates
    // both the pending write and reads, even with an extant placement row.
    sqlx::query("DELETE FROM users_projects WHERE user_id=75 AND project_id=$1")
        .bind(project)
        .execute(&app.0.pool)
        .await
        .unwrap();
    assert!(
        app.execute(&editor, &place_tool, &version, Uuid::new_v4())
            .await
            .is_err()
    );
    let after = invoke(&app, &editor, "list_buckets", query.clone())
        .await
        .unwrap();
    assert_eq!(after["buckets"][0]["task_count"], 0);
    api(
        &service,
        &editor_key,
        "PUT",
        &target,
        json!({"task_id":task}),
        403,
    )
    .await;
    grant().execute(&app.0.pool).await.unwrap();
    let rule = json!({"project_id":p,"view_id":v,"task_id":task,"repeat_return_mode":"bucket","repeat_return_bucket_id":dest});
    invoke(&app, &editor, "set_task_repeat_bucket", rule)
        .await
        .unwrap();
    let read = json!({"project_id":p,"view_id":v,"task_id":task});
    let current = invoke(&app, &editor, "get_task_repeat_bucket", read.clone())
        .await
        .unwrap();
    assert_eq!(current["repeat_return_bucket_id"], dest);
    let unlisted = invoke(
        &app,
        &owner,
        "create_task",
        json!({"project_id":project,"title":"没有命中"}),
    )
    .await
    .unwrap()["id"]
        .as_i64()
        .unwrap();
    assert!(
        invoke(&app, &editor, "move_task_to_bucket", place(unlisted, dest))
            .await
            .is_err()
    );
    api(
        &service,
        &editor_key,
        "PUT",
        &target,
        json!({"task_id":unlisted}),
        403,
    )
    .await;
    let latest = invoke(
        &app,
        &owner,
        "create_task",
        json!({"project_id":project,"title":"测绘 2"}),
    )
    .await
    .unwrap()["id"]
        .as_i64()
        .unwrap();
    let direct = api(
        &service,
        &editor_key,
        "PUT",
        &target,
        json!({"task_id":latest,"from_bucket_id":first,"before_task_id":0}),
        200,
    )
    .await;
    assert_eq!(direct["bucket"]["count"], 1);
    assert!(
        invoke(&app, &editor, "move_task_to_bucket", place(task, dest))
            .await
            .is_err()
    );
    api(
        &service,
        &editor_key,
        "PUT",
        &target,
        json!({"task_id":task}),
        412,
    )
    .await;
    let moved = invoke(&app, &editor, "move_task_to_bucket", place(task, done))
        .await
        .unwrap();
    assert_eq!(moved["task"]["done"], true);
    let reopened = invoke(&app, &editor, "move_task_to_bucket", place(task, first))
        .await
        .unwrap();
    assert_eq!(reopened["task"]["done"], false);
    let remove = json!({"project_id":p,"view_id":v,"bucket_id":dest});
    let removed = invoke(&app, &editor, "delete_bucket", remove)
        .await
        .unwrap();
    assert_eq!(removed["moved_task_count"], 1);
    // Stale memberships must not survive changing the filter either.
    let stale = request("move_task_to_bucket", place(task, done));
    let plan = app.prepare(&editor, &stale).await.unwrap();
    api(
        &service,
        &editor_key,
        "PUT",
        &format!("/filters/{id}"),
        json!({"title":"私人筛选","filters":{"s":"没有"}}),
        200,
    )
    .await;
    assert!(
        app.execute(&editor, &stale, &plan, Uuid::new_v4())
            .await
            .is_err()
    );
    assert!(
        invoke(&app, &editor, "get_task_repeat_bucket", read)
            .await
            .is_err()
    );
}

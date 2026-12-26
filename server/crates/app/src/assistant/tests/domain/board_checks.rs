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
        ..
    } = lab(app).await;
    let chat = Chat::new(&app, &token).await;
    let views = invoke(
        &app,
        &reader,
        "list_project_views",
        json!({"project_id":project}),
    )
    .await
    .unwrap();
    let board = views["views"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["view_kind"] == "kanban")
        .unwrap();
    let view = board["id"].as_i64().unwrap();
    assert_eq!(board["bucket_count"], 3);
    let read = json!({"project_id":project,"view_id":view});
    let base = invoke(&app, &reader, "list_buckets", read.clone())
        .await
        .unwrap();
    let first = base["buckets"][0]["id"].as_i64().unwrap();
    let end = base["buckets"][2]["id"].as_i64().unwrap();
    assert_eq!(base["total"], 3);
    assert!(
        invoke(&app, &visitor, "list_buckets", read.clone())
            .await
            .is_err()
    );
    let create = json!({"project_id":project,"view_id":view,"title":"待复核","after_bucket_id":first,"limit":1});
    assert!(
        app.prepare(&reader, &request("create_bucket", create.clone()))
            .await
            .is_err()
    );
    let made = chat
        .dispatch("create_bucket", create, json!({}), "completed")
        .await;
    let lane = reply(&made)["bucket_id"].as_i64().unwrap();
    assert_eq!(reply(&made)["order"], 2);
    let update = json!({"project_id":project,"view_id":view,"bucket_id":lane,"title":"待归档","after_bucket_id":end});
    let position = invoke(&app, &owner, "update_bucket", update).await.unwrap();
    assert_eq!(position["order"], 4);
    assert_eq!(position["bucket"]["limit"], 1);
    let set =
        json!({"project_id":project,"view_id":view,"default_bucket_id":first,"done_bucket_id":end});
    let (_, _, editor) = account(&app, 75).await;
    sqlx::query("INSERT INTO users_projects(user_id,project_id,permission,created,updated) VALUES(75,$1,1,now(),now())").bind(project).execute(&app.0.pool).await.unwrap();
    assert!(
        app.prepare(&editor, &request("set_view_buckets", set.clone()))
            .await
            .is_err()
    );
    invoke(&app, &owner, "set_view_buckets", set).await.unwrap();
    let place = |id: i64, bucket: i64| json!({"project_id":project,"view_id":view,"bucket_id":bucket,"task_id":id});
    let policy = json!({"project_id":project,"view_id":view,"task_id":task,"repeat_return_mode":"bucket","repeat_return_bucket_id":lane});
    let rule = invoke(&app, &editor, "set_task_repeat_bucket", policy)
        .await
        .unwrap();
    assert_eq!(rule["repeat_return_bucket_id"], lane);
    let pull = invoke(
        &app,
        &reader,
        "get_task_repeat_bucket",
        json!({"project_id":project,"view_id":view,"task_id":task}),
    )
    .await
    .unwrap();
    assert_eq!(pull["repeat_return_bucket_id"], lane);
    let card = invoke(&app, &editor, "move_task_to_bucket", place(task, end))
        .await
        .unwrap();
    assert_eq!(card["task"]["done"], true);
    let reopened = invoke(&app, &editor, "move_task_to_bucket", place(task, lane))
        .await
        .unwrap();
    assert_eq!(reopened["task"]["done"], false);
    let take = invoke(
        &app,
        &reader,
        "list_buckets",
        json!({"project_id":project,"view_id":view,"bucket_id":lane,"page":1}),
    )
    .await
    .unwrap();
    assert_eq!(take["total"], 1);
    assert_eq!(take["bucket"]["full"], true);
    assert_eq!(take["tasks"][0]["id"], task);
    let schedule =
        json!({"project_id":project,"title":"第二次观察","due_date":"2029-01-03T08:30:00Z"});
    let second = invoke(&app, &owner, "create_task", schedule).await.unwrap()["id"]
        .as_i64()
        .unwrap();
    let calendar = json!({"project_id":project,"from":"2029-01-01","to":"2029-01-04","timezone":"Asia/Shanghai","per_page":1});
    let events = invoke(&app, &reader, "list_calendar_events", calendar.clone())
        .await
        .unwrap();
    assert_eq!(events["items"][0]["id"], second);
    assert_eq!(events["per_page"], 1);
    assert!(
        invoke(&app, &editor, "move_task_to_bucket", place(second, lane))
            .await
            .is_err()
    );
    let remove = request(
        "delete_bucket",
        json!({"project_id":project,"view_id":view,"bucket_id":lane}),
    );
    let stale = app.prepare(&editor, &remove).await.unwrap();
    assert_eq!(stale.after["moved_task_count"], 1);
    invoke(
        &app,
        &editor,
        "update_bucket",
        json!({"project_id":project,"view_id":view,"bucket_id":lane,"limit":3}),
    )
    .await
    .unwrap();
    assert!(
        app.execute(&editor, &remove, &stale, Uuid::new_v4())
            .await
            .is_err()
    );
    invoke(&app, &editor, "move_task_to_bucket", place(second, lane))
        .await
        .unwrap();
    let read_order = || {
        invoke(
            &app,
            &reader,
            "list_view_tasks",
            json!({"project_id":project,"view_id":view,"bucket_id":lane}),
        )
    };
    let before = read_order().await.unwrap();
    let a = &before["items"][0]["id"];
    let b = &before["items"][1]["id"];
    let order = json!({"project_id":project,"view_id":view,"bucket_id":lane,"task_ids":[b],"after_task_id":0,"before_task_id":a,"order_version":before["order_version"]});
    let moved = invoke(&app, &editor, "reorder_view_tasks", order.clone())
        .await
        .unwrap();
    assert_eq!(moved["manual_order_saved"], true);
    assert_eq!(read_order().await.unwrap()["items"][0]["id"], *b);
    assert!(
        invoke(&app, &editor, "reorder_view_tasks", order)
            .await
            .is_err()
    );
    let review = chat
        .dispatch(
            "delete_bucket",
            json!({"project_id":project,"view_id":view,"bucket_id":lane}),
            json!({"approval":"auto"}),
            "awaiting_approval",
        )
        .await;
    let receipt = reply(&chat.approve(&review).await);
    assert_eq!(receipt["moved_task_count"], 2);
    assert_eq!(receipt["tasks_preserved"], true);
    assert_eq!(
        invoke(&app, &reader, "list_buckets", read).await.unwrap()["total"],
        3
    );
}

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
    let change = app
        .prepare(&owner, &request("update_bucket", update.clone()))
        .await
        .unwrap();
    assert_eq!(change.before["bucket"]["order"], 2);
    assert_eq!(change.after["order"], 4);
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
    let complete = app
        .prepare(&editor, &request("move_task_to_bucket", place(task, end)))
        .await
        .unwrap();
    assert_eq!(complete.after["effect"], "complete");
    assert_eq!(complete.after["target_bucket_id"], end);
    assert_eq!(complete.after["done"], true);
    let card = invoke(&app, &editor, "move_task_to_bucket", place(task, end))
        .await
        .unwrap();
    assert_eq!(card["task"]["done"], true);
    let reopen = app
        .prepare(&editor, &request("move_task_to_bucket", place(task, lane)))
        .await
        .unwrap();
    assert_eq!(reopen.after["effect"], "reopen");
    assert_eq!(reopen.after["done"], false);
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
    let reverse = json!({"project_id":project,"view_id":view,"bucket_id":lane,"task_ids":[b,a],"after_task_id":0,"before_task_id":0,"order_version":before["order_version"]});
    let preview = app
        .prepare(&editor, &request("reorder_view_tasks", reverse))
        .await
        .unwrap();
    assert_eq!(preview.before["items"][0]["id"], *a);
    assert_eq!(preview.before["items"][0]["rank"], 1);
    assert_eq!(preview.before["items"][0]["next_rank"], 2);
    assert_eq!(preview.before["items"][1]["id"], *b);
    assert_eq!(preview.after["task_ids"], json!([b, a]));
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

    // Done is full. A recurring task returns to its own column, so the
    // target for capacity and the plan shown to the user must be identical.
    invoke(
        &app,
        &owner,
        "update_bucket",
        json!({"project_id":project,"view_id":view,"bucket_id":end,"limit":1}),
    )
    .await
    .unwrap();
    invoke(&app, &editor, "move_task_to_bucket", place(second, end))
        .await
        .unwrap();
    invoke(
        &app,
        &owner,
        "update_task",
        json!({"id":task,"due_date":"2029-01-03T08:30:00Z","repeat_after":86400}),
    )
    .await
    .unwrap();
    let recurring = |mode: &str| json!({"project_id":project,"view_id":view,"task_id":task,"repeat_return_mode":mode,"repeat_return_bucket_id":0});
    invoke(&app, &editor, "set_task_repeat_bucket", recurring("keep"))
        .await
        .unwrap();
    let next = request("move_task_to_bucket", place(task, end));
    let proposed = app.prepare(&editor, &next).await.unwrap();
    assert_eq!(proposed.after["effect"], "advance");
    assert_eq!(proposed.after["target_bucket_id"], first);
    assert_eq!(proposed.after["done"], false);
    invoke(
        &app,
        &editor,
        "set_task_repeat_bucket",
        recurring("default"),
    )
    .await
    .unwrap();
    assert!(
        app.execute(&editor, &next, &proposed, Uuid::new_v4())
            .await
            .is_err()
    );
    let latest = app.prepare(&editor, &next).await.unwrap();
    let applied = app
        .execute(&editor, &next, &latest, Uuid::new_v4())
        .await
        .unwrap();
    assert_eq!(applied["bucket_id"], latest.after["target_bucket_id"]);
    assert_eq!(applied["task"]["done"], latest.after["done"]);
    assert_ne!(
        applied["task"]["due_date"],
        latest.before["task"]["due_date"]
    );
}

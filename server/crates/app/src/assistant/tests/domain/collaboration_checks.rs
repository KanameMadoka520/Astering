use super::*;

pub(super) async fn run(app: Application) {
    let Lab {
        app,
        owner,
        reader,
        visitor,
        token,
        _headers: headers,
        task,
        project,
        ..
    } = lab(app).await;
    let chat = Chat::new(&app, &token).await;
    let data = json!({"title":"速记","hex_color":"ee9922"});
    let label = invoke(&app, &owner, "create_label", data.clone())
        .await
        .unwrap();
    assert_eq!(label["created_by"]["id"], 72);
    assert!(label["created_by"].get("email").is_none());
    assert!(label["created"].is_string() && label["updated"].is_string());
    let hidden = invoke(&app, &visitor, "create_label", data).await.unwrap();
    let item = json!({"id":task,"label_id":label["id"]});
    let private = json!({"id":task,"label_id":hidden["id"]});
    assert!(
        invoke(&app, &owner, "add_task_label", private)
            .await
            .is_err()
    );
    assert!(
        invoke(&app, &reader, "add_task_label", item.clone())
            .await
            .is_err()
    );
    let linked = invoke(&app, &owner, "add_task_label", item.clone())
        .await
        .unwrap();
    assert!(
        linked["created"]
            .as_str()
            .is_some_and(|s| !s.starts_with("0001"))
    );
    let summary = invoke(&app, &reader, "list_tasks", json!({"project_id":project}))
        .await
        .unwrap();
    let visible = &summary["items"][0]["labels"][0];
    assert_eq!(visible["id"], label["id"]);
    assert_eq!(visible["hex_color"], "ee9922");
    assert!(visible.get("description").is_none());
    let visible = invoke(&app, &reader, "list_labels", json!({"query":"速记"}))
        .await
        .unwrap();
    assert_eq!(visible["items"][0]["id"], label["id"]);
    invoke(&app, &owner, "remove_task_label", item)
        .await
        .unwrap();
    let labels = invoke(&app, &reader, "list_labels", json!({"query":"速记"}))
        .await
        .unwrap();
    assert_eq!(labels["total"], 0);
    let assign = json!({"id":task,"user_id":73});
    assert!(
        invoke(&app, &owner, "assign_task", json!({"id":task,"user_id":74}))
            .await
            .is_err()
    );
    let ask = chat
        .dispatch(
            "assign_task",
            assign.clone(),
            json!({"approval":"auto"}),
            "awaiting_approval",
        )
        .await;
    let approved = chat.approve(&ask).await;
    verified(&approved);
    let lookup = json!({"id":task});
    let before = invoke(&app, &owner, "get_task", lookup.clone())
        .await
        .unwrap();
    assert_eq!(before["assignees"][0]["id"], 73);
    let summary = invoke(&app, &owner, "list_tasks", json!({"project_id":project}))
        .await
        .unwrap();
    let who = &summary["items"][0]["assignees"][0];
    assert_eq!(who["id"], 73);
    assert!(who.get("email").is_none());
    invoke(&app, &owner, "unassign_task", assign).await.unwrap();
    let after = invoke(&app, &reader, "get_task", lookup.clone())
        .await
        .unwrap();
    assert_eq!(after["assignees"], json!([]));
    let body = json!({"id":task,"comment":"<p>本周推进</p><script>drop</script>"});
    assert!(
        invoke(&app, &reader, "add_comment", body.clone())
            .await
            .is_err()
    );
    let posted = invoke(&app, &owner, "add_comment", body).await.unwrap();
    assert!(
        invoke(&app, &visitor, "list_comments", lookup.clone())
            .await
            .is_err()
    );
    let comment = posted["comment_id"].as_i64().unwrap();
    post(
        &app,
        &format!("/comments/{comment}/reactions"),
        &headers,
        json!({"value":"💡"}),
    )
    .await;
    let discussion = invoke(&app, &reader, "list_comments", lookup)
        .await
        .unwrap();
    assert_eq!(discussion["items"][0]["comment"], "<p>本周推进</p>");
    assert_eq!(discussion["items"][0]["id"], posted["comment_id"]);
    assert_eq!(discussion["items"][0]["reaction_count"], 1);
    let by = &discussion["items"][0]["reactions"]["💡"][0];
    assert_eq!(by["id"], 72);
    assert!(by.get("email").is_none());
    assert!(by.get("settings").is_none());
    assert_eq!(posted["task_id"], task);
    assert_eq!(posted["id"], posted["comment_id"]);
    assert_eq!(posted["author"]["id"], 72);
    assert!(posted["author"].get("email").is_none());
    let another = invoke(
        &app,
        &owner,
        "add_comment",
        json!({"id":task,"comment":"<p>跟进</p>"}),
    )
    .await
    .unwrap();
    assert_eq!(another["task_id"], task);
    assert_eq!(another["id"], another["comment_id"]);
    assert_ne!(another["id"], posted["id"]);
    let child = invoke(
        &app,
        &owner,
        "create_task",
        json!({"title":"子任务","project_id":project}),
    )
    .await
    .unwrap();
    let edge = json!({"id":task,"other_task_id":child["id"],"relation_kind":"subtask"});
    let backward = json!({"id":child["id"],"other_task_id":task,"relation_kind":"subtask"});
    assert!(
        invoke(&app, &reader, "relate_tasks", edge.clone())
            .await
            .is_err()
    );
    let made = invoke(&app, &owner, "relate_tasks", edge.clone())
        .await
        .unwrap();
    assert_eq!(made["task_id"], task);
    assert_eq!(made["created_by"]["id"], 72);
    assert!(made["created_by"].get("email").is_none());
    assert!(
        invoke(&app, &owner, "relate_tasks", backward)
            .await
            .is_err()
    );
    let linked = sqlx::query_scalar::<_, i64>(
        "SELECT count(*) FROM task_relations WHERE task_id=$1 OR other_task_id=$1",
    )
    .bind(task)
    .fetch_one(&app.0.pool)
    .await
    .unwrap();
    assert_eq!(linked, 2);
    invoke(&app, &owner, "unrelate_tasks", edge).await.unwrap();
    let gone = sqlx::query_scalar::<_, i64>(
        "SELECT count(*) FROM task_relations WHERE task_id=$1 OR other_task_id=$1",
    )
    .bind(task)
    .fetch_one(&app.0.pool)
    .await
    .unwrap();
    assert_eq!(gone, 0);
}

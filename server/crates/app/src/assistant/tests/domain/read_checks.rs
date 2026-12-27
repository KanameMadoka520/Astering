use super::*;

pub(super) async fn run(app: Application) {
    let Lab {
        app,
        project,
        owner,
        reader,
        visitor,
        task,
        _headers: headers,
        ..
    } = lab(app).await;
    let private = post(&app, "/projects", &headers, json!({"title":"私人工作目录"})).await["id"]
        .as_i64()
        .unwrap();
    let related = invoke(
        &app,
        &owner,
        "create_task",
        json!({"project_id":private,"title":"保密的子任务","description":"仅供本人保存"}),
    )
    .await
    .unwrap();
    let other = related["id"].as_i64().unwrap();
    invoke(
        &app,
        &owner,
        "relate_tasks",
        json!({"id":task,"other_task_id":other,"relation_kind":"subtask"}),
    )
    .await
    .unwrap();
    let lookup = || invoke(&app, &reader, "get_task", json!({"id":task}));
    let private_title = "保密的子任务";
    assert!(!lookup().await.unwrap().to_string().contains(private_title));
    assert!(
        invoke(&app, &visitor, "get_task", json!({"id":task}))
            .await
            .is_err()
    );
    sqlx::query("INSERT INTO users_projects(user_id,project_id,permission,created,updated) VALUES(73,$1,0,now(),now())").bind(private).execute(&app.0.pool).await.unwrap();
    let detail = lookup().await.unwrap();
    let child = &detail["related_tasks"]["subtask"][0];
    assert_eq!(child["id"], other);
    assert_eq!(child["title"], private_title);
    assert!(child.get("description").is_none());
    assert!(child.get("attachments").is_none());
    assert!(detail["created"].is_string());
    let up = invoke(&app, &reader, "get_task", json!({"id":other}))
        .await
        .unwrap();
    assert_eq!(up["related_tasks"]["parenttask"][0]["id"], task);
    sqlx::query("DELETE FROM users_projects WHERE user_id=73 AND project_id=$1")
        .bind(private)
        .execute(&app.0.pool)
        .await
        .unwrap();
    assert!(!lookup().await.unwrap().to_string().contains(private_title));
    assert!(
        invoke(&app, &reader, "get_task", json!({"id":other}))
            .await
            .is_err()
    );

    let list = invoke(
        &app,
        &reader,
        "list_projects",
        json!({"query":"海岸","page":1}),
    )
    .await
    .unwrap();
    assert_eq!(list["items"][0]["id"], project);
    assert_eq!(list["items"][0]["is_completed"], false);
    assert_eq!(list["detail_tool"], "get_project");
    let single = invoke(&app, &reader, "get_project", json!({"id":project}))
        .await
        .unwrap();
    assert_eq!(single["is_completed"], false);
    assert!(
        invoke(&app, &reader, "get_project", json!({"id":private}))
            .await
            .is_err()
    );
    let window = json!({"from":"2026-03-01","to":"2026-03-02","timezone":"Asia/Shanghai","done":"open","project_id":0});
    invoke(
        &app,
        &owner,
        "update_task",
        json!({"id":task,"due_date":"2026-02-28T16:30:00Z","hex_color":"ee9922"}),
    )
    .await
    .unwrap();
    let calendar = invoke(&app, &reader, "list_calendar_events", window.clone())
        .await
        .unwrap();
    assert_eq!(calendar["total"], 1);
    assert_eq!(calendar["items"][0]["project_title"], "任务工具 · 海岸");
    assert_eq!(calendar["items"][0]["hex_color"], "ee9922");
    assert_eq!(calendar["items"][0]["id"], task);
    assert_eq!(calendar["timezone"], "Asia/Shanghai");
    assert_eq!(
        invoke(&app, &visitor, "list_calendar_events", window)
            .await
            .unwrap()["total"],
        0
    );

    let data = json!({"project_id":project,"title":"分批测量"});
    for _ in 0..26 {
        invoke(&app, &owner, "create_task", data.clone())
            .await
            .unwrap();
    }
    let page = |n: i64| {
        invoke(
            &app,
            &reader,
            "list_tasks",
            json!({"project_id":project,"page":n,"query":"分批测量","filter":"done = false"}),
        )
    };
    let first = page(1).await.unwrap();
    let second = page(2).await.unwrap();
    assert_eq!(first["total"], 26);
    assert_eq!(first["total_pages"], 2);
    assert_eq!(first["detail_tool"], "get_task");
    assert_eq!(second["items"].as_array().unwrap().len(), 1);
    let list = first["items"].as_array().unwrap();
    assert_eq!(list.len(), 25);
    for entry in list {
        assert_ne!(entry["id"], second["items"][0]["id"]);
        assert!(entry.get("description").is_none());
    }
}

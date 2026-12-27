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
    assert!(related["index"].as_i64().is_some_and(|id| id > 0));
    assert!(related["created"].is_string());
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
    assert_eq!(detail["created_by"]["id"], 72);
    assert_eq!(detail["max_permission"], 0);
    assert_eq!(detail["buckets"].as_array().unwrap().len(), 1);
    assert_eq!(detail["bucket_id"], detail["buckets"][0]["id"]);
    assert!(detail["index"].is_i64());
    assert!(detail["created_by"].get("email").is_none());
    assert!(detail["created_by"].get("settings").is_none());
    let up = invoke(&app, &reader, "get_task", json!({"id":other}))
        .await
        .unwrap();
    assert_eq!(up["related_tasks"]["parenttask"][0]["id"], task);
    // Reading a previous result must also recheck grants on related
    // projects, not just the root task or the old actor's module selection.
    let key = json!({"id":task}).to_string();
    let raw = detail.to_string();
    let item = astering_conversations::HistoricalResult {
        tool: "get_task",
        arguments: &key,
        result: &raw,
        request_content: true,
        project_ids: &[],
        has_operation: false,
    };
    let defaults = Options::default();
    assert_eq!(
        app.history_access(&reader, &defaults, &[item])
            .await
            .unwrap(),
        [true]
    );
    assert_eq!(
        app.history_access(&visitor, &defaults, &[item])
            .await
            .unwrap(),
        [false]
    );
    let none: Options =
        serde_json::from_value(json!({"mode":"read","tool_modules":{"project_tasks":"off"}}))
            .unwrap();
    assert_eq!(
        app.history_access(&reader, &none, &[item]).await.unwrap(),
        [false]
    );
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

    assert_eq!(
        app.history_access(&reader, &defaults, &[item])
            .await
            .unwrap(),
        [false]
    );
    let writes: Options = serde_json::from_value(json!({"mode":"write"})).unwrap();
    let limited: Options =
        serde_json::from_value(json!({"mode":"write","write_project_ids":[project]})).unwrap();
    let receipt = astering_conversations::HistoricalResult {
        tool: "relate_tasks",
        arguments: "{}",
        result: "{}",
        project_ids: &[project, private],
        has_operation: true,
        request_content: false,
    };
    assert_eq!(
        app.history_access(&owner, &writes, &[receipt])
            .await
            .unwrap(),
        [true]
    );
    assert_eq!(
        app.history_access(&owner, &defaults, &[receipt])
            .await
            .unwrap(),
        [false]
    );
    assert_eq!(
        app.history_access(&owner, &limited, &[receipt])
            .await
            .unwrap(),
        [false]
    );
    assert_eq!(
        app.history_access(&reader, &writes, &[receipt])
            .await
            .unwrap(),
        [false]
    );
    sqlx::query("UPDATE users_projects SET permission=1 WHERE user_id=73 AND project_id=$1")
        .bind(project)
        .execute(&app.0.pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO users_projects(user_id,project_id,permission,created,updated) VALUES(73,$1,1,now(),now())").bind(private).execute(&app.0.pool).await.unwrap();
    assert_eq!(
        app.history_access(&reader, &writes, &[receipt])
            .await
            .unwrap(),
        [true]
    );
    sqlx::query("DELETE FROM users_projects WHERE user_id=73 AND project_id=$1")
        .bind(private)
        .execute(&app.0.pool)
        .await
        .unwrap();
    let body = astering_conversations::HistoricalResult {
        request_content: true,
        ..receipt
    };
    assert_eq!(
        app.history_access(&reader, &writes, &[body]).await.unwrap(),
        [false]
    );
    let hidden = json!({"items":[{"project_id":private}]}).to_string();
    let ambiguous = astering_conversations::HistoricalResult {
        result: &hidden,
        project_ids: &[project],
        ..receipt
    };
    assert_eq!(
        app.history_access(&reader, &writes, &[ambiguous])
            .await
            .unwrap(),
        [false]
    );
    sqlx::query("UPDATE users_projects SET permission=0 WHERE user_id=73 AND project_id=$1")
        .bind(project)
        .execute(&app.0.pool)
        .await
        .unwrap();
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
    assert_eq!(single["owner"]["id"], 72);
    assert_eq!(single["max_permission"], 0);
    assert!(single["owner"].get("email").is_none());
    assert!(single["owner"].get("settings").is_none());
    assert!(
        invoke(&app, &reader, "get_project", json!({"id":private}))
            .await
            .is_err()
    );
    post(
        &app,
        &format!("/subscriptions/project/{project}"),
        &headers,
        json!({}),
    )
    .await;
    post(
        &app,
        &format!("/tasks/{task}/reactions"),
        &headers,
        json!({"value":"👀"}),
    )
    .await;
    let mine = invoke(&app, &owner, "get_project", json!({"id":project}))
        .await
        .unwrap();
    assert_eq!(mine["subscription"]["entity_id"], project);
    // Task creators follow their own tasks directly. A different member
    // should neither see that record nor inherit the creator's project follow.
    let own = invoke(&app, &owner, "get_task", json!({"id":task}))
        .await
        .unwrap();
    assert_eq!(own["subscription"]["entity"], "task");
    assert_eq!(own["subscription"]["entity_id"], task);
    let public = lookup().await.unwrap();
    assert!(public.get("subscription").is_none());
    assert_eq!(public["reaction_count"], 1);
    let who = &public["reactions"]["👀"][0];
    assert_eq!(who["id"], 72);
    assert!(who.get("email").is_none());
    assert!(who.get("settings").is_none());
    sqlx::query("INSERT INTO subscriptions(user_id,entity_type,entity_id,muted,created) VALUES(73,2,$1,false,now())")
        .bind(project).execute(&app.0.pool).await.unwrap();
    let followed = lookup().await.unwrap();
    assert_eq!(followed["subscription"]["entity"], "project");
    assert_eq!(followed["subscription"]["entity_id"], project);
    assert_ne!(followed["subscription"]["id"], mine["subscription"]["id"]);
    sqlx::query("INSERT INTO subscriptions(user_id,entity_type,entity_id,muted,created) VALUES(73,3,$1,true,now())")
        .bind(task).execute(&app.0.pool).await.unwrap();
    assert!(lookup().await.unwrap().get("subscription").is_none());
    let window = json!({"from":"2026-03-01","to":"2026-03-02","timezone":"Asia/Shanghai","done":"open","project_id":0});
    invoke(
        &app,
        &owner,
        "update_task",
        json!({"id":task,"due_date":"2026-02-28T16:30:00Z","hex_color":"ee9922"}),
    )
    .await
    .unwrap();
    let scheduled = lookup().await.unwrap();
    assert_eq!(scheduled["hex_color"], "ee9922");
    assert_eq!(scheduled["due_date"], "2026-02-28T16:30:00Z");
    let calendar = invoke(&app, &reader, "list_calendar_events", window.clone())
        .await
        .unwrap();
    assert_eq!(calendar["total"], 1);
    assert_eq!(calendar["items"][0]["project_title"], "任务工具 · 海岸");
    assert_eq!(calendar["items"][0]["hex_color"], "ee9922");
    assert_eq!(calendar["items"][0]["id"], task);
    assert_eq!(calendar["timezone"], "Asia/Shanghai");
    assert_eq!(calendar["days"][0]["start_at"], "2026-02-28T16:00:00Z");
    assert_eq!(calendar["days"][0]["end_at"], "2026-03-01T16:00:00Z");
    assert_eq!(
        invoke(&app, &visitor, "list_calendar_events", window)
            .await
            .unwrap()["total"],
        0
    );

    // A computed lane can explain how it is populated, but even its
    // creator may not edit the generated columns with manual-board tools.
    let derived = post(
        &app,
        &format!("/projects/{project}/views"),
        &headers,
        json!({"view_kind":"kanban","title":"动态视图","bucket_configuration_mode":"filter",
            "bucket_configuration":[{"title":"待处理","filter":{"filter":"done = false"}}]}),
    )
    .await;
    let key = json!({"project_id":project,"view_id":derived["id"]});
    let filtered = invoke(&app, &reader, "list_buckets", key.clone())
        .await
        .unwrap();
    assert_eq!(filtered["view"]["bucket_configuration_mode"], "filter");
    assert!(
        filtered["view"]["note"]
            .as_str()
            .unwrap()
            .contains("Read-only")
    );
    assert!(
        invoke(&app, &visitor, "list_buckets", key.clone())
            .await
            .is_err()
    );
    let mut invalid = key;
    invalid["title"] = "denied".into();
    assert!(
        app.prepare(&owner, &request("create_bucket", invalid))
            .await
            .is_err()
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

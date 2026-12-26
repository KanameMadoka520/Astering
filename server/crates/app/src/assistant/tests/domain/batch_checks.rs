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
    assert!(
        invoke(&app, &reader, "get_task", json!({"id":task}))
            .await
            .is_err()
    );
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

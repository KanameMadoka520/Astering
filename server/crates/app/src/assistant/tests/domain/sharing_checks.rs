use super::*;
pub(super) async fn run(app: Application) {
    let Lab {
        app,
        owner,
        reader,
        visitor,
        token,
        project,
        task,
        _headers,
        ..
    } = lab(app).await;
    let child = post(
        &app,
        "/projects",
        &_headers,
        json!({"title":"事项","parent_project_id":project}),
    )
    .await["id"]
        .as_i64()
        .unwrap();
    let chat = Chat::new(&app, &token).await;
    let finder = json!({"project_id":project,"query":"@synthetic-74"});
    assert!(
        invoke(
            &app,
            &reader,
            "list_project_share_candidates",
            finder.clone()
        )
        .await
        .is_err()
    );
    let candidates = invoke(&app, &owner, "list_project_share_candidates", finder)
        .await
        .unwrap();
    let invite = &candidates["items"][0];
    assert_eq!(invite["user_id"], 74);
    assert_eq!(invite["permission"], "none");
    assert!(invite.get("email").is_none());
    for name in ["%", ",", "___"] {
        assert!(
            invoke(
                &app,
                &owner,
                "list_project_share_candidates",
                json!({"project_id":project,"query":name})
            )
            .await
            .is_err()
        );
    }
    let params =
        json!({"project_id":project,"user_id":74,"username":"synthetic-74","request_review":true});
    let wrong = json!({"project_id":project,"user_id":74,"username":"synthetic-73"});
    assert!(
        app.prepare(&owner, &request("share_project", wrong))
            .await
            .is_err()
    );
    let plan = app
        .prepare(&owner, &request("share_project", params.clone()))
        .await
        .unwrap();
    assert!(plan.project_ids.contains(&project) && plan.project_ids.contains(&child));
    let restricted: Options =
        serde_json::from_value(json!({"mode":"write","write_project_ids":[project]})).unwrap();
    let metadata = app
        .catalog(&owner, &restricted)
        .await
        .unwrap()
        .into_iter()
        .find(|d| d.name == "share_project")
        .unwrap();
    assert_eq!(restricted.review(&metadata, &plan), Err(ToolError::Denied));
    let pending = chat
        .dispatch(
            "share_project",
            params.clone(),
            json!({}),
            "awaiting_approval",
        )
        .await;
    let receipt = reply(&chat.approve(&pending).await);
    assert_eq!(receipt["permission"], "read");
    assert_eq!(receipt["effective_permission"], "read");
    assert_eq!(receipt["descendant_count"], 1);
    let list = invoke(
        &app,
        &visitor,
        "list_project_users",
        json!({"project_id":project}),
    )
    .await
    .unwrap();
    assert_eq!(list["total"], 2);
    assert!(list["items"][0].get("email").is_none());
    let edit =
        json!({"project_id":project,"user_id":74,"username":"synthetic-74","permission":"write"});
    assert!(
        app.prepare(&visitor, &request("update_project_share", edit.clone()))
            .await
            .is_err()
    );
    let drop = request("remove_project_share", params.clone());
    let old = app.prepare(&owner, &drop).await.unwrap();
    let updated = invoke(&app, &owner, "update_project_share", edit)
        .await
        .unwrap();
    assert_eq!(updated["effective_permission"], "write");
    assert!(
        app.execute(&owner, &drop, &old, Uuid::new_v4())
            .await
            .is_err()
    );
    invoke(&app, &owner, "assign_task", json!({"id":task,"user_id":74}))
        .await
        .unwrap();
    let removed = invoke(&app, &owner, "remove_project_share", params)
        .await
        .unwrap();
    assert_eq!(removed["permission"], "none");
    assert_eq!(removed["effective_permission"], "none");
    assert!(
        invoke(&app, &visitor, "get_project", json!({"id":child}))
            .await
            .is_err()
    );
    let count = sqlx::query_scalar::<_, i64>(
        "SELECT count(*) FROM task_assignees WHERE task_id=$1 AND user_id=74",
    )
    .bind(task)
    .fetch_one(&app.0.pool)
    .await
    .unwrap();
    assert_eq!(count, 0);
}

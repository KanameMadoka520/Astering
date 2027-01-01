use super::*;

pub(super) async fn run(app: Application) {
    let Lab {
        app,
        owner,
        reader,
        visitor,
        token,
        project,
        _headers,
        ..
    } = lab(app).await;
    let child = post(
        &app,
        "/projects",
        &_headers,
        json!({"title":"资料整理","parent_project_id":project}),
    )
    .await["id"]
        .as_i64()
        .unwrap();
    let task = invoke(
        &app,
        &owner,
        "create_task",
        json!({"project_id":child,"title":"整理附件"}),
    )
    .await
    .unwrap()["id"]
        .as_i64()
        .unwrap();
    let tool = "find_task_assignees";
    let query = json!({"id":task,"query":"何老师"});
    sqlx::query("UPDATE users SET name='何老师' WHERE id=74")
        .execute(&app.0.pool)
        .await
        .unwrap();
    assert_eq!(
        invoke(&app, &owner, tool, query.clone()).await.unwrap(),
        json!({"task_id":task,"project_id":child,"items":[],"has_more":false})
    );
    assert_eq!(
        invoke(&app, &reader, tool, query.clone()).await,
        Err(ToolError::Denied)
    );
    assert_eq!(
        invoke(&app, &visitor, tool, query.clone()).await,
        Err(ToolError::Denied)
    );
    let team = post(&app, "/teams", &_headers, json!({"name":"资料小组"})).await["id"]
        .as_i64()
        .unwrap();
    let members = format!("/teams/{team}/members");
    post(
        &app,
        &members,
        &_headers,
        json!({"username":"synthetic-74"}),
    )
    .await;
    sqlx::query(
        "INSERT INTO team_projects(team_id,project_id,permission,created,updated)
         VALUES($1,$2,0,now(),now())",
    )
    .bind(team)
    .bind(project)
    .execute(&app.0.pool)
    .await
    .unwrap();

    let chat = Chat::new(&app, &token).await;
    let response = chat
        .dispatch(
            tool,
            query.clone(),
            json!({"mode":"read","write_project_ids":[child]}),
            "completed",
        )
        .await;
    let people = reply(&response);
    assert_eq!(
        people,
        json!({"task_id":task,"project_id":child,
            "items":[{"id":74,"name":"何老师","username":"synthetic-74","assigned":false}],
            "has_more":false})
    );
    assert_eq!(
        invoke(
            &app,
            &owner,
            tool,
            json!({"id":task,"query":"@SYNTHETIC-72"})
        )
        .await
        .unwrap()["items"][0]["id"],
        72
    );
    assert_eq!(
        invoke(
            &app,
            &owner,
            tool,
            json!({"id":task,"query":"@synthetic-7"})
        )
        .await
        .unwrap()["items"],
        json!([])
    );
    let restricted = chat
        .dispatch(
            tool,
            json!({"id":task,"query":"@synthetic-74"}),
            json!({"write_project_ids":[project]}),
            "completed",
        )
        .await;
    assert_eq!(action(&restricted)["success"], false);
    assert!(!action(&restricted).to_string().contains("何老师"));
    assert_eq!(
        invoke(&app, &visitor, tool, query.clone()).await,
        Err(ToolError::Denied)
    );
    invoke(&app, &owner, "assign_task", json!({"id":task,"user_id":74}))
        .await
        .unwrap();
    assert_eq!(
        invoke(&app, &owner, tool, query.clone()).await.unwrap()["items"][0]["assigned"],
        true
    );
    sqlx::query("UPDATE users SET status=2 WHERE id=74")
        .execute(&app.0.pool)
        .await
        .unwrap();
    assert_eq!(
        invoke(&app, &owner, tool, query.clone()).await.unwrap()["items"],
        json!([])
    );
    sqlx::query("UPDATE users SET status=1 WHERE id=74")
        .execute(&app.0.pool)
        .await
        .unwrap();
    api(
        &app.routes(),
        &token,
        "DELETE",
        &format!("{members}/synthetic-74"),
        Value::Null,
        204,
    )
    .await;
    assert_eq!(
        invoke(&app, &owner, tool, query).await.unwrap()["items"],
        json!([])
    );
}

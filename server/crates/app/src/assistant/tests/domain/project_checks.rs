use super::*;
pub(super) async fn run(app: Application) {
    use chrono::Datelike;
    let Lab {
        app,
        owner,
        reader,
        visitor,
        token,
        project,
        ..
    } = lab(app).await;
    let chat = Chat::new(&app, &token).await;
    let review = chat
        .dispatch(
            "create_project",
            json!({"title":"实地调查","description":"<p>第一站</p>"}),
            json!({"approval":"auto"}),
            "awaiting_approval",
        )
        .await;
    let result = chat.approve(&review).await;
    verified(&result);
    let id = reply(&result)["id"].as_i64().unwrap();
    let views = invoke(&app, &owner, "list_project_views", json!({"project_id":id}))
        .await
        .unwrap();
    assert!(
        views["views"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["view_kind"] == "kanban")
    );
    let edited = invoke(
        &app,
        &owner,
        "update_project",
        json!({"id":id,"hex_color":"334455","is_favorite":true,"identifier":"sea"}),
    )
    .await
    .unwrap();
    assert_eq!(edited["is_favorite"], true);
    assert_eq!(edited["identifier"], "SEA");
    let known = invoke(&app, &owner, "get_project", json!({"id":id}))
        .await
        .unwrap();
    assert!(known["position"].is_number());
    assert_eq!(known["hex_color"], "334455");
    assert_eq!(known["identifier"], "SEA");
    assert_eq!(known["views"], reply(&result)["views"]);
    assert!(known["views"].as_array().unwrap().iter().all(|v| {
        v["id"].as_i64().is_some_and(|id| id > 0)
            && v["position"].is_number()
            && v.get("filter").is_none()
            && v.get("bucket_configuration").is_none()
    }));
    assert_eq!(known["description"], "<p>第一站</p>");
    assert!(
        app.prepare(
            &reader,
            &request("update_project", json!({"id":project,"title":"Edit"}))
        )
        .await
        .is_err()
    );
    let key = json!({"id":project});
    let notice = invoke(&app, &reader, "get_project_announcement", key.clone())
        .await
        .unwrap();
    let edit = json!({"id":project,"title":"全员可见","content":"<p>8:00 集合</p><script>drop</script>","revision":notice["revision"]});
    assert!(
        invoke(&app, &visitor, "get_project_announcement", key.clone())
            .await
            .is_err()
    );
    let published = invoke(&app, &owner, "update_project_announcement", edit.clone())
        .await
        .unwrap();
    assert_eq!(published["revision"], 1);
    assert!(!published["content"].as_str().unwrap().contains("script"));
    assert!(
        invoke(&app, &owner, "update_project_announcement", edit)
            .await
            .is_err()
    );
    let cleared = invoke(
        &app,
        &owner,
        "update_project_announcement",
        json!({"id":project,"title":"","content":"","revision":1}),
    )
    .await
    .unwrap();
    assert_eq!(cleared["title"], "");
    assert_eq!(cleared["content"], "");
    let scheduled = json!({"project_id":project,"title":"资料整理","start_date":"2029-01-03T02:00:00Z","end_date":"2029-01-06T09:00:00Z"});
    invoke(&app, &owner, "create_task", scheduled)
        .await
        .unwrap();
    let coverage = invoke(
        &app,
        &reader,
        "list_project_timeline",
        json!({"year":2029,"project_id":project,"status":"active"}),
    )
    .await
    .unwrap();
    assert_eq!(coverage["scheduled_days"], 4);
    let mark = json!({"id":project,"completed":true});
    assert!(
        app.prepare(&reader, &request("set_project_completed", mark.clone()))
            .await
            .is_err()
    );
    let done = invoke(&app, &owner, "set_project_completed", mark)
        .await
        .unwrap();
    assert_eq!(done["is_completed"], true);
    let completed = invoke(&app, &reader, "get_project", json!({"id":project}))
        .await
        .unwrap();
    assert!(
        completed["completed_at"]
            .as_str()
            .is_some_and(|s| !s.starts_with("0001"))
    );
    let year = chrono::Utc::now().year();
    let events = invoke(
        &app,
        &reader,
        "list_project_history",
        json!({"year":year,"kind":"all","project_id":project}),
    )
    .await
    .unwrap();
    assert_eq!(events["items"][0]["kind"], "completed");
    let open = invoke(
        &app,
        &owner,
        "set_project_completed",
        json!({"id":project,"completed":false}),
    )
    .await
    .unwrap();
    assert_eq!(open["is_completed"], false);
    let reopened = invoke(&app, &reader, "get_project", json!({"id":project}))
        .await
        .unwrap();
    assert!(reopened.get("completed_at").is_none());
}

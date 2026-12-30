use super::*;

pub(super) async fn run(app: Application) {
    let Lab {
        app,
        owner,
        reader,
        visitor,
        token,
        ..
    } = lab(app).await;
    let chat = Chat::new(&app, &token).await;
    let opts = json!({"tool_modules":{"project_tasks":"off","notes":"write","compass":"off"}});
    let available = |opts: Value| serde_json::from_value::<Options>(opts).unwrap();
    let default_tools = app.catalog(&owner, &Options::default()).await.unwrap();
    assert!(default_tools.iter().all(|d| d.module != Module::Notes));
    let limited = app
        .catalog(
            &owner,
            &available(
                json!({"mode":"write","tool_modules":{"project_tasks":"off","notes":"read"}}),
            ),
        )
        .await
        .unwrap();
    assert_eq!(limited.len(), 3);
    assert!(
        !limited
            .iter()
            .any(|d| d.name == "update_note" || d.name == "delete_note")
    );
    let article = "笔记🤖\n正文";
    let creation = chat
        .dispatch(
            "create_note",
            json!({"title":"日常","content":article}),
            opts.clone(),
            "completed",
        )
        .await;
    let note = reply(&creation);
    verified(&creation);
    let id = note["note_id"].as_i64().unwrap();
    let rev = note["note"]["revision"].as_i64().unwrap();
    let first = invoke(&app, &owner, "get_note", json!({"id":id,"max_chars":3}))
        .await
        .unwrap();
    assert_eq!(first["content_page"]["text"], "笔记🤖");
    assert_eq!(first["content_page"]["total"], 6);
    let head = json!({"id":id,"offset":3,"expected_revision":rev});
    assert_eq!(
        invoke(&app, &owner, "get_note", head.clone())
            .await
            .unwrap()["content_page"]["text"],
        "\n正文"
    );
    assert!(
        invoke(&app, &owner, "get_note", json!({"id":id,"offset":3}))
            .await
            .is_err()
    );
    let append = json!({"id":id,"expected_revision":rev,"append_content":"。","pinned":true});
    for other in [&reader, &visitor] {
        assert!(
            invoke(&app, other, "get_note", json!({"id":id}))
                .await
                .is_err()
        );
        assert!(
            app.prepare(other, &request("update_note", append.clone()))
                .await
                .is_err()
        );
        assert_eq!(
            invoke(&app, other, "list_notes", json!({"query":"日常"}))
                .await
                .unwrap()["total"],
            0
        );
    }
    let edited = invoke(&app, &owner, "update_note", append.clone())
        .await
        .unwrap();
    assert_eq!(edited["note"]["revision"], rev + 1);
    assert!(invoke(&app, &owner, "update_note", append).await.is_err());
    assert!(invoke(&app, &owner, "get_note", head).await.is_err());
    let search = invoke(
        &app,
        &owner,
        "list_notes",
        json!({"query":"日常","pinned":true}),
    )
    .await
    .unwrap();
    assert_eq!(search["items"][0]["id"], id);
    let remove = json!({"id":id,"expected_revision":rev+1});
    let deletion = request("delete_note", remove.clone());
    let stale = app.prepare(&owner, &deletion).await.unwrap();
    let text = json!({"client_id":Uuid::new_v4().to_string(),"start_ms":0,"end_ms":3500,"text":"声纹原始记录"});
    let service = app.routes();
    let row = api(
        &service,
        &token,
        "POST",
        &format!("/notes/{id}/segments"),
        text,
        201,
    )
    .await;
    assert!(
        app.execute(&owner, &deletion, &stale, Uuid::new_v4())
            .await
            .is_err()
    );
    let segment = json!({"id":id,"segment_id":row["id"],"offset":2,"max_chars":2});
    assert!(
        invoke(&app, &visitor, "list_note_segments", segment.clone())
            .await
            .is_err()
    );
    assert_eq!(
        invoke(&app, &owner, "list_note_segments", segment)
            .await
            .unwrap()["text_page"]["text"],
        "原始"
    );
    let last = invoke(
        &app,
        &owner,
        "list_note_segments",
        json!({"id":id,"latest":true}),
    )
    .await
    .unwrap();
    assert_eq!(last["items"][0]["id"], row["id"]);
    // A project membership never confers note access. Once invited, even a
    // previously prepared tool call must pass the current document role again.
    let person = sqlx::query_scalar::<_, String>("SELECT username FROM users WHERE id=73")
        .fetch_one(&app.0.pool)
        .await
        .unwrap();
    let members = format!("/notes/{id}/members");
    let grant = |role: &str, version: i64| json!({"username":person, "role":role, "expected_version":version});
    api(&service, &token, "PUT", &members, grant("viewer", 1), 200).await;
    assert_eq!(
        invoke(&app, &reader, "get_note", json!({"id":id}))
            .await
            .unwrap()["note"]["role"],
        "viewer"
    );
    let amendment = json!({"id":id,"expected_revision":rev+1,"append_content":"协作补记"});
    let tool = request("update_note", amendment.clone());
    assert!(app.prepare(&reader, &tool).await.is_err());
    api(&service, &token, "PUT", &members, grant("editor", 2), 200).await;
    assert!(app.prepare(&reader, &deletion).await.is_err());
    let ready = app.prepare(&reader, &tool).await.unwrap();
    api(&service, &token, "PUT", &members, grant("viewer", 3), 200).await;
    assert!(
        app.execute(&reader, &tool, &ready, Uuid::new_v4())
            .await
            .is_err()
    );
    api(&service, &token, "PUT", &members, grant("editor", 4), 200).await;
    assert_eq!(
        invoke(&app, &reader, "update_note", amendment)
            .await
            .unwrap()["note"]["revision"],
        rev + 2
    );
    let history = sqlx::query_as::<_,(i64,i64)>("SELECT revision,author_id FROM astering_note_activity WHERE note_id=$1 AND kind='assistant' ORDER BY revision")
        .bind(id).fetch_all(&app.0.pool).await.unwrap();
    assert_eq!(history, vec![(1, 72), (2, 72), (3, 73)]);
    api(
        &service,
        &token,
        "PUT",
        &members,
        json!({"username":person,"user_id":73,"role":"remove","expected_version":5}),
        200,
    )
    .await;
    assert!(
        invoke(&app, &reader, "get_note", json!({"id":id}))
            .await
            .is_err()
    );
    let remove = json!({"id":id,"expected_revision":rev+2});
    let mut approve = opts;
    approve["allow_delete"] = true.into();
    approve["approval"] = "smart".into();
    let pending = chat
        .dispatch("delete_note", remove, approve, "awaiting_approval")
        .await;
    let gone = chat.approve(&pending).await;
    assert_eq!(reply(&gone)["deleted"], true);
    assert!(
        invoke(&app, &owner, "get_note", json!({"id":id}))
            .await
            .is_err()
    );
    assert!(
        invoke(&app, &owner, "list_note_segments", json!({"id":id}))
            .await
            .is_err()
    );
}

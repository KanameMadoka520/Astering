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

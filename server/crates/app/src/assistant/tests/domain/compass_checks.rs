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
    let opts = json!({"tool_modules":{"project_tasks":"off","notes":"off","compass":"write"},"approval":"auto"});
    let default_tools = app.catalog(&owner, &Options::default()).await.unwrap();
    assert!(default_tools.iter().all(|d| d.module != Module::Compass));
    let limited: Options = serde_json::from_value(
        json!({"mode":"write","tool_modules":{"project_tasks":"off","compass":"read"}}),
    )
    .unwrap();
    let allowed = app.catalog(&owner, &limited).await.unwrap();
    assert_eq!(allowed.len(), 7);
    assert!(!allowed.iter().any(|d| d.name == "update_compass_entry"));
    let pending = chat
        .dispatch(
            "create_compass_space",
            json!({"title":"夜航"}),
            opts.clone(),
            "awaiting_approval",
        )
        .await;
    let turn = chat.approve(&pending).await;
    let private = reply(&turn);
    verified(&turn);
    let id = private["id"].as_i64().unwrap();
    assert_eq!(private["revision"], 1);
    assert!(
        invoke(&app, &reader, "get_compass_space", json!({"id":id}))
            .await
            .is_err()
    );
    let mine = invoke(&app, &owner, "list_compass_spaces", json!({"query":"夜航"}))
        .await
        .unwrap();
    assert_eq!(mine["total"], 1);
    let personal = invoke(
        &app,
        &owner,
        "update_compass_space",
        json!({"id":id,"revision":1,"motto":"Over the moon."}),
    )
    .await
    .unwrap();
    assert_eq!(personal["revision"], 2);
    let group=sqlx::query_scalar::<_,i64>("INSERT INTO teams(name,description,is_public,created_by_id,created,updated,external_id,issuer) VALUES('Space','',false,72,now(),now(),'','') RETURNING id").fetch_one(&app.0.pool).await.unwrap();
    sqlx::query("INSERT INTO team_members(team_id,user_id,admin,created) VALUES($1,72,true,now()),($1,73,false,now())").bind(group).execute(&app.0.pool).await.unwrap();
    let shared = json!({"team_id":group,"title":"共建星图"});
    assert!(
        app.prepare(&reader, &request("create_compass_space", shared.clone()))
            .await
            .is_err()
    );
    let sky = invoke(&app, &owner, "create_compass_space", shared)
        .await
        .unwrap();
    let sid = sky["id"].as_i64().unwrap();
    assert!(
        invoke(
            &app,
            &reader,
            "update_compass_space",
            json!({"id":sid,"revision":1,"title":"Edit"})
        )
        .await
        .is_err()
    );
    assert!(
        invoke(
            &app,
            &visitor,
            "list_compass_entries",
            json!({"space_id":sid})
        )
        .await
        .is_err()
    );
    let data = json!({"space_id":sid,"title":"第一条","kind":"principle","content":"<p>第一</p><script>hidden</script>","category":"项目","tags":["计划","计划"]});
    let created = invoke(&app, &reader, "create_compass_entry", data)
        .await
        .unwrap();
    let entry = created["id"].as_i64().unwrap();
    let hidden = json!({"id":entry,"revision":1,"content":"<img data-compass-image='8901'>"});
    assert!(
        invoke(&app, &owner, "update_compass_entry", hidden)
            .await
            .is_err()
    );
    let keywords = invoke(
        &app,
        &reader,
        "list_compass_topics",
        json!({"space_id":sid}),
    )
    .await
    .unwrap();
    assert_eq!(keywords["tags"][0]["count"], 1);
    let filtered = invoke(
        &app,
        &reader,
        "list_compass_entries",
        json!({"space_id":sid,"tag":"计划","state":"all","sort":"updated"}),
    )
    .await
    .unwrap();
    assert_eq!(filtered["total"], 1);
    let initial = invoke(&app, &owner, "get_compass_entry", json!({"id":entry}))
        .await
        .unwrap();
    assert_eq!(initial["content"], "<p>第一</p>");
    assert_eq!(initial["created_by"]["id"], 73);
    assert_eq!(initial["updated_by"]["id"], 73);
    assert_eq!(initial["created_source"], "arona");
    assert_eq!(initial["source"], "arona");
    assert_eq!(initial["actions"], json!(["created"]));
    let next = json!({"id":entry,"revision":1,"title":"新标题","content":"<p>第二</p>","pinned":true,"state":"archived"});
    let changed = invoke(&app, &reader, "update_compass_entry", next.clone())
        .await
        .unwrap();
    assert_eq!(changed["revision"], 2);
    assert!(
        invoke(&app, &owner, "update_compass_entry", next)
            .await
            .is_err()
    );
    let history = invoke(&app, &owner, "list_compass_revisions", json!({"id":entry}))
        .await
        .unwrap();
    assert_eq!(history["total"], 2);
    assert_eq!(history["items"][0]["source"], "arona");
    assert_eq!(
        history["items"][0]["actions"],
        json!(["edited", "archived", "pinned"])
    );
    let snapshot = json!({"id":entry,"revision":1});
    let old = invoke(&app, &reader, "get_compass_revision", snapshot.clone())
        .await
        .unwrap();
    assert_eq!(old["max_permission"], 1);
    let restore = json!({"id":entry,"revision":1,"expected_revision":2});
    let queued = chat
        .dispatch(
            "restore_compass_revision",
            restore,
            opts,
            "awaiting_approval",
        )
        .await;
    let restored = reply(&chat.approve(&queued).await);
    assert_eq!(restored["revision"], 3);
    assert_eq!(restored["state"], "archived");
    assert_eq!(restored["pinned"], true);
    assert_eq!(restored["title"], "第一条");
    let edit = request(
        "update_compass_entry",
        json!({"id":entry,"revision":3,"title":"Later"}),
    );
    let stale = app.prepare(&reader, &edit).await.unwrap();
    let grants: Options =
        serde_json::from_value(json!({"mode":"write","tool_modules":{"compass":"write"}})).unwrap();
    let raw = created.to_string();
    let receipt = astering_conversations::HistoricalResult {
        tool: "create_compass_entry",
        arguments: "{}",
        result: &raw,
        request_content: true,
        project_ids: &[],
        has_operation: true,
    };
    assert_eq!(
        app.history_access(&reader, &grants, &[receipt])
            .await
            .unwrap(),
        [true]
    );
    assert_eq!(
        app.history_access(&reader, &limited, &[receipt])
            .await
            .unwrap(),
        [false]
    );
    let service = app.routes();
    let another = api(
        &service,
        &token,
        "POST",
        &format!("/compass/spaces/{sid}/entries"),
        json!({"title":"Whole team first"}),
        201,
    )
    .await;
    let shared_id = another["id"].as_i64().unwrap();
    let update = invoke(
        &app,
        &reader,
        "update_compass_entry",
        json!({"id":shared_id,"revision":1,"title":"Reader update"}),
    )
    .await
    .unwrap()
    .to_string();
    let previously_visible = astering_conversations::HistoricalResult {
        tool: "update_compass_entry",
        arguments: "{}",
        result: &update,
        request_content: true,
        project_ids: &[],
        has_operation: true,
    };
    assert_eq!(
        app.history_access(&reader, &grants, &[previously_visible])
            .await
            .unwrap(),
        [true]
    );
    api(
        &service,
        &token,
        "PATCH",
        &format!("/compass/entries/{shared_id}"),
        json!({"revision":2,"audience":{"member_ids":[],"team_ids":[]}}),
        200,
    )
    .await;
    assert_eq!(
        app.history_access(&reader, &grants, &[previously_visible])
            .await
            .unwrap(),
        [false]
    );
    assert!(
        invoke(&app, &reader, "get_compass_entry", json!({"id":shared_id}))
            .await
            .is_err()
    );
    sqlx::query("DELETE FROM team_members WHERE user_id=73 AND team_id=$1")
        .bind(group)
        .execute(&app.0.pool)
        .await
        .unwrap();
    assert_eq!(
        app.history_access(&reader, &grants, &[receipt])
            .await
            .unwrap(),
        [false]
    );
    assert!(
        app.execute(&reader, &edit, &stale, Uuid::new_v4())
            .await
            .is_err()
    );
    assert!(
        invoke(&app, &reader, "get_compass_revision", snapshot)
            .await
            .is_err()
    );
    let still = invoke(&app, &owner, "get_compass_entry", json!({"id":entry}))
        .await
        .unwrap();
    assert_eq!(still["content"], initial["content"]);
    assert_eq!(still["revision"], 3);
    assert_eq!(still["created_by_id"], 73);
    assert!(still.get("created_by").is_none());
    assert_eq!(still["updated_by"]["id"], 72);
    assert_eq!(still["actions"], json!(["restored_revision"]));
    assert_eq!(still["source"], "arona");
    assert_eq!(still["restored_from_revision"], 1);
}

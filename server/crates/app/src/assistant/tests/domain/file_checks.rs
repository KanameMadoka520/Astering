use super::*;

pub(super) async fn run(app: Application) {
    let Lab {
        app,
        project,
        task,
        owner,
        token,
        reader_token,
        visitor_token,
        ..
    } = lab(app).await;
    let service = Chat::new(&app, &token).await;
    let blocked =
        serde_json::from_value(json!({"mode":"write","tool_modules":{"project_tasks":"read"}}))
            .unwrap();
    assert!(
        app.catalog(&owner, &blocked)
            .await
            .unwrap()
            .iter()
            .all(|d| d.name != "attach_chat_files_to_task")
    );

    let ordinary_text = "private transcript exact contents";
    let archive_bytes = b"PK\x03\x04\x00archive-private-exact-contents";
    let uploaded = service
        .upload_file("notes.txt", ordinary_text.as_bytes())
        .await;
    let web = app.routes();
    let archived = upload_form(
        &web,
        &token,
        "/drive/files",
        "release.zip",
        archive_bytes,
        StatusCode::OK,
    )
    .await;
    let zip_file = archived["file_id"].as_i64().unwrap();
    assert_eq!(archived["origin_kind"], "drive");
    let from_drive = format!("{}/attachments/from-drive", service.path);
    let reader = Chat::new(&app, &reader_token).await;
    api(
        &reader.service,
        &reader_token,
        "POST",
        &format!("{}/attachments/from-drive", reader.path),
        json!({"file_id":zip_file}),
        404,
    )
    .await;
    let select = || {
        api(
            &service.service,
            &token,
            "POST",
            &from_drive,
            json!({"file_id":zip_file}),
            201,
        )
    };
    let archive = select().await;
    assert_eq!(archive["drive_file_id"], zip_file);
    assert_eq!(select().await, archive);
    for (id, expected) in [
        (uploaded["drive_file_id"].as_i64().unwrap(), "chat"),
        (zip_file, "drive"),
    ] {
        let origin: String =
            sqlx::query_scalar("SELECT origin_kind FROM drive_files WHERE file_id=$1")
                .bind(id)
                .fetch_one(&app.0.pool)
                .await
                .unwrap();
        assert_eq!(origin, expected);
    }

    let tool = "attach_chat_files_to_task";
    let args = json!({"id":task,"attachment_ids":[archive["id"],uploaded["id"]]});
    let draft = service
        .dispatch(tool, args.clone(), json!({}), "completed")
        .await;
    assert_eq!(action(&draft)["success"], false);
    let sent = service
        .dispatch(
            tool,
            args.clone(),
            json!({
                "attachment_ids":[archive["id"],uploaded["id"]],
                "write_project_ids":[project+1]
            }),
            "completed",
        )
        .await;
    assert_eq!(action(&sent)["success"], false);
    {
        let context = service.mock.attachment_context.lock().unwrap();
        assert!(context.contains("release.zip") && context.contains("notes.txt"));
        assert!(context.contains(archive["id"].as_str().unwrap()));
        assert!(!context.contains(ordinary_text));
        assert!(!context.contains("archive-private-exact-contents"));
        assert!(!context.contains("drive_file_id"));
    }

    let reader_file = reader.upload_file("reader.txt", b"reader content").await;
    let denied = reader
        .dispatch(
            tool,
            json!({"id":task,"attachment_ids":[reader_file["id"]]}),
            json!({"attachment_ids":[reader_file["id"]]}),
            "completed",
        )
        .await;
    assert_eq!(action(&denied)["success"], false);

    let mut request_review = args.clone();
    request_review["request_review"] = true.into();
    let pending = service
        .dispatch(tool, request_review, json!({}), "awaiting_approval")
        .await;
    let after: Value =
        serde_json::from_str(pending["result"]["pending"]["after"].as_str().unwrap()).unwrap();
    assert_eq!(after["sharing"], "task_readers");
    assert_eq!(after["attachments"].as_array().unwrap().len(), 2);
    sqlx::query("UPDATE drive_files SET revision=revision+1 WHERE file_id=$1")
        .bind(zip_file)
        .execute(&app.0.pool)
        .await
        .unwrap();
    let review = format!("{}/review", service.path);
    let initial = &pending["result"]["pending"];
    api(
        &service.service,
        &token,
        "POST",
        &review,
        json!({"decision":"approve","turn_id":pending["id"],"operation_id":initial["id"]}),
        201,
    )
    .await;
    let revised = service.wait("awaiting_approval").await;
    let refreshed = &revised["result"]["pending"];
    assert_ne!(refreshed["version"], initial["version"]);
    assert_ne!(refreshed["id"], initial["id"]);
    assert_eq!(refreshed["approved"], false);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM task_attachments WHERE task_id=$1")
            .bind(task)
            .fetch_one(&app.0.pool)
            .await
            .unwrap(),
        0
    );

    api(
        &service.service,
        &token,
        "POST",
        &review,
        json!({"decision":"reject","turn_id":revised["id"],"operation_id":refreshed["id"]}),
        201,
    )
    .await;
    assert_eq!(action(&service.wait("completed").await)["success"], false);
    let originals =
        || sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM files").fetch_one(&app.0.pool);
    let before = originals().await.unwrap();

    let pending = service
        .dispatch(
            tool,
            args.clone(),
            json!({
                "approval":"review",
                "attachment_ids":[uploaded["id"]],
                "read_text_attachment_ids":[uploaded["id"]]
            }),
            "awaiting_approval",
        )
        .await;
    assert!(
        service
            .mock
            .attachment_context
            .lock()
            .unwrap()
            .contains(ordinary_text)
    );
    let finished = service.approve(&pending).await;
    verified(&finished);
    assert_eq!(finished["result"]["operations"][0]["approved"], true);
    assert!(
        service
            .mock
            .attachment_context
            .lock()
            .unwrap()
            .contains(ordinary_text)
    );
    let result = reply(&finished);
    assert_eq!(result["task_id"], task);
    assert_eq!(result["project_id"], project);
    assert_eq!(result["operation_id"], action(&finished)["result_ref"]);
    assert_eq!(result["attachments"][0]["attachment_id"], archive["id"]);
    assert_eq!(result["attachments"][0]["inserted"], true);
    assert_eq!(result["attachments"][1]["inserted"], true);
    let again = service
        .dispatch(tool, args.clone(), json!({}), "completed")
        .await;
    assert!(
        !service
            .mock
            .attachment_context
            .lock()
            .unwrap()
            .contains(ordinary_text)
    );
    assert_eq!(
        reply(&again)["attachments"][0]["id"],
        result["attachments"][0]["id"]
    );
    assert_eq!(reply(&again)["attachments"][0]["inserted"], false);
    assert_eq!(reply(&again)["attachments"][1]["inserted"], false);
    verified(&again);
    assert_eq!(again["result"]["operations"][0]["approved"], false);
    assert_eq!(originals().await.unwrap(), before);
    let attached = result["attachments"][0]["id"].as_i64().unwrap();

    let files = invoke(&app, &owner, "get_task", json!({"id":task}))
        .await
        .unwrap();
    assert_eq!(files["attachments"].as_array().unwrap().len(), 2);
    let file: i64 = sqlx::query_scalar("SELECT file_id FROM task_attachments WHERE id=$1")
        .bind(attached)
        .fetch_one(&app.0.pool)
        .await
        .unwrap();
    assert_eq!(file, zip_file);
    api(
        &service.service,
        &token,
        "DELETE",
        &service.path,
        Value::Null,
        204,
    )
    .await;
    let path = format!("/api/v2/tasks/{task}/attachments/{attached}");
    let fetch = |request_path: String, credential: &str| {
        web.clone().oneshot(
            Request::get(request_path)
                .header(header::AUTHORIZATION, credential)
                .body(Body::empty())
                .unwrap(),
        )
    };
    let allowed = fetch(path.clone(), &reader_token).await.unwrap();
    assert_eq!(allowed.status(), StatusCode::OK);
    assert!(
        allowed.headers()[header::CACHE_CONTROL]
            .to_str()
            .unwrap()
            .split(',')
            .any(|directive| directive.trim() == "no-store")
    );
    assert_eq!(
        to_bytes(allowed.into_body(), 1024).await.unwrap().as_ref(),
        archive_bytes
    );
    assert!(
        !fetch(path, &visitor_token)
            .await
            .unwrap()
            .status()
            .is_success()
    );
    let drive_path = format!("/api/v2/drive/files/{zip_file}/download");
    assert!(
        !fetch(drive_path, &reader_token)
            .await
            .unwrap()
            .status()
            .is_success()
    );
}

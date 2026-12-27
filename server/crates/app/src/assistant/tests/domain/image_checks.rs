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
        ..
    } = lab(app).await;
    let service = Chat::new(&app, &token).await;
    let image = service.upload().await;
    let params = json!({"project_id":project});
    let read = || invoke(&app, &reader, "get_project_background", params.clone());
    assert_eq!(read().await.unwrap()["has_background"], false);
    assert!(
        invoke(&app, &visitor, "get_project_background", params.clone())
            .await
            .is_err()
    );
    let set = json!({"project_id":project,"source_id":image["id"],"request_review":true});
    assert!(
        app.check_image_destination(&reader, &request("set_project_background", set.clone()))
            .await
            .is_err()
    );
    let draft = service
        .dispatch(
            "list_project_background_images",
            json!({}),
            json!({}),
            "completed",
        )
        .await;
    assert_eq!(reply(&draft)["items"], json!([]));
    let sent = service
        .dispatch(
            "list_project_background_images",
            json!({}),
            json!({"attachment_ids":[image["id"]]}),
            "completed",
        )
        .await;
    assert_eq!(reply(&sent)["items"][0]["source_id"], image["id"]);
    let denied = service
        .dispatch(
            "set_project_background",
            set.clone(),
            json!({"write_project_ids":[project+1]}),
            "completed",
        )
        .await;
    assert_eq!(action(&denied)["success"], false);
    let pending = service
        .dispatch(
            "set_project_background",
            set,
            json!({}),
            "awaiting_approval",
        )
        .await;
    let preview: Value =
        serde_json::from_str(pending["result"]["pending"]["after"].as_str().unwrap()).unwrap();
    assert!(preview["preview_jpeg"].as_str().unwrap().len() > 40);
    let committed = service.approve(&pending).await;
    assert_eq!(reply(&committed)["reused"], true);
    let id = reply(&committed)["drive_file_id"].as_i64().unwrap();
    let seen = read().await.unwrap();
    assert_eq!(seen, json!({"project_id":project,"has_background":true}));
    assert_eq!(
        invoke(&app, &owner, "get_project_background", params.clone())
            .await
            .unwrap()["drive_file_id"],
        id
    );
    let cleared = service
        .dispatch("clear_project_background", params, json!({}), "completed")
        .await;
    assert_eq!(reply(&cleared)["has_background"], false);
    let layout = || {
        invoke(
            &app,
            &owner,
            "get_task_description_layout",
            json!({"id":task}),
        )
    };
    let body = layout().await.unwrap();
    let insert = json!({"id":task,"attachment_id":image["id"],"description_version":body["description_version"],"position":"after","block_index":0,"alt":"海岸"});
    let inserted = service
        .dispatch("insert_chat_image", insert.clone(), json!({}), "completed")
        .await;
    let attachment = reply(&inserted)["attachment_id"].as_i64().unwrap();
    let details = invoke(&app, &reader, "get_task", json!({"id":task}))
        .await
        .unwrap();
    let card = details["attachments"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["id"] == attachment)
        .unwrap();
    assert_eq!(card["task_id"], task);
    assert_eq!(card["file"]["mime"], "image/png");
    assert_eq!(card["file"]["name"], card["name"]);
    assert!(card["file"]["size"].as_u64().unwrap() > 0);
    assert!(card.get("drive_file_id").is_none());
    let stale = service
        .dispatch("insert_chat_image", insert, json!({}), "completed")
        .await;
    assert_eq!(action(&stale)["success"], false);
    let target = |v: &Value| json!({"id":task,"description_version":v["description_version"],"image_index":0,"image_hash":v["images"][0]["image_hash"]});
    let body = layout().await.unwrap();
    assert_eq!(body["images"][0]["alt"], "海岸");
    let mut update = target(&body);
    update["alt"] = "群星".into();
    let changed = service
        .dispatch(
            "update_task_description_image",
            update,
            json!({}),
            "completed",
        )
        .await;
    assert_eq!(reply(&changed)["verified"], true);
    let body = layout().await.unwrap();
    assert_eq!(body["images"][0]["alt"], "群星");
    let removed = service
        .dispatch(
            "remove_task_description_image",
            target(&body),
            json!({}),
            "completed",
        )
        .await;
    assert_eq!(reply(&removed)["preserved_original"], true);
    assert_eq!(layout().await.unwrap()["images"], json!([]));
    let url = "https://images.example.test/coast.png";
    let save =
        json!({"source_id":format!("{:x}",Sha256::digest(format!("web-image\n{url}").as_bytes()))});
    let denied = service
        .dispatch(
            "save_chat_image_to_drive",
            save.clone(),
            json!({"message":url,"search_mode":"off"}),
            "completed",
        )
        .await;
    assert_eq!(action(&denied)["success"], false);
    assert_eq!(service.mock.downloads.load(Ordering::SeqCst), 0);
    let imported = service
        .dispatch(
            "save_chat_image_to_drive",
            save.clone(),
            json!({"message":url}),
            "completed",
        )
        .await;
    assert_eq!(reply(&imported)["reused"], false);
    let reused = service
        .dispatch(
            "save_chat_image_to_drive",
            save,
            json!({"search_mode":"off"}),
            "completed",
        )
        .await;
    assert_eq!(reply(&reused)["reused"], true);
    assert_eq!(
        reply(&imported)["drive_file_id"],
        reply(&reused)["drive_file_id"]
    );
    assert_eq!(service.mock.downloads.load(Ordering::SeqCst), 1);
    api(
        &service.service,
        &token,
        "DELETE",
        &service.path,
        Value::Null,
        204,
    )
    .await;
    let proof = sqlx::query_scalar::<_, i64>(
        "SELECT count(*) FROM task_attachments WHERE task_id=$1 AND id=$2 AND file_id=$3",
    )
    .bind(task)
    .bind(attachment)
    .bind(id)
    .fetch_one(&app.0.pool)
    .await
    .unwrap();
    assert_eq!(proof, 1);
}

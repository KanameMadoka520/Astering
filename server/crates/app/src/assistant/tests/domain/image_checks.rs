use super::*;

// Equivalent to TestTCYAIChatImageProjectViewLockPrecedesTaskLock. A queued
// image edit must wait for the manual view before taking the task row. Probe
// the actual conflict rather than treating an elapsed sleep as contention.
async fn view_before_task(
    app: &Application,
    owner: &Principal,
    project: i64,
    task: i64,
    args: &Value,
) {
    let mut blocker = app.0.pool.begin().await.unwrap();
    let views =
        sqlx::query("SELECT id FROM project_views WHERE project_id=$1 ORDER BY id FOR UPDATE")
            .bind(project)
            .fetch_all(&mut *blocker)
            .await
            .unwrap();
    assert!(!views.is_empty());
    const WAITING: &str =
        "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE NOT granted AND locktype='transactionid'
         AND transactionid::text=(txid_current() % 4294967296)::text)";
    let observe = async {
        while !sqlx::query_scalar::<_, bool>(WAITING)
            .fetch_one(&mut *blocker)
            .await
            .unwrap()
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let row: i64 = sqlx::query_scalar("SELECT id FROM tasks WHERE id=$1 FOR UPDATE NOWAIT")
            .bind(task)
            .fetch_one(&mut *blocker)
            .await
            .expect("blocked image editor must not hold the task");
        assert_eq!(row, task);
        blocker.rollback().await.unwrap();
    };
    let edit = request("update_task_description_image", args.clone());
    let (_, prepared) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(observe, app.prepare_image(owner, &edit, None))
    })
    .await
    .expect("image edit must wait on the held view lock");
    assert_eq!(prepared.unwrap().project_ids, vec![project]);
}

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
    let details = invoke(&app, &reader, "get_project", json!({"id":project}))
        .await
        .unwrap();
    assert_eq!(details["background_information"], json!({"Type":"upload"}));
    assert!(details.get("background_blur_hash").is_none());
    assert!(details.get("drive_file_id").is_none());
    let cleared = service
        .dispatch(
            "clear_project_background",
            params.clone(),
            json!({}),
            "completed",
        )
        .await;
    assert_eq!(reply(&cleared)["has_background"], false);
    let details = invoke(&app, &reader, "get_project", json!({"id":project}))
        .await
        .unwrap();
    assert!(details.get("background_information").is_none());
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
    view_before_task(&app, &owner, project, task, &update).await;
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
    // A project and a task keep independent references to the original
    // image. Remove the chat, then exercise actual file-serving routes as
    // another person with just read access to that project.
    let again = json!({"project_id":project,"source_id":image["id"],"request_review":true});
    let proposed = service
        .dispatch(
            "set_project_background",
            again,
            json!({}),
            "awaiting_approval",
        )
        .await;
    assert_eq!(
        reply(&service.approve(&proposed).await)["drive_file_id"],
        id
    );
    let insert = json!({"id":task,"attachment_id":image["id"],"description_version":layout().await.unwrap()["description_version"],"position":"after","block_index":1,"alt":"海岸"});
    let second = service
        .dispatch("insert_chat_image", insert, json!({}), "completed")
        .await;
    assert_eq!(reply(&second)["attachment_id"], attachment);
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
    assert_eq!(layout().await.unwrap()["images"][0]["alt"], "海岸");
    assert_eq!(read().await.unwrap()["has_background"], true);
    let (other, _, _) = account(&app, 75).await;
    sqlx::query("INSERT INTO users_projects(user_id,project_id,permission,created,updated) VALUES(75,$1,0,now(),now())")
        .bind(project).execute(&app.0.pool).await.unwrap();
    let task_path = format!("/tasks/{task}/attachments/{attachment}");
    let project_path = format!("/projects/{project}/background");
    let drive_path = format!("/drive/files/{id}/download");
    let routes = app.routes();
    async fn download(routes: &Router, auth: &str, path: &str, permitted: bool) {
        let request = Request::get(format!("/api/v2{path}"))
            .header(header::AUTHORIZATION, auth)
            .body(Body::empty())
            .unwrap();
        let response = routes.clone().oneshot(request).await.unwrap();
        if permitted {
            assert_eq!(response.status().as_u16(), 200, "{path}");
            assert_eq!(
                to_bytes(response.into_body(), 1024 * 1024)
                    .await
                    .unwrap()
                    .as_ref(),
                png(8)
            );
        } else {
            assert!(matches!(response.status().as_u16(), 403 | 404), "{path}");
        }
    }
    download(&routes, &other, &task_path, true).await;
    download(&routes, &other, &project_path, true).await;
    download(&routes, &other, &drive_path, false).await;
    download(&routes, &token, &drive_path, true).await;
    sqlx::query("DELETE FROM users_projects WHERE user_id=75 AND project_id=$1")
        .bind(project)
        .execute(&app.0.pool)
        .await
        .unwrap();
    download(&routes, &other, &task_path, false).await;
    download(&routes, &other, &project_path, false).await;
    download(&routes, &token, &drive_path, true).await;
}

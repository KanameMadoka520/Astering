use super::*;
pub(super) async fn conversation_cases(app: &Router, auth: &str, other: &str, shared: &str) {
    let chat = api(
        app,
        auth,
        "POST",
        BASE,
        json!({"title":"local evidence"}),
        201,
    )
    .await;
    let path = format!("{BASE}/{}", chat["id"].as_str().unwrap());
    let send = format!("{path}/messages");
    let payload = |message: &str| json!({"message":message,"request_id":Uuid::new_v4(),"connection_id":shared,"mode":"read","tool_modules":{"project_tasks":"off","notes":"off","compass":"off"}});
    api(app, auth, "POST", &send, payload("clarify-fixture"), 201).await;
    let question = wait_for(app, auth, &path, "awaiting_input").await;
    assert_eq!(question["result"]["choices"], json!(["今天", "明天"]));
    mark(
        "ask-choices",
        question["result"]["choices"].as_array().unwrap().len(),
    );
    let answer = json!({"decision":"answer","turn_id":question["id"],"answer":"明天"});
    let review = format!("{path}/review");
    api(app, other, "POST", &review, answer.clone(), 404).await;
    api(
        app,
        auth,
        "POST",
        &review,
        json!({"decision":"approve","turn_id":question["id"]}),
        409,
    )
    .await;
    api(
        app,
        auth,
        "POST",
        &review,
        json!({"decision":"answer","turn_id":question["id"],"answer":"  "}),
        409,
    )
    .await;
    api(app, auth, "POST", &review, answer.clone(), 201).await;
    let complete = wait_for(app, auth, &path, "completed").await;
    assert!(
        complete["result"]["reply"]
            .as_str()
            .is_some_and(|s| s.contains("明天"))
    );
    api(app, auth, "POST", &review, answer, 409).await;
    mark(
        "ask-consumed-once",
        complete["result"]["actions"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|action| action["tool"] == "ask_user" && action["success"] == true)
            .count(),
    );
    yes(
        "ask-pending",
        complete["result"]["pause"] == "question" || complete["result"]["pending"].is_object(),
    );
    let reference = complete["result"]["actions"][0]["result_ref"]
        .as_str()
        .unwrap();
    let page = format!("get-result-fixture:{reference}");
    api(app, auth, "POST", &send, payload(&page), 201).await;
    let read = wait_for(app, auth, &path, "completed").await;
    assert_eq!(read["result"]["actions"][0]["success"], true);
    yes("read-own", read["result"]["actions"][0]["success"] == true);
    let stolen = api(app, auth, "POST", BASE, json!({"title":"another"}), 201).await;
    let wrong = format!("{BASE}/{}", stolen["id"].as_str().unwrap());
    api(
        app,
        auth,
        "POST",
        &format!("{wrong}/messages"),
        payload(&page),
        201,
    )
    .await;
    let rejected = wait_for(app, auth, &wrong, "completed").await;
    assert_eq!(rejected["result"]["actions"][0]["success"], false);
    yes(
        "read-unrelated",
        rejected["result"]["actions"][0]["success"] == true,
    );
    let mut png = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgba8(2, 2)
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
    let img = upload(
        app,
        auth,
        &format!("{path}/attachments"),
        &png.into_inner(),
        201,
    )
    .await;
    api(app, auth, "POST", &send, payload("files-fixture"), 201).await;
    let list = wait_for(app, auth, &path, "completed").await;
    assert_eq!(list["result"]["actions"][1]["success"], true);
    let items = |row: &Value| {
        serde_json::from_str::<Value>(row["result"]["actions"][1]["result"].as_str().unwrap())
            .unwrap()
    };
    assert_eq!(items(&list)["total"], 0);
    mark(
        "list-draft",
        items(&list)["items"].as_array().unwrap().len(),
    );
    let mut attached = payload("files-fixture");
    attached["attachment_ids"] = json!([img["id"]]);
    api(app, auth, "POST", &send, attached, 201).await;
    let evidence = wait_for(app, auth, &path, "completed").await;
    assert_eq!(items(&evidence)["total"], 1);
    assert_eq!(items(&evidence)["items"][0]["id"], img["id"]);
    assert!(!items(&evidence).to_string().contains("drive_file_id"));
    assert_eq!(evidence["result"]["actions"][2]["success"], true);
    mark(
        "list-sent",
        items(&evidence)["items"].as_array().unwrap().len(),
    );
    assert_eq!(evidence["result"]["actions"][2]["tool"], "view_attachment");
    yes(
        "view-sent",
        evidence["result"]["actions"][2]["success"] == true,
    );
    let insert = || json!({"message":format!("fixture-image:{}",img["id"].as_str().unwrap()),"request_id":Uuid::new_v4(),"connection_id":shared,"mode":"write","write_project_ids":[77]});
    api(
        app,
        auth,
        "POST",
        &format!("{wrong}/messages"),
        insert(),
        201,
    )
    .await;
    let denied = wait_for(app, auth, &wrong, "completed").await;
    assert_eq!(denied["result"]["actions"][1]["success"], false);
    api(app, auth, "POST", &send, insert(), 201).await;
    let pending = wait_for(app, auth, &path, "awaiting_approval").await;
    api(app,auth,"POST",&review,json!({"decision":"approve","turn_id":pending["id"],"operation_id":pending["result"]["pending"]["id"]}),201).await;
    let done = wait_for(app, auth, &path, "completed").await;
    assert_eq!(done["result"]["actions"][1]["success"], true);
    api(app, auth, "POST", &send, payload("loop-fixture"), 201).await;
    let broken = wait_for(app, auth, &path, "failed").await;
    assert_eq!(broken["result"]["error_code"], "NO_PROGRESS");
    assert_eq!(broken["result"]["actions"].as_array().unwrap().len(), 8);
}

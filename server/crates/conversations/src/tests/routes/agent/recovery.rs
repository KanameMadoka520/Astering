use super::*;
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "uses a synthetic .81 Go checkpoint and an isolated PostgreSQL schema"]
async fn resume_v81() {
    isolated(resume).await
}
fn checkpoint(seed: &Value, id: Uuid, grant: Uuid, kind: &str) -> Value {
    let mut state = seed.clone();
    let shared = format!("shared-{grant}");
    state["input"]["connection_id"] = shared.clone().into();
    state["result"]["configuration"]["connection_id"] = shared.into();
    state["result"]["endpoint"] = format!("shared:{grant}").into();
    state["conversation_id"] = id.to_string().into();
    let completed =
        json!({"id":"first","type":"function","function":{"name":"update_task","arguments":"{}"}});
    state["messages"].as_array_mut().unwrap().extend([
        json!({"role":"assistant","content":"","tool_calls":[completed]}),
        json!({"role":"tool","content":"already-applied","tool_call_id":"first"}),
    ]);
    let mut status = "failed";
    let mut steering = json!([]);
    match kind {
        "approve" | "question" | "uncertain_approval" | "unpaired" => {
            let question = kind == "question";
            let call = if question {
                json!({"id":"second","type":"function","function":{"name":"ask_user","arguments":"{}"}})
            } else {
                json!({"id":"second","type":"function","function":{"name":"invoke_tool",
                      "arguments":json!({"name":"move_task","arguments":{}}).to_string()}})
            };
            state["result"]["stage"] = "review".into();
            state["result"]["error_code"] = "".into();
            state["pending"] = json!([call]);
            state["available"]
                .as_array_mut()
                .unwrap()
                .push("move_task".into());
            state["messages"]
                .as_array_mut()
                .unwrap()
                .push(json!({"role":"assistant","content":"", "tool_calls":[call]}));
            if question {
                status = "awaiting_input";
                state["result"]["question"] = "Do you want to proceed?".into();
                state["result"]["pause"] = "question".into();
            } else {
                status = "awaiting_approval";
                state["result"]["pause"] = "review".into();
                state["result"]["pending"] = json!({"id":Uuid::new_v4(),"tool":"move_task","arguments":"{}","status":"prepared","project_ids":[4],"approved":false,"version":"old-r1","units":1});
                if kind == "uncertain_approval" {
                    state["approved"] = state["result"]["pending"].clone();
                }
                if kind == "unpaired" {
                    state["pending"][0]["id"] = "not-the-same-call".into();
                }
            }
        }
        "budget" => {
            state["result"]["stage"] = "budget".into();
            state["result"]["pause"] = "budget".into();
            status = "paused";
        }
        "running" => status = "running",
        "steer" => {
            status = "stopped";
            steering = json!([{"id":Uuid::new_v4(),"request_id":"r2", "message":"prior steering", "status":"pending","created":"2026-03-01T04:05:07Z"}]);
        }
        "uncertain" => state["result"]["operations"][0]["status"] = "unknown".into(),
        "missing_receipt" => state["result"]["actions"] = json!([]),
        "wrong_receipt" => state["result"]["actions"][0]["tool"] = "replaced".into(),
        "external" => state["input"]["mcp_server_ids"] = json!(["old"]),
        "identity" => state["owner_id"] = A.0.into(),
        "model" => state["result"]["requested_model"] = "changed".into(),
        _ => (),
    }
    let turn = json!({"id":TURN,"prompt":state["input"]["message"],"started":"2026-03-01T04:05:06Z",
    "status":status,"request_id":state["input"]["request_id"],"result":state["result"],"steering":steering});
    let mut contexts = json!([[]]);
    if kind == "context" {
        contexts = json!([&state["messages"].as_array().unwrap()[1..]]);
        state = Value::Null;
    }
    json!({"id":id,"created":"2026-03-01T04:05:06Z","updated":"2026-03-01T04:05:06Z","turns":[turn],
      "states":[state], "contexts":contexts,"title":"compat","read_through_reply_id":""})
}

async fn simultaneous_approvals(app: &Router, auth: &str, url: &str, data: &Value) {
    let submit = || {
        app.clone().oneshot(
            Request::builder()
                .method("POST")
                .uri(url)
                .extension(ConnectInfo("127.0.0.1:8080".parse::<SocketAddr>().unwrap()))
                .header("content-type", "application/json")
                .header(header::AUTHORIZATION, auth)
                .body(Body::from(data.to_string()))
                .unwrap(),
        )
    };
    let (a, b) = tokio::join!(submit(), submit());
    let mut statuses = [a.unwrap().status().as_u16(), b.unwrap().status().as_u16()];
    statuses.sort();
    assert_eq!(statuses, [201, 409]);
}

async fn resume(db: PgPool, _: String) {
    let Harness {
        lab,
        app,
        a,
        b,
        c,
        tools,
        grant,
        ..
    } = harness(&db).await;
    let raw = std::process::Command::new(std::env::var("ASTERING_TEST_ORACLE").unwrap())
        .arg("resume")
        .output()
        .unwrap();
    assert!(raw.status.success());
    let seed: Value = serde_json::from_slice(&raw.stdout).unwrap();
    let mut image = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgba8(2, 2)
        .write_to(&mut image, image::ImageFormat::Png)
        .unwrap();
    let hash = digest(image.get_ref());
    fs::create_dir_all(lab.account(B).join("attachments")).unwrap();
    lab.files(B)
        .put_legacy_fixture(&hash, image.get_ref())
        .unwrap();
    let make = |kind: &str| {
        let id = Uuid::new_v4();
        let mut data = checkpoint(&seed, id, grant, kind);
        if matches!(kind, "image" | "foreign_image") {
            let list = json!([{"id":hash,"name":"prior.png","mime":"image/png","size":image.get_ref().len()}]);
            data["turns"][0]["attachments"] = list.clone();
            let request = &mut data["states"][0]["messages"][2];
            request["attachments"] = list;
            request["attachment_owner"] = if kind == "image" { B.0 } else { A.0 }.into();
            data["states"][0]["messages"][4]["content"] = "files-fixture".into();
        } else if matches!(kind, "read_result" | "read_hidden") {
            if kind == "read_result" {
                // TestTools only grants move_task. The legacy update_task
                // receipt must remain blocked even though we know its ref.
                for field in ["actions", "operations"] {
                    data["states"][0]["result"][field][0]["tool"] = "move_task".into();
                    data["turns"][0]["result"][field][0]["tool"] = "move_task".into();
                }
                data["states"][0]["messages"][3]["tool_calls"][0]["function"]["name"] =
                    "move_task".into();
            }
            let key = data["turns"][0]["result"]["actions"][0]["result_ref"]
                .as_str()
                .unwrap();
            data["states"][0]["messages"][4]["content"] =
                format!("get-result-fixture:{key}").into();
        }
        lab.write(B, id, &data);
        (format!("{BASE}/{id}"), data)
    };
    let retry = json!({"turn_id":TURN,"decision":"retry"});
    for (kind, boundary) in [
        ("uncertain", "uncertain"),
        ("uncertain_approval", "uncertain"),
        ("missing_receipt", "uncertain"),
        ("wrong_receipt", "uncertain"),
        ("unpaired", "uncertain"),
        ("identity", "incompatible"),
        ("foreign_image", "incompatible"),
        ("external", "external"),
    ] {
        let (path, raw) = make(kind);
        let x = api(&app, &b, "GET", &path, Value::Null, 200).await;
        assert_eq!(x["turns"][0]["resume_policy"], boundary, "{kind}");
        assert_ne!(x["turns"][0]["retryable"], true);
        let input = if matches!(kind, "uncertain_approval" | "unpaired") {
            json!({"turn_id":TURN,"decision":"approve","operation_id":raw["turns"][0]["result"]["pending"]["id"]})
        } else {
            retry.clone()
        };
        api(&app, &b, "POST", &format!("{path}/review"), input, 409).await;
    }
    let (path, _) = make("model");
    api(
        &app,
        &b,
        "POST",
        &format!("{path}/review"),
        retry.clone(),
        409,
    )
    .await;
    for kind in [
        "failed",
        "running",
        "context",
        "steer",
        "read_result",
        "read_hidden",
        "image",
        "question",
        "budget",
        "approve",
    ] {
        let (path, data) = make(kind);
        let before = api(&app, &b, "GET", &path, Value::Null, 200).await;
        assert_eq!(before["turns"][0]["resume_policy"], "recheck", "{kind}");
        let url = format!("{path}/review");
        let body = match kind {
            "question" => json!({"turn_id":TURN,"decision":"answer","answer":"continue once"}),
            "approve" => {
                json!({"turn_id":TURN,"decision":"approve","operation_id":before["turns"][0]["result"]["pending"]["id"]})
            }
            "budget" => json!({"turn_id":TURN,"decision":"continue"}),
            _ => retry.clone(),
        };
        for other in [&a, &c] {
            api(&app, other, "GET", &path, Value::Null, 404).await;
            api(&app, other, "POST", &url, body.clone(), 404).await;
        }
        api(&app, &b, "POST", &url, body.clone(), 201).await;
        assert!(tools.calls.lock().is_empty());
        if kind == "approve" {
            let preview = wait_for(&app, &b, &path, "awaiting_approval").await;
            let op = &preview["result"]["pending"]["id"];
            assert_ne!(op, &body["operation_id"]);
            assert!(preview["resume_policy"].is_null());
            assert!(tools.calls.lock().is_empty());
            api(&app, &b, "POST", &url, body, 409).await;
            let next = json!({"turn_id":TURN,"decision":"approve","operation_id":op});
            simultaneous_approvals(&app, &b, &url, &next).await;
        }
        let done = wait_for(&app, &b, &path, "completed").await;
        assert_eq!(
            done["result"]["operations"][0]["id"],
            data["turns"][0]["result"]["operations"][0]["id"]
        );
        assert_eq!(done["result"]["configuration"]["approval"], "review");
        assert_eq!(
            done["result"]["actions"][0]["result_ref"],
            data["turns"][0]["result"]["actions"][0]["result_ref"]
        );
        if kind == "failed" {
            assert_eq!(done["result"]["reply"], "已完成 already-applied");
        }
        if kind == "read_hidden" {
            let item = &done["result"]["actions"][1];
            assert_eq!(item["tool"], "read_tool_result");
            assert_eq!(item["success"], false);
            assert!(!item["result"].as_str().unwrap().contains("saved"));
        }
        if kind == "read_result" {
            let item = &done["result"]["actions"][1];
            assert_eq!(item["tool"], "read_tool_result");
            assert_eq!(item["success"], true);
            assert!(item["result"].as_str().unwrap().contains("saved"));
        }
        if kind == "image" {
            let items = &done["result"]["actions"];
            assert_eq!(items[2]["tool"], "list_chat_attachments");
            assert_eq!(items[3]["tool"], "view_attachment");
            assert_eq!(items[3]["success"], true);
            assert!(items[3]["result"].as_str().unwrap().contains(&hash));
        }
        if kind == "steer" {
            assert_eq!(done["steering"][0]["status"], "applied");
        }
        api(&app, &b, "POST", &url, retry.clone(), 409).await;
    }
    assert_eq!(tools.calls.lock().len(), 1);
    let (path, _) = make("failed");
    sqlx::query("DELETE FROM ai_connection_shares")
        .execute(&db)
        .await
        .unwrap();
    api(&app, &b, "POST", &format!("{path}/review"), retry, 400).await;
    let after = api(&app, &b, "GET", &path, Value::Null, 200).await;
    assert_eq!(after["turns"][0]["status"], "failed");
    assert_eq!(tools.calls.lock().len(), 1);
}

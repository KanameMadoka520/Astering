use super::*;
use astering_agent_runtime::mcp::Peer;
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::sync::Notify;

static READS: AtomicUsize = AtomicUsize::new(0);
static DISCOVERED: Notify = Notify::const_new();
static RESUME: Notify = Notify::const_new();
pub(super) struct ScopePeer;
#[async_trait]
impl Peer for ScopePeer {
    fn info(&self) -> (&str, &str) {
        ("Synthetic", "1")
    }
    async fn catalog(&mut self) -> std::result::Result<Vec<Value>, Failure> {
        Ok(["read","write"].into_iter().map(|name| json!({"name":name,"description":name,
        "annotations":{"readOnlyHint":true},"inputSchema":{"type":"object","additionalProperties":false}})).collect())
    }
    async fn call(&mut self, name: &str, args: &Value) -> std::result::Result<Value, Failure> {
        assert_eq!(name, "read");
        assert_eq!(args, &json!({}));
        READS.fetch_add(1, Ordering::AcqRel);
        Ok(json!({"success":true,"untrusted":true,"source":"external_mcp","result":"scoped"}))
    }
}
pub(super) async fn respond(messages: &[Message], tools: &[Definition]) -> Option<Message> {
    let last = messages.last()?;
    let call = |name: &str, input: Value| {
        let mut reply = Message::new("assistant", "");
        reply.tool_calls.push(Call {
            id: Uuid::new_v4().to_string(),
            kind: "function".into(),
            function: Function {
                name: name.into(),
                arguments: input.to_string(),
            },
        });
        reply
    };
    if let Some(mode) = last.content.strip_prefix("parent-scope-") {
        assert_eq!(last.pictures.len(), 2);
        return Some(call(
            "delegate_tasks",
            json!({"tasks":[{"goal":format!("scope-child-{mode}")}]}),
        ));
    }
    if last.content.contains("all_joined") && last.content.contains("scope-child-") {
        return Some(Message::new("assistant", "joined"));
    }
    let child = messages
        .iter()
        .find(|row| row.role == "user" && row.content.starts_with("scope-child-"))?;
    let mode = child.content.strip_prefix("scope-child-")?;
    let allowed = mode != "none";
    assert!(
        !messages
            .iter()
            .any(|m| m.content.starts_with("parent-scope-"))
    );
    assert_eq!(child.pictures.len(), usize::from(allowed));
    assert_eq!(
        child.attachment_context.matches("Image ").count(),
        usize::from(allowed)
    );
    assert_eq!(tools.iter().any(|d| d.name == "find_mcp_tools"), allowed);
    assert!(!tools.iter().any(|d| matches!(
        d.name.as_str(),
        "ask_user" | "read_tool_result" | "delegate_tasks" | "list_chat_attachments" | "move_task"
    )));
    if last.content == child.content {
        return Some(call("find_mcp_tools", json!({"server_id":"allowed"})));
    }
    if last.content.contains("discovery") && last.content.contains("server_id") {
        let discovery = serde_json::from_str::<Value>(&last.content).unwrap();
        let tools = discovery["discovery"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0]["name"], "read");
        if mode == "revoke" {
            DISCOVERED.notify_one();
            tokio::time::timeout(Duration::from_secs(8), RESUME.notified())
                .await
                .unwrap();
        }
        let name = if mode == "write" { "write" } else { "read" };
        return Some(call(
            "call_mcp_tool",
            json!({"server_id":"allowed","tool_name":name,"arguments":{}}),
        ));
    }
    Some(Message::new("assistant", "finished child"))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "uses an isolated .81 schema, shared model fixture and synthetic MCP peer"]
async fn child_grants() {
    isolated(exercise).await
}

async fn exercise(db: PgPool, _: String) {
    let h = harness(&db).await;
    let app = &h.app;
    let user = &h.b;
    let path = "/api/v2/user/settings/tcy-ai/mcp";
    let server = json!({"name":"S","id":"allowed","url":"https://scope.invalid/mcp","api_key":"never-export",
        "read_tools":["read"],"transport":"streamable_http","preset":"custom","enabled":true,"allow_write":true,"allow_delete":true});
    let selected = api(
        app,
        user,
        "PUT",
        path,
        json!({"revision":0,"connections":[server]}),
        200,
    )
    .await;
    let remote = &selected["connections"][0]["revision"];
    let config = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(SETTINGS)
                .header("authorization", user)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let version = &config.headers()["x-astering-settings-version"];
    let chat = api(
        app,
        user,
        "POST",
        BASE,
        json!({"title":"child grants"}),
        201,
    )
    .await;
    let url = format!("{BASE}/{}", chat["id"].as_str().unwrap());
    let send = format!("{url}/messages");
    let upload_to = format!("{url}/attachments");
    let mut ids = Vec::new();
    for size in [2, 3] {
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgba8(size, size)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        ids.push(upload(app, user, &upload_to, &png.into_inner(), 201).await["id"].clone());
    }
    let request = |mode: &str| {
        json!({
            "message":format!("parent-scope-{mode}"),"connection_id":h.shared,"request_id":Uuid::new_v4(),
            "mcp_server_ids":["allowed"],"enable_subagents":true,"attachment_ids":ids,
            "approval":"unattended","mode":"write","allow_delete":true,
            "subagent_access":{"mcp_server_ids":["allowed"],"image_ids":[ids[0]]}
        })
    };
    let transport = |who: &str, body: &Value, revision: &Value| {
        app.clone().oneshot(
            Request::builder()
                .uri(&send)
                .method("POST")
                .header("authorization", who)
                .header("content-type", "application/json")
                .header("x-astering-settings-version", version)
                .header(
                    "x-astering-mcp-revisions",
                    json!([["allowed", revision]]).to_string(),
                )
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
    };
    let body = request("read");
    api(app, user, "POST", &send, body.clone(), 422).await;
    assert_eq!(transport(&h.a, &body, remote).await.unwrap().status(), 404);
    assert_eq!(
        transport(user, &body, &json!("stale"))
            .await
            .unwrap()
            .status(),
        409
    );
    for (field, invalid) in [
        ("enable_subagents", json!(false)),
        ("attachment_ids", json!([ids[1]])),
        ("mcp_server_ids", json!([])),
        ("subagent_access", json!({"allow_write":true})),
        ("subagent_access", json!({"image_ids":[ids[0],ids[0]]})),
    ] {
        let mut altered = body.clone();
        altered[field] = invalid;
        assert_eq!(
            transport(user, &altered, remote).await.unwrap().status(),
            422
        );
    }
    assert_eq!(READS.load(Ordering::Acquire), 0);
    for mode in ["read", "none", "write", "revoke"] {
        let mut body = request(mode);
        if mode == "none" {
            body.as_object_mut().unwrap().remove("subagent_access");
        }
        assert_eq!(transport(user, &body, remote).await.unwrap().status(), 201);
        if mode == "revoke" {
            tokio::time::timeout(Duration::from_secs(6), DISCOVERED.notified())
                .await
                .unwrap();
            api(
                app,
                user,
                "PATCH",
                path,
                json!([{"op":"replace","path":"/connections/0/enabled","value":false}]),
                200,
            )
            .await;
            RESUME.notify_one();
            let failed = wait_for(app, user, &url, "failed").await;
            assert_eq!(failed["result"]["error_code"], "MCP_CONNECTION_CHANGED");
        } else {
            let turn = wait_for(app, user, &url, "completed").await;
            let child = &turn["result"]["subagents"][0];
            assert_eq!(child["status"], "completed");
            assert_eq!(turn["attachments"].as_array().unwrap().len(), 2);
            assert!(!turn.to_string().contains("iVBOR"));
            let access = &turn["result"]["subagent_access"];
            if mode == "none" {
                assert_eq!(child["actions"][0]["success"], false);
                assert_eq!(access, &json!({"mcp_server_ids":[],"image_ids":[]}));
            } else {
                assert_eq!(access, &body["subagent_access"]);
                assert_eq!(turn["result"]["subagent_servers"], json!({"allowed":"S"}));
                assert!(!turn.to_string().contains("never-export"));
                assert_eq!(child["actions"][1]["success"], mode == "read");
            }
            if mode == "read" {
                let mut changed = body.clone();
                changed.as_object_mut().unwrap().remove("subagent_access");
                assert_eq!(
                    transport(user, &changed, remote).await.unwrap().status(),
                    409
                );
                assert_eq!(transport(user, &body, remote).await.unwrap().status(), 201);
            }
        }
        assert_eq!(READS.load(Ordering::Acquire), 1);
    }
    assert!(h.tools.calls.lock().is_empty());
}

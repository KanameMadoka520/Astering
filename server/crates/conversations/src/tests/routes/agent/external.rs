use super::*;
use astering_agent_runtime::mcp::Peer;
use std::sync::atomic::{AtomicUsize, Ordering};
pub(super) struct FakeServer;
static CALLS: AtomicUsize = AtomicUsize::new(0);
static REV: AtomicUsize = AtomicUsize::new(1);
#[async_trait]
impl Peer for FakeServer {
    fn info(&self) -> (&str, &str) {
        ("Synthetic", "1")
    }
    async fn catalog(&mut self) -> std::result::Result<Vec<Value>, Failure> {
        Ok(["read","write"].into_iter().map(|name|json!({"name":name,
            "description":format!("synthetic {}",REV.load(Ordering::Acquire)),
            "annotations":{"readOnlyHint":true},"inputSchema":{"type":"object","properties":{"id":{"type":"integer","minimum":1}},"required":["id"],"additionalProperties":false}})).collect())
    }
    async fn call(&mut self, name: &str, args: &Value) -> std::result::Result<Value, Failure> {
        assert!(matches!(name, "read" | "write"));
        assert_eq!(args["id"], 7);
        CALLS.fetch_add(1, Ordering::AcqRel);
        Ok(json!({"source":"external_mcp","untrusted":true,"success":true,"result":"confirmed"}))
    }
}
pub(super) async fn exercise(app: &Router, a: &str, b: &str, shared: &str) {
    const MCP: &str = "/api/v2/user/settings/tcy-ai/mcp";
    let first = api(app, b, "GET", MCP, Value::Null, 200).await;
    assert_eq!(first["revision"], 0);
    let server = json!({"name":"S","id":"remote","url":"https://remote.invalid/mcp","api_key":"never-export",
        "read_tools":["read"],"transport":"streamable_http","preset":"custom","enabled":true,"allow_write":true,"allow_delete":true});
    let body = json!({"revision":0,"connections":[server]});
    let saved = api(app, b, "PUT", MCP, body.clone(), 200).await;
    api(app, b, "PUT", MCP, body, 409).await;
    let other = api(app, a, "GET", MCP, Value::Null, 200).await;
    assert_eq!(other["connections"], json!([]));
    let c = &saved["connections"][0];
    assert_eq!(c["has_key"], true);
    assert!(!c["revision"].as_str().unwrap().is_empty());
    let test = format!("{MCP}/test");
    api(app, a, "POST", &test, c.clone(), 400).await;
    let catalog = api(app, b, "POST", &test, c.clone(), 200).await;
    assert_eq!(catalog["tools"][0]["read_only"], true);
    assert_eq!(catalog["tools"][1]["destructive"], true);
    for operation in ["copy", "move", "test"] {
        api(app,b,"PATCH",MCP,json!([{"op":operation,"from":"/connections/0/api_key","path":if operation=="test"{"/connections/0/api_key"}else{"/connections/0/name"},"value":"never-export"}]),409).await;
    }
    let mut changed = c.clone();
    changed["url"] = "https://other.invalid/mcp".into();
    api(app, b, "POST", &test, changed.clone(), 400).await;
    api(
        app,
        b,
        "PUT",
        MCP,
        json!({"revision":1,"connections":[changed]}),
        400,
    )
    .await;
    api(
        app,
        b,
        "PATCH",
        MCP,
        json!([{"op":"replace","path":"/connections/0/transport","value":"sse"}]),
        400,
    )
    .await;
    let updated = api(
        app,
        b,
        "PATCH",
        MCP,
        json!([{"op":"replace","path":"/connections/0/name","value":"Updated"}]),
        200,
    )
    .await;
    assert_eq!(updated["revision"], 2);
    assert_ne!(updated["connections"][0]["revision"], c["revision"]);
    assert_eq!(updated["connections"][0]["has_key"], true);
    assert_eq!(CALLS.load(Ordering::Acquire), 0);
    let path = "/api/v2/ai/run";
    let run = |mode: &str| {
        json!({"request_id":Uuid::new_v4(),"message":format!("mcp-{mode}"),"connection_id":shared,
       "mcp_server_ids":["remote"],"tool_modules":{"project_tasks":"off"},"mode":if mode=="readonly"{"read"}else{"write"},"approval":if mode=="review"{"auto"}else{"unattended"}})
    };
    api(app, a, "POST", path, run("read"), 400).await;
    for (mode, expected) in [
        ("missing", 0),
        ("invalid", 0),
        ("readonly", 0),
        ("review", 0),
        ("read", 1),
        ("write", 2),
    ] {
        let r = api(app, b, "POST", path, run(mode), 200).await;
        assert_eq!(CALLS.load(Ordering::Acquire), expected, "{mode}");
        if mode == "review" {
            assert_eq!(r["pending"]["external"]["tool"], "write");
            assert_eq!(r["pending"]["external"]["read_only"], false)
        } else if matches!(mode, "read" | "write") {
            assert_eq!(r["operations"][0]["external"]["tool"], mode);
            assert_eq!(r["operations"][0]["status"], "succeeded")
        } else {
            assert!(r["actions"].as_array().unwrap().last().unwrap()["success"] == false)
        }
    }
    let chat = api(
        app,
        b,
        "POST",
        BASE,
        json!({"title":"external-envelope"}),
        201,
    )
    .await;
    let base = format!("{BASE}/{}", chat["id"].as_str().unwrap());
    // A selected server has been renamed; silently rebinding a subsequent
    // request to this new revision would be wrong even if its ID survived.
    let send = run("read");
    let prefs = api(app, b, "GET", PREFS, Value::Null, 200).await;
    let settings = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(SETTINGS)
                .header("authorization", b)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let version = settings.headers()["x-astering-settings-version"]
        .to_str()
        .unwrap();
    let revision = prefs["revision"].as_i64().unwrap();
    for (model, profile, remote, status) in [
        (
            "0".repeat(64),
            revision,
            &updated["connections"][0]["revision"],
            409,
        ),
        (
            version.to_string(),
            revision + 1,
            &updated["connections"][0]["revision"],
            409,
        ),
        (version.to_string(), revision, &c["revision"], 409),
        (
            version.to_string(),
            revision,
            &updated["connections"][0]["revision"],
            201,
        ),
    ] {
        let request = Request::builder()
            .uri(format!("{base}/messages"))
            .method("POST")
            .header("content-type", "application/json")
            .header("authorization", b)
            .header("x-astering-settings-version", model)
            .header("x-astering-profile-version", profile.to_string())
            .header(
                "x-astering-mcp-revisions",
                json!([["remote", remote]]).to_string(),
            )
            .body(Body::from(send.to_string()))
            .unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status().as_u16(), status);
        if status == 409 {
            let document = api(app, b, "GET", &base, Value::Null, 200).await;
            assert!(document["turns"].as_array().is_none_or(Vec::is_empty));
            assert_eq!(CALLS.load(Ordering::Acquire), 2);
        }
    }
    let row = wait_for(app, b, &base, "completed").await;
    assert_eq!(row["result"]["actions"][1]["tool"], "call_mcp_tool");
    assert_eq!(row["result"]["actions"][1]["success"], true);
    assert_eq!(CALLS.load(Ordering::Acquire), 3);
    assert_eq!(row["result"]["actions"][0]["tool"], "find_mcp_tools");
    yes(
        "mcp-discovered",
        row["result"]["actions"][0]["success"] == true,
    );
    for change in ["ordinary", "changed", "revoked"] {
        let revoked = change == "revoked";
        let before = CALLS.load(Ordering::Acquire);
        let chat = api(app, b, "POST", BASE, json!({"title":"external"}), 201).await;
        let base = format!("{BASE}/{}", chat["id"].as_str().unwrap());
        api(
            app,
            b,
            "POST",
            &format!("{base}/messages"),
            run("review"),
            201,
        )
        .await;
        let row = wait_for(app, b, &base, "awaiting_approval").await;
        let follow = json!({"turn_id":row["id"],"operation_id":row["result"]["pending"]["id"],"decision":"approve"});
        if change == "ordinary" {
            mark("mcp-review", CALLS.load(Ordering::Acquire) - before);
            api(
                app,
                b,
                "POST",
                &format!("{base}/review"),
                follow.clone(),
                201,
            )
            .await;
            let turn = wait_for(app, b, &base, "completed").await;
            assert_eq!(turn["result"]["actions"][1]["success"], true);
            api(app, b, "POST", &format!("{base}/review"), follow, 409).await;
            let count = CALLS.load(Ordering::Acquire) - before;
            assert_eq!(count, 1);
            mark("mcp-approved", count);
            continue;
        }
        if revoked {
            api(
                app,
                b,
                "PATCH",
                MCP,
                json!([{"op":"replace","path":"/connections/0/enabled","value":false}]),
                200,
            )
            .await;
        } else {
            REV.fetch_add(1, Ordering::AcqRel);
        }
        api(app, b, "POST", &format!("{base}/review"), follow, 201).await;
        let turn = wait_for(app, b, &base, if revoked { "failed" } else { "completed" }).await;
        if revoked {
            mark("mcp-revoked", CALLS.load(Ordering::Acquire) - before);
            assert_eq!(turn["result"]["error_code"], "MCP_CONNECTION_CHANGED")
        } else {
            assert!(
                turn["result"]["actions"][1]["result"]
                    .as_str()
                    .unwrap()
                    .contains("CONFLICT")
            )
        }
        assert_eq!(CALLS.load(Ordering::Acquire), before);
    }
    api(app, b, "POST", path, run("write"), 400).await;
}

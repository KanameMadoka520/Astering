//! Runtime-to-runtime probes. Export only a test ID and a counter. Never emit
//! tool arguments, chat IDs, provider details, prompts or raw tool responses.
use super::*;

pub(super) fn mark(key: &'static str, number: usize) {
    if std::env::var("ASTERING_AGENT_WITNESS").as_deref() == Ok("1") {
        println!("A3AGENT rust {key} {number}");
    }
}
pub(super) fn yes(key: &'static str, value: bool) {
    mark(key, usize::from(value));
}
pub(super) fn scope_tools(defs: &mut Vec<Definition>) {
    // Deliberately offer more tools than the policy permits to confirm
    // filtering happens for discovery AND for actual invocation.
    for (name, module, effect) in [
        ("get_task", Module::ProjectTasks, Effect::Read),
        ("get_note", Module::Notes, Effect::Read),
        ("list_compass_spaces", Module::Compass, Effect::Read),
        ("create_compass_entry", Module::Compass, Effect::Write),
    ] {
        defs.push(Definition {
            module,
            effect,
            name: name.into(),
            description: name.into(),
            core: true,
            parameters: json!({"type":"object"}),
        });
    }
}
pub(super) fn check_inherited(messages: &[Message], tools: &[Definition]) {
    let facts = messages
        .iter()
        .filter(|row| row.role == "user")
        .filter_map(|row| serde_json::from_str::<Value>(&row.content).ok())
        .find_map(|value| value.get("execution_context").cloned())
        .unwrap();
    assert_eq!(
        facts["tool_modules"],
        json!({"project_tasks":"off","compass":"read","notes":"off"})
    );
    assert_eq!(facts["mode"], "read");
    assert_eq!(facts["allow_delete"], false);
    assert_eq!(facts["enable_subagents"], false);
    assert_eq!(facts["write_project_ids"], json!([]));
    assert!(!messages.iter().any(|row| row.content == "delegate-modules"));
    assert!(tools.iter().any(|d| d.name == "list_compass_spaces"));
    assert!(tools.iter().all(|d| !matches!(
        d.name.as_str(),
        "get_task"
            | "move_task"
            | "get_note"
            | "create_compass_entry"
            | "delegate_tasks"
            | "call_mcp_tool"
            | "find_mcp_tools"
    )));
}
pub(super) async fn probes(app: &Router, auth: &str, shared: &str, tools: &TestTools) {
    let initial = tools.calls.lock().len();
    for mode in ["read", "write"] {
        let body = json!({"message":"unchecked-wrapper","connection_id":shared,"request_id":Uuid::new_v4(),
            "mode":mode,"approval":"unattended"});
        let data = api(app, auth, "POST", "/api/v2/ai/run", body, 200).await;
        assert_eq!(data["actions"][0]["success"], false);
        let calls = tools.calls.lock().len() - initial;
        assert_eq!(calls, 0);
        mark(
            if mode == "read" {
                "invoke-unloaded-read"
            } else {
                "invoke-unloaded-write"
            },
            calls,
        );
    }
    let chat = api(
        app,
        auth,
        "POST",
        BASE,
        json!({"title":"permission inheritance"}),
        201,
    )
    .await;
    let path = format!("{BASE}/{}", chat["id"].as_str().unwrap());
    let body = json!({"message":"delegate-modules","connection_id":shared,"request_id":Uuid::new_v4(),
        "mode":"write","allow_delete":true,"approval":"unattended","enable_subagents":true,
        "project_id":621,"tool_modules":{"project_tasks":"off","compass":"write","notes":"off"}});
    api(app, auth, "POST", &format!("{path}/messages"), body, 201).await;
    let done = wait_for(app, auth, &path, "completed").await;
    let child = &done["result"]["subagents"][0];
    assert_eq!(child["status"], "completed");
    assert_eq!(child["actions"][0]["tool"], "get_task");
    assert_eq!(child["actions"][0]["success"], false);
    let calls = tools.calls.lock().len() - initial;
    assert_eq!(calls, 0);
    mark("child-module-off", calls);
}

//! Shared with the real v2.7.1-aster.81 executor in a disposable Mage test.
//! Each side resolves IDs from its own created records and grants. Nothing is
//! imported from a live instance and no provider or tool host is contacted.
use super::*;
use chrono::Datelike;
use std::collections::BTreeMap;

const CASES: &str = include_str!("../../../../../conversations/tests/legacy/tool-cases.json");

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Step {
    tool: String,
    #[serde(default)]
    actor: String,
    args: BTreeMap<String, Value>,
    #[serde(default)]
    check: BTreeMap<String, Value>,
    #[serde(default)]
    bind: BTreeMap<String, String>,
    #[serde(default)]
    deny: bool,
}

fn expand(value: Value, ids: &BTreeMap<String, Value>) -> Value {
    match value {
        Value::String(key) if key.starts_with('$') => ids[&key].clone(),
        Value::Array(values) => {
            Value::Array(values.into_iter().map(|value| expand(value, ids)).collect())
        }
        Value::Object(map) => Value::Object(
            map.into_iter()
                .map(|(key, value)| (key, expand(value, ids)))
                .collect(),
        ),
        other => other,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ASTERING_TEST_PG must point at isolated conversations"]
async fn v81_tool_journey() {
    isolated(check).await;
}

async fn check(app: Application) {
    let Lab {
        app,
        project,
        owner,
        reader,
        visitor,
        token,
        ..
    } = lab(app).await;
    let views = invoke(
        &app,
        &owner,
        "list_project_views",
        json!({"project_id":project}),
    )
    .await
    .unwrap();
    let view = &views["views"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["view_kind"] == "kanban")
        .unwrap()["id"];
    let columns = invoke(
        &app,
        &owner,
        "list_buckets",
        json!({"project_id":project,"view_id":view}),
    )
    .await
    .unwrap();
    let mut ids = BTreeMap::from([
        ("$project".into(), json!(project)),
        ("$this_year".into(), json!(chrono::Utc::now().year())),
        ("$other".into(), json!(74)),
        ("$other_name".into(), json!("synthetic-74")),
        ("$invite".into(), json!("@synthetic-74")),
        ("$view".into(), view.clone()),
        ("$first".into(), columns["buckets"][0]["id"].clone()),
        ("$done".into(), columns["buckets"][2]["id"].clone()),
    ]);
    let cases: Vec<Step> = serde_json::from_str(CASES).unwrap();
    let names = cases
        .iter()
        .map(|case| case.tool.as_str())
        .collect::<std::collections::BTreeSet<_>>();
    let rejected = cases.iter().filter(|case| case.deny).count();
    // A reduced or malformed archive must not silently pass this journey.
    assert_eq!((cases.len(), names.len(), rejected), (140, 81, 21));
    let chat = Chat::new(&app, &token).await;
    let image = chat.upload().await;
    ids.insert("$image".into(), image["id"].clone());
    for (n, step) in cases.into_iter().enumerate() {
        let actor = match step.actor.as_str() {
            "" | "chat" => &owner,
            "reader" => &reader,
            "other" | "hidden" => &visitor,
            _ => panic!("unknown fixture identity"),
        };
        let args = expand(json!(step.args), &ids);
        let reply = if step.actor == "chat" {
            image_action(&chat, &step.tool, args, &image["id"]).await
        } else {
            invoke(&app, actor, &step.tool, args).await
        };
        if step.deny {
            let Err(err) = reply else {
                panic!("step {n} {} must fail closed", step.tool)
            };
            let expected = if step.actor == "chat" {
                matches!(err, ToolError::Conflict)
            } else if step.actor.is_empty() {
                matches!(
                    err,
                    ToolError::Denied
                        | ToolError::Missing
                        | ToolError::Conflict
                        | ToolError::Invalid
                )
            } else {
                // A wrong argument or unavailable provider does not exercise ACL.
                matches!(err, ToolError::Denied | ToolError::Missing)
            };
            assert!(
                expected,
                "step {n} {} failed for an unexpected reason: {err}",
                step.tool
            );
            eprintln!("case {n:02} {} denied={err}", step.tool);
            continue;
        }
        let result = reply.unwrap_or_else(|err| panic!("step {n} {} failed: {err}", step.tool));
        for (binding, pointer) in step.bind {
            let Some(value) = result.pointer(&pointer).filter(|v| {
                v.as_i64().is_some() || v.as_str().is_some_and(|s| !s.is_empty() && s.len() <= 128)
            }) else {
                panic!("step {n} {} missing {pointer}", step.tool);
            };
            if binding == "$date" {
                let date =
                    chrono::NaiveDate::parse_from_str(value.as_str().unwrap(), "%Y-%m-%d").unwrap();
                ids.insert("$year".into(), json!(date.year()));
                ids.insert("$month".into(), json!(date.month()));
            }
            assert!(ids.insert(binding, value.clone()).is_none());
        }
        for (pointer, expected) in step.check {
            assert_eq!(
                result.pointer(&pointer),
                Some(&expand(expected, &ids)),
                "step {n} {} {pointer}",
                step.tool
            );
        }
        let keys = result
            .as_object()
            .map(|map| map.keys().map(String::as_str).collect::<Vec<_>>().join(","))
            .unwrap_or_default();
        eprintln!("case {n:02} {} keys={keys}", step.tool);
    }
}

// Keep the image subject tied to an authenticated chat. The script supplies
// only discovery and invocation JSON. The service reopens the attachment,
// checks the current user, validates the preview and executes the real tool.
async fn image_action(
    chat: &Chat,
    name: &str,
    args: Value,
    id: &Value,
) -> std::result::Result<Value, ToolError> {
    let settings = if name == "list_project_background_images" {
        json!({"attachment_ids":[id]})
    } else {
        json!({})
    };
    let must_review = args["request_review"] == true;
    let state = if must_review {
        "awaiting_approval"
    } else {
        "completed"
    };
    let mut turn = chat.dispatch(name, args, settings, state).await;
    if must_review {
        let pending = &turn["result"]["pending"];
        assert_eq!(pending["tool"], name);
        let preview: Value = serde_json::from_str(pending["after"].as_str().unwrap()).unwrap();
        assert!(
            preview["preview_jpeg"]
                .as_str()
                .is_some_and(|s| s.len() > 40)
        );
        turn = chat.approve(&turn).await;
    }
    let final_action = action(&turn);
    assert_eq!(final_action["tool"], name);
    let response: Value = serde_json::from_str(final_action["result"].as_str().unwrap()).unwrap();
    if final_action["success"] != true {
        assert_eq!(response["error_code"], "RESOURCE_CONFLICT", "{name}");
        return Err(ToolError::Conflict);
    }
    Ok(response)
}

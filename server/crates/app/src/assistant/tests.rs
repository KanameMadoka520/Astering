use super::*;
fn request(name: &str, args: Value) -> Call {
    serde_json::from_value(json!({"id":"receipt-1","type":"function","function":{"name":name,"arguments":args.to_string()}})).unwrap()
}
#[test]
fn task_reminders_match_legacy_limits_and_accept_routine_boundaries() {
    let patch = |period: i64, count: usize| json!({"id":8,"reminders":vec![json!({"relative_to":"routine_period_end","relative_period":period});count]});
    for (period, count, valid) in [
        (-315360000, 20, true),
        (315360000, 1, true),
        (315360001, 1, false),
        (-315360001, 1, false),
        (0, 21, false),
    ] {
        let args = patch(period, count);
        assert_eq!(
            catalog::arguments(&request("update_task", args.clone())).is_ok(),
            valid
        );
        let batch = json!({"updates":[{"id":8,"changes":{"reminders":args["reminders"]}}]});
        assert_eq!(
            catalog::arguments(&request("bulk_update_tasks", batch)).is_ok(),
            valid
        );
    }
    assert!(
        catalog::arguments(&request("get_task", json!({"id":9_007_199_254_740_992i64}))).is_err()
    );
}
#[test]
fn arguments_are_not_grants() {
    for (name, args) in [
        ("create_task", json!({"title":"x","project_id":0})),
        ("update_task", json!({"id":1})),
        ("update_task", json!({"id":1,"project_id":-2})),
        (
            "bulk_update_tasks",
            json!({"updates":[{"id":1,"changes":{"owner_id":1}}]}),
        ),
        (
            "bulk_update_tasks",
            json!({"updates":[{"id":1,"changes":{}}]}),
        ),
        ("update_task", json!({"id":1,"title":"ok","owner_id":1})),
        ("update_task", json!({"id":1,"done":1})),
        (
            "update_task",
            json!({"id":1,"reminders":[{"relative_period":1,"account":1}]}),
        ),
        ("update_task", json!({"id":1,"priority":6})),
        ("get_task", json!({"id":2,"token":"other"})),
        ("other_tool", json!({})),
    ] {
        assert!(catalog::arguments(&request(name, args)).is_err())
    }
    let opts = Options::default();
    let notes = catalog::TOOLS
        .iter()
        .find(|t| t.name == "get_note")
        .unwrap();
    assert!(!opts.allows(notes));
}

use axum::{
    body::{Body, to_bytes},
    http::{HeaderMap, Request, header},
};
use tower::ServiceExt;

async fn post(app: &Application, url: &str, headers: &HeaderMap, body: Value) -> Value {
    let mut req = Request::post(format!("/api/v2{url}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    req.headers_mut().extend(headers.clone());
    let res = app.routes().oneshot(req).await.unwrap();
    assert!(res.status().is_success(), "{url} {}", res.status());
    serde_json::from_slice(&to_bytes(res.into_body(), 1024 * 1024).await.unwrap()).unwrap()
}
async fn signin(app: &Application, name: &str) -> (Principal, HeaderMap) {
    let result = post(
        app,
        "/login",
        &HeaderMap::new(),
        json!({"username":name,"password":std::env::var("LAB_LOGIN").unwrap()}),
    )
    .await;
    let mut headers = HeaderMap::new();
    let mut token: axum::http::HeaderValue =
        format!("Bearer {}", result["token"].as_str().unwrap())
            .parse()
            .unwrap();
    token.set_sensitive(true);
    headers.insert(header::AUTHORIZATION, token);
    (app.0.auth.authenticate(&headers).await.unwrap(), headers)
}
async fn invoke(app: &Application, user: &Principal, name: &str, args: Value) -> ToolResult<Value> {
    let call = request(name, args);
    let plan = app.prepare(user, &call).await?;
    app.execute(user, &call, &plan, Uuid::new_v4()).await
}

#[tokio::test]
#[ignore = "run only through tools/rewrite/lab run on the synthetic candidate"]
async fn lab_domain_actions() {
    let uri = std::env::var("DATABASE_URL").unwrap();
    let pg = std::env::var("LAB_PG").unwrap();
    assert!(uri.starts_with("postgres://lab:") && uri.ends_with(&format!("@{pg}:5432/candidate")));
    let app = Application::connect(crate::Config::load().unwrap())
        .await
        .unwrap();
    let (owner, h) = signin(&app, "mapper").await;
    let (reader, _) = signin(&app, "reader").await;
    let (editor, _) = signin(&app, "editor").await;
    let (visitor, _) = signin(&app, "visitor").await;
    let list = invoke(&app, &owner, "list_projects", json!({}))
        .await
        .unwrap();
    let sea = list["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["identifier"] == "SEA")
        .unwrap();
    let project = post(
        &app,
        "/projects",
        &h,
        json!({"parent_project_id":sea["id"],"title":"Arona · 度量"}),
    )
    .await;
    let pid = project["id"].as_i64().unwrap();
    let meta = invoke(&app, &reader, "get_project", json!({"id":pid}))
        .await
        .unwrap();
    assert_eq!(meta["id"], pid);
    let board = meta["views"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["view_kind"] == "kanban")
        .unwrap();
    let lanes = invoke(
        &app,
        &editor,
        "list_buckets",
        json!({"project_id":pid,"view_id":board["id"]}),
    )
    .await
    .unwrap();
    assert_eq!(lanes["total"], 3);
    let create = request(
        "create_task",
        json!({"title":"跟进观测","project_id":pid,"bucket_id":board["default_bucket_id"],"due_date":"2029-01-01T04:30:00Z"}),
    );
    assert!(matches!(
        app.prepare(&reader, &create).await,
        Err(ToolError::Denied)
    ));
    assert!(matches!(
        app.prepare(&visitor, &create).await,
        Err(ToolError::Denied)
    ));
    let plan = app.prepare(&editor, &create).await.unwrap();
    assert_eq!(plan.project_ids, vec![pid]);
    let limited: Options =
        serde_json::from_value(json!({"mode":"write","write_project_ids":[pid+1]})).unwrap();
    let tool = app
        .catalog(&editor, &limited)
        .await
        .unwrap()
        .into_iter()
        .find(|t| t.name == "create_task")
        .unwrap();
    assert_eq!(limited.review(&tool, &plan), Err(ToolError::Denied));
    let op = Uuid::new_v4();
    let (a, b) = tokio::join!(
        app.execute(&editor, &create, &plan, op),
        app.execute(&editor, &create, &plan, op)
    );
    let id = match (a, b) {
        (Ok(v), Err(ToolError::Conflict)) | (Err(ToolError::Conflict), Ok(v)) => {
            v["id"].as_i64().unwrap()
        }
        _ => panic!("concurrent create must commit once"),
    };
    let list = invoke(&app, &reader, "list_tasks", json!({"project_id":pid}))
        .await
        .unwrap();
    assert_eq!(list["total"], 1);
    assert_eq!(list["items"][0]["id"], id);
    assert!(
        invoke(&app, &visitor, "get_task", json!({"id":id}))
            .await
            .is_err()
    );
    let window = invoke(
        &app,
        &reader,
        "list_calendar_events",
        json!({"project_id":pid,"timezone":"Asia/Shanghai","from":"2029-01-01","to":"2029-01-02"}),
    )
    .await
    .unwrap();
    assert_eq!(window["total"], 1);
    assert_eq!(window["items"][0]["title"], "跟进观测");
    let edit = request("update_task", json!({"id":id,"priority":3}));
    let preview = app.prepare(&editor, &edit).await.unwrap();
    let changed = invoke(&app, &owner, "update_task", json!({"id":id,"priority":4}))
        .await
        .unwrap();
    assert_eq!(changed["priority"], 4);
    assert_eq!(
        app.execute(&editor, &edit, &preview, Uuid::new_v4()).await,
        Err(ToolError::Conflict)
    );
    let now = invoke(&app, &reader, "get_task", json!({"id":id}))
        .await
        .unwrap();
    assert_eq!(now["priority"], 4);
    let note = post(
        &app,
        "/notes",
        &h,
        json!({"title":"观测带","content":"仅所有者可读"}),
    )
    .await;
    assert!(
        !app.catalog(&owner, &Options::default())
            .await
            .unwrap()
            .iter()
            .any(|d| d.name == "get_note" || d.name == "update_task")
    );
    let opts: Options = serde_json::from_value(
        json!({"mode":"read","tool_modules":{"project_tasks":"off","notes":"read"}}),
    )
    .unwrap();
    let names = app.catalog(&owner, &opts).await.unwrap();
    assert!(!names.is_empty() && names.iter().all(|d| d.module == Module::Notes));
    let target = json!({"id":note["id"]});
    assert_eq!(
        invoke(&app, &owner, "get_note", target.clone())
            .await
            .unwrap()["content_page"]["text"],
        "仅所有者可读"
    );
    assert!(invoke(&app, &editor, "get_note", target).await.is_err());
    let stale = app.prepare(&editor, &edit).await.unwrap();
    let mut tx = app
        .write(&Actor(owner.clone()), ProjectId(pid))
        .await
        .unwrap();
    sqlx::query("UPDATE projects SET is_archived=true WHERE id=$1")
        .bind(pid)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert!(
        app.execute(&editor, &edit, &stale, Uuid::new_v4())
            .await
            .is_err()
    );
    sqlx::query("UPDATE projects SET is_archived=false WHERE id=$1")
        .bind(pid)
        .execute(&app.0.pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "run only through tools/rewrite/lab run on the synthetic candidate"]
async fn lab_snapshot_actions() {
    let uri = std::env::var("DATABASE_URL").unwrap();
    let pg = std::env::var("LAB_PG").unwrap();
    assert!(uri.starts_with("postgres://lab:") && uri.ends_with(&format!("@{pg}:5432/candidate")));
    let app = Application::connect(crate::Config::load().unwrap())
        .await
        .unwrap();
    let (owner, h) = signin(&app, "mapper").await;
    let (reader, _) = signin(&app, "reader").await;
    let (editor, _) = signin(&app, "editor").await;
    let (visitor, _) = signin(&app, "visitor").await;
    let pid = post(
        &app,
        "/projects",
        &h,
        json!({"parent_project_id":9,"title":"阿罗娜 · 版本验证"}),
    )
    .await["id"]
        .as_i64()
        .unwrap();
    let task = invoke(
        &app,
        &editor,
        "create_task",
        json!({"project_id":pid,"title":"校对初稿"}),
    )
    .await
    .unwrap();
    let id = task["id"].as_i64().unwrap();
    let save = request(
        "save_project_version",
        json!({"project_id":pid,"name":"原稿"}),
    );
    assert!(matches!(
        app.prepare(&reader, &save).await,
        Err(ToolError::Denied)
    ));
    let plan = app.prepare(&editor, &save).await.unwrap();
    assert_eq!(plan.before[0]["project_id"], pid);
    let operation = Uuid::new_v4();
    let saved = app.execute(&editor, &save, &plan, operation).await.unwrap();
    assert_eq!(
        app.execute(&editor, &save, &plan, operation).await.unwrap(),
        saved
    );
    assert_eq!(saved["verified"], true);
    let v = saved["id"].as_i64().unwrap();
    let versions = invoke(
        &app,
        &reader,
        "list_project_versions",
        json!({"project_id":pid}),
    )
    .await
    .unwrap();
    assert_eq!(versions["total"], 1);
    let target = json!({"project_id":pid,"version_id":v});
    assert!(
        invoke(&app, &visitor, "get_project_version", target.clone())
            .await
            .is_err()
    );
    assert_eq!(
        invoke(&app, &reader, "get_project_version", target.clone())
            .await
            .unwrap()["name"],
        "原稿"
    );
    let mut list = target.clone();
    list["kind"] = "task".into();
    assert_eq!(
        invoke(&app, &reader, "list_project_version_entities", list.clone())
            .await
            .unwrap()["total"],
        1
    );
    list["entity_id"] = id.to_string().into();
    let historic = invoke(&app, &reader, "get_project_version_entity", list)
        .await
        .unwrap();
    assert_eq!(historic["content"]["title"], "校对初稿");
    let preview = || invoke(&app, &owner, "get_project_version_preview", target.clone());
    let command = |review: &Value| {
        request(
            "restore_project_version",
            json!({
                "project_id":pid,"version_id":v,"expected_current_hash":review["current_hash"],"plan_hash":review["plan_hash"],
            }),
        )
    };
    invoke(
        &app,
        &owner,
        "update_task",
        json!({"id":id,"title":"修订一"}),
    )
    .await
    .unwrap();
    let restore = command(&preview().await.unwrap());
    assert!(matches!(
        app.prepare(&editor, &restore).await,
        Err(ToolError::Denied)
    ));
    let plan = app.prepare(&owner, &restore).await.unwrap();
    assert_eq!(plan.before[0]["summary"]["updated_tasks"], 1);
    assert_eq!(plan.before[0]["preserved"]["permissions"], true);
    invoke(
        &app,
        &editor,
        "update_task",
        json!({"id":id,"title":"修订二"}),
    )
    .await
    .unwrap();
    assert_eq!(
        app.execute(&owner, &restore, &plan, Uuid::new_v4()).await,
        Err(ToolError::Conflict)
    );
    let restore = command(&preview().await.unwrap());
    let plan = app.prepare(&owner, &restore).await.unwrap();
    let op = Uuid::new_v4();
    let outcome = app.execute(&owner, &restore, &plan, op).await.unwrap();
    assert_eq!(outcome["verified"], true);
    assert_eq!(outcome["restored_from_version_id"], v);
    assert_eq!(outcome["changed_task_ids"], json!([id]));
    assert_eq!(
        app.execute(&owner, &restore, &plan, op).await.unwrap(),
        outcome
    );
    assert_eq!(
        invoke(&app, &editor, "get_task", json!({"id":id}))
            .await
            .unwrap()["title"],
        "校对初稿"
    );
    let versions = invoke(
        &app,
        &owner,
        "list_project_versions",
        json!({"project_id":pid}),
    )
    .await
    .unwrap();
    assert_eq!(versions["total"], 3);
}

mod domain;

// Extracted only from the public Go tool catalogue. No URLs or credentials.
#[test]
#[ignore = "generate server/target/conversations-catalog.json from the .81 synthetic oracle"]
fn legacy_tool_contracts() {
    use std::collections::{BTreeMap, BTreeSet};
    let raw = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../target/conversations-catalog.json"
    ))
    .unwrap();
    let data: Vec<Value> = serde_json::from_slice(&raw).unwrap();
    let old = data
        .iter()
        .map(|row| {
            let function = &row["function"];
            (function["name"].as_str().unwrap(), &function["parameters"])
        })
        .collect::<BTreeMap<_, _>>();
    assert_eq!(old.len(), 90);
    let mut names = BTreeSet::new();
    let mut gaps = Vec::new();
    for tool in &*catalog::TOOLS {
        // The diary module first appeared after the archived .81 contract.
        if tool.module == Module::Wellness {
            assert!(!old.contains_key(tool.name.as_str()));
            continue;
        }
        let name = tool.name.as_str();
        assert!(names.insert(name), "{name}");
        let legacy = old[name];
        let current = &tool.parameters;
        fn check(path: &str, old: &Value, current: &Value, problems: &mut Vec<String>) {
            if old["type"] != current["type"] {
                problems.push(format!(
                    "Type {path} {} -> {}",
                    old["type"], current["type"]
                ));
                return;
            }
            match old["type"].as_str() {
                Some("object") => {
                    let required = |v: &Value| {
                        v["required"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .map(ToString::to_string)
                            .collect::<BTreeSet<_>>()
                    };
                    if required(old) != required(current) {
                        problems.push(format!(
                            "Required {path} {} -> {}",
                            old["required"], current["required"]
                        ));
                    }
                    if let Some(fields) = old["properties"].as_object() {
                        for (field, contract) in fields {
                            check(
                                &format!("{path}.{field}"),
                                contract,
                                &current["properties"][field],
                                problems,
                            );
                        }
                    }
                }
                Some("array") => check(
                    &format!("{path}[]"),
                    &old["items"],
                    &current["items"],
                    problems,
                ),
                _ => (),
            }
        }
        check(name, legacy, current, &mut gaps);
    }
    assert_eq!(names.len(), 81);
    assert!(gaps.is_empty(), "{}", gaps.join("\n"));
}

mod discovery;

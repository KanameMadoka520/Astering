// .81 discovery and scope cases against the real, actor-filtered catalogue.
// The Go generator uses public DTOs only. No configured account or model.
use super::*;
use astering_agent_runtime::{Message, Provider, State as Runtime};
use std::collections::BTreeSet;

fn runtime(opts: Options) -> Runtime {
    let model = Provider::new(
        "https://synthetic.example.test/v1",
        "openai-chat",
        "fixture",
        String::new(),
        false,
    )
    .unwrap();
    let mut state = Runtime::new(
        opts,
        &model,
        false,
        vec![],
        Message::new("user", "test"),
        "",
    );
    state.interactive = true;
    state
}

fn find(state: &mut Runtime, query: &str, limit: u8) -> Vec<String> {
    let result = state
        .discover(
            &request("find_tools", json!({"query":query,"limit":limit})),
            &catalog::TOOLS,
        )
        .unwrap();
    result["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap().to_string())
        .collect()
}

#[test]
fn legacy_searches_and_permission_changes() {
    let mut state =
        runtime(serde_json::from_value(json!({"mode":"write","allow_delete":true})).unwrap());
    for (q, name) in [
        ("看板栏目", "list_buckets"),
        ("移动到栏目", "move_task_to_bucket"),
        ("move task to bucket", "move_task_to_bucket"),
        ("设置完成列", "set_view_buckets"),
        ("done bucket", "set_view_buckets"),
        ("删除栏目", "delete_bucket"),
        ("新建栏目", "create_bucket"),
        (
            "project share user 共享项目 搜索用户",
            "list_project_share_candidates",
        ),
        ("project share user 共享项目 搜索用户", "share_project"),
        (
            "share_project add_project_user list_users search_users invite permission 项目成员 添加共享",
            "list_project_share_candidates",
        ),
        (
            "share_project add_project_user list_users search_users invite permission 项目成员 添加共享",
            "share_project",
        ),
        (
            "共享 分享 协作 share sharing member access 权限",
            "update_project_share",
        ),
        (
            "共享 分享 协作 share sharing member access 权限",
            "remove_project_share",
        ),
        (
            "project cover background 项目背景 封面 插图",
            "list_project_background_images",
        ),
        (
            "project cover background 项目背景 封面 插图",
            "set_project_background",
        ),
        (
            "background 背景图 项目插图 set_project_background update_project_background",
            "set_project_background",
        ),
        (
            "background 背景图 项目插图 set_project_background update_project_background",
            "clear_project_background",
        ),
        ("封面 cover", "set_project_background"),
        ("保存图片到网盘", "save_chat_image_to_drive"),
    ] {
        let got = find(&mut state, q, 5);
        assert!(
            got.iter().any(|s| s == name),
            "{q} -> {got:?}, missing {name}"
        );
    }
    for q in [
        "color",
        "hex_color",
        "颜色",
        "progress",
        "percent_done",
        "favorite",
        "repeat",
        "move",
        "cover",
    ] {
        let got = find(&mut state, q, 5);
        assert!(
            got.iter().any(|s| s == "update_task"),
            "{q} -> {got:?} missing update_task"
        );
        if q == "move" {
            assert!(!got.iter().any(|s| s.starts_with("remove_")));
        }
    }
    for q in ["list_chat_attachments", "list_attachments", "附件清单"] {
        assert_eq!(find(&mut state, q, 1), ["list_chat_attachments"]);
    }
    state.input.tool_modules.project_tasks = astering_agent_runtime::Mode::Off;
    assert!(find(&mut state, "move", 5).is_empty());
    assert!(find(&mut state, "删除栏目", 5).is_empty());
    assert!(
        state
            .locate(&request("move_task_to_bucket", json!({})), &catalog::TOOLS)
            .is_err()
    );
    assert_eq!(find(&mut state, "附件清单", 1), ["list_chat_attachments"]);
}

#[test]
#[ignore = "generate server/target/conversations-policy.json from the .81 synthetic oracle"]
fn legacy_policy_matrix() {
    let raw = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../target/conversations-policy.json"
    ))
    .unwrap();
    let rows: Vec<Value> = serde_json::from_slice(&raw).unwrap();
    assert_eq!(rows.len(), 324);
    let plan = Plan {
        project_ids: vec![5],
        version: "current".into(),
        ..Default::default()
    };
    for row in rows {
        let mut options = serde_json::from_value::<Options>(row["policy"].clone())
            .unwrap()
            .normalized()
            .unwrap();
        // Exercise the common contracts when their separate opt-ins are all enabled.
        options.enable_subagents = true;
        options.mcp_server_ids.push("fixture".to_owned());
        let mut state = runtime(options);
        let expected = row["review"].as_object().unwrap();
        let mut names: BTreeSet<_> = state
            .definitions(&catalog::TOOLS, true)
            .into_iter()
            .map(|d| d.name)
            .collect();
        names.extend(
            Runtime::conversation_catalog(&state.input, &catalog::TOOLS)
                .into_iter()
                .map(|d| d.name),
        );
        assert!(names.remove("invoke_tool"));
        assert_eq!(
            names,
            expected.keys().cloned().collect(),
            "{}",
            row["policy"]
        );
        for d in catalog::TOOLS.iter() {
            let rule = expected.get(&d.name).map(|v| v.as_bool().unwrap());
            assert_eq!(
                state.input.allows(d),
                rule.is_some(),
                "{} {}",
                row["policy"],
                d.name
            );
            let actual = state.input.review(d, &plan);
            assert_eq!(
                actual,
                rule.ok_or(ToolError::Denied),
                "{} {}",
                row["policy"],
                d.name
            );
            if rule.is_none() {
                let call = request(&d.name, json!({}));
                state.available.insert(d.name.clone());
                assert!(
                    matches!(state.locate(&call, &catalog::TOOLS), Err(ToolError::Denied)),
                    "{} {}",
                    row["policy"],
                    d.name
                );
            }
        }
    }
}

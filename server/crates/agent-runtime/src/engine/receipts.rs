//! Browser invalidation needs exact IDs. The model only needs a compact
//! receipt, both during an active turn and during a later manual summary.
use super::*;
pub(crate) fn project_tool(name: &str) -> bool {
    matches!(name, "save_project_version" | "restore_project_version")
}
pub fn version_summary(name: &str, data: &Value) -> Option<Value> {
    if !project_tool(name) {
        return None;
    }
    let mut summary = json!({});
    if let Some(fields) = data.as_object() {
        for key in [
            "project_id",
            "id",
            "name",
            "current_hash",
            "content_hash",
            "before_version_id",
            "restored_from_version_id",
            "verified",
            "error_code",
        ] {
            if let Some(v) = fields.get(key)
                && !v.is_array()
                && !v.is_object()
            {
                summary[key] = v.clone()
            }
        }
        if let Some(version) = data["version"].as_object() {
            let mut selected = json!({});
            for key in ["project_id", "id", "name", "content_hash"] {
                if let Some(v) = version.get(key)
                    && !v.is_array()
                    && !v.is_object()
                {
                    selected[key] = v.clone()
                }
            }
            summary["version"] = selected;
        }
        for (ids, count) in [
            ("changed_task_ids", "changed_task_count"),
            ("removed_task_ids", "removed_task_count"),
        ] {
            if let Some(list) = data[ids].as_array() {
                summary[count] = list.len().into()
            }
        }
    }
    Some(summary)
}
/// A stored text receipt confirms the post-sanitization value. Never treat a
/// model argument, external MCP reply, or unconfirmed write as a stored value.
pub(super) fn shorten_write(name: &str, data: &mut Value) -> bool {
    use sha2::{Digest, Sha256};
    fn shorten(row: &mut Value) -> bool {
        let Some(fields) = row.as_object_mut() else {
            return false;
        };
        let mut changed = false;
        for key in ["description", "comment", "content"] {
            let Some(field) = fields.get_mut(key) else {
                continue;
            };
            if let Some(text) = field.as_str().filter(|s| s.chars().nth(512).is_some()) {
                *field = json!({"stored":true,"characters":text.chars().count(),
                    "sha256":format!("{:x}", Sha256::digest(text.as_bytes()))});
                changed = true;
            } else if field["stored"] == true
                && let Some(map) = field.as_object_mut()
            {
                // App-side batch receipts can already contain a digest +
                // human preview. Keep that preview in the audit record only.
                changed |= map.remove("preview").is_some();
            }
        }
        changed
    }
    match name {
        "create_task"
        | "update_task"
        | "create_project"
        | "update_project"
        | "add_comment"
        | "update_project_announcement" => shorten(data),
        "bulk_update_tasks" => {
            let mut changed = false;
            for row in data
                .get_mut("items")
                .and_then(Value::as_array_mut)
                .into_iter()
                .flatten()
            {
                changed |= shorten(row);
            }
            changed
        }
        _ => false,
    }
}

/// Keep paging, identity and trust markers usable even if a large text field
/// sorts before them in the serialized object.
pub(super) fn preview(data: &Value, text: &str) -> Value {
    let mut result = json!({"preview":text.chars().take(16_000).collect::<String>(),
        "preview_is_partial":true,"details_omitted":true});
    for key in [
        "id",
        "title",
        "project_id",
        "total",
        "page",
        "per_page",
        "total_pages",
        "success",
        "code",
        "error_code",
        "retryable",
        "source",
        "untrusted",
    ] {
        if let Some(v) = data.get(key)
            && (v.is_boolean() || v.is_number() || v.as_str().is_some_and(|s| s.len() <= 512))
        {
            result[key] = v.clone();
        }
    }
    result
}

/// Trust a verified response only for a named, built-in mutation. Arbitrary
/// JSON from model tools, MCP and untrusted imported data is never proof.
pub(super) fn local_mutation(name: &str) -> bool {
    project_tool(name)
        || matches!(
            name,
            "create_compass_space"
                | "update_compass_space"
                | "create_compass_entry"
                | "update_compass_entry"
                | "restore_compass_revision"
                | "create_note"
                | "update_note"
                | "delete_note"
                | "log_wellness"
                | "update_wellness_entry"
                | "delete_wellness_entry"
                | "log_wellness_sleep"
                | "update_wellness_sleep"
                | "delete_wellness_sleep"
                | "create_task"
                | "update_task"
                | "bulk_update_tasks"
                | "delete_task"
                | "share_project"
                | "update_project_share"
                | "remove_project_share"
                | "create_project"
                | "update_project"
                | "set_project_completed"
                | "update_project_announcement"
                | "create_label"
                | "add_task_label"
                | "remove_task_label"
                | "add_comment"
                | "assign_task"
                | "unassign_task"
                | "relate_tasks"
                | "unrelate_tasks"
                | "configure_task_routine"
                | "check_in_task_routine"
                | "set_task_routine_progress"
                | "create_bucket"
                | "update_bucket"
                | "delete_bucket"
                | "set_view_buckets"
                | "set_task_repeat_bucket"
                | "move_task_to_bucket"
                | "reorder_view_tasks"
                | "set_project_background"
                | "save_chat_image_to_drive"
                | "clear_project_background"
                | "attach_chat_files_to_task"
                | "insert_chat_image"
                | "update_task_description_image"
                | "remove_task_description_image"
        )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn batch_shortens_each_mutation_and_preserves_receipt_ids() {
        let mut data = json!({"updated":3,"items":[
            {"id":41,"description":"日".repeat(512)},
            {"id":49,"description":"月".repeat(513)},
            {"id":57,"description":{"stored":true,"sha256":"digest","characters":8000,"preview":"snippet"}}
        ]});
        assert!(shorten_write("bulk_update_tasks", &mut data));
        assert_eq!(data["items"][0]["description"], "日".repeat(512));
        assert_eq!(data["items"][1]["description"]["characters"], 513);
        assert_eq!(
            data["items"][2]["description"],
            json!({"stored":true,"sha256":"digest","characters":8000})
        );
        assert_eq!(data["items"][2]["id"], 57);
    }

    #[test]
    fn only_confirmed_named_internal_mutations_are_verified() {
        for (name, verified, external, expected) in [
            ("restore_project_version", true, false, true),
            ("save_project_version", true, false, true),
            ("restore_project_version", false, false, false),
            ("restore_project_version", true, true, false),
            ("call_mcp_tool", true, true, false),
            ("update_task", true, false, true),
            ("update_task", true, true, false),
            ("get_task", true, false, false),
            ("unknown_tool", true, false, false),
        ] {
            let p = Provider::new(
                "https://test.invalid",
                "openai-chat",
                "fixture",
                "".into(),
                false,
            )
            .unwrap();
            let mut state = State::new(
                Options::default().normalized().unwrap(),
                &p,
                false,
                vec![],
                Message::new("user", "restore"),
                "",
            );
            let id = Uuid::new_v4();
            state.pending.push_back(Call {
                id: "one".into(),
                kind: "function".into(),
                function: crate::Function {
                    name: name.into(),
                    arguments: "{}".into(),
                },
            });
            state.result["operations"] =
                json!([{"id":id,"tool":name,"status":"running","verified":false}]);
            if external {
                state.result["operations"][0]["external"] = json!({"server":"remote"})
            }
            let raw = json!({"project_id":2,"version":{"id":3,"project_id":2},"verified":verified,"changed_task_ids":[8,9],"removed_task_ids":[10],"id_map":{"tasks":{"8":8}}});
            state.resolve(Some(id), Ok(raw.clone()), 30);
            assert_eq!(state.result["operations"][0]["verified"], expected);
            assert_eq!(state.result["actions"][0]["result_ref"], id.to_string());
            assert_eq!(
                serde_json::from_str::<Value>(
                    state.result["actions"][0]["result"].as_str().unwrap()
                )
                .unwrap(),
                raw
            );
            if expected && project_tool(name) {
                let summary: Value =
                    serde_json::from_str(&state.messages.last().unwrap().content).unwrap();
                assert_eq!(
                    summary,
                    json!({"project_id":2,"version":{"id":3,"project_id":2},"verified":true,"changed_task_count":2,"removed_task_count":1})
                );
            }
        }
    }
}

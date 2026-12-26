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
                | "insert_chat_image"
                | "update_task_description_image"
                | "remove_task_description_image"
        )
}

#[cfg(test)]
mod tests {
    use super::*;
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

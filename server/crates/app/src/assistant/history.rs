//! A document may outlive project membership or a model profile. Neither
//! an encrypted result nor an older operation grants access to the agent.
use super::*;
use astering_conversations::HistoricalResult;

/// At most twelve recent writes are inspected together. Only an explicit
/// single read_tool_result can ask for content, and never invokes execute.
pub(super) async fn visible(
    app: &Application,
    actor: &Principal,
    options: &Options,
    rows: &[HistoricalResult<'_>],
) -> ToolResult<Vec<bool>> {
    if rows.len() > 12 || (rows.len() != 1 && rows.iter().any(|r| r.request_content)) {
        return Err(ToolError::Denied);
    }
    active(app, actor).await?;
    let mut allowed = vec![false; rows.len()];
    let mut snapshot = None;
    let user = Actor(actor.clone());
    for (i, row) in rows.iter().enumerate() {
        let Some(tool) = catalog::TOOLS
            .iter()
            .find(|t| t.name == row.tool && enabled(&t.name) && options.allows(t))
        else {
            continue;
        };
        if row.result.len() > 8 * 1024 * 1024
            || row.arguments.len() > 256 * 1024
            || row.project_ids.len() > 100
        {
            continue;
        }
        if tool.effect == Effect::Read {
            if row.request_content
                && (tool.name != "find_task_assignees"
                    || options
                        .review(
                            tool,
                            &Plan {
                                project_ids: row.project_ids.to_vec(),
                                ..Default::default()
                            },
                        )
                        .is_ok())
            {
                allowed[i] = same_read(app, actor, row).await;
            }
            continue;
        }
        if !row.has_operation {
            continue;
        }
        if matches!(tool.module, Module::Notes | Module::Wellness) {
            // Notes and personal journal tools have no team grants and the thread is bound
            // to its owner before any historical references are considered.
            allowed[i] = true;
            continue;
        }
        if snapshot.is_none() {
            snapshot = Some(app.snapshot(&user).await.map_err(map_error)?);
        }
        let Some((tx, acl)) = snapshot.as_mut() else {
            continue;
        };
        let Ok(payload) = serde_json::from_str::<Value>(row.result) else {
            continue;
        };
        if !payload.is_object() {
            continue;
        }
        allowed[i] = match tool.module {
            Module::ProjectTasks => {
                projects_visible(acl, options, row, &payload)
                    && (row.tool != "attach_chat_files_to_task"
                        || attached_scope(tx, &payload).await)
            }
            Module::Compass => {
                let Some(id) = payload["id"].as_i64().filter(|id| *id > 0) else {
                    continue;
                };
                let (space, entry) = if row.tool.ends_with("_space") {
                    (id, None)
                } else {
                    let Some(space) = payload["space_id"].as_i64().filter(|id| *id > 0) else {
                        continue;
                    };
                    (space, Some(id))
                };
                compass::historical_access(tx, user.id(), space, entry)
                    .await
                    .is_ok()
            }
            Module::Notes | Module::Wellness => false,
        };
    }
    drop(snapshot);
    active(app, actor).await?;
    Ok(allowed)
}

/// A former list may include objects a caller can no longer see, including
/// children formerly shared from other projects. Check the original read
/// through the same scoped projection. Changed results require a fresh read.
async fn same_read(app: &Application, actor: &Principal, row: &HistoricalResult<'_>) -> bool {
    let Ok(data) = serde_json::from_str::<Value>(row.result) else {
        return false;
    };
    let Ok(call) = serde_json::from_value::<Call>(json!({"id":"historical-read","type":"function",
        "function":{"name":row.tool,"arguments":row.arguments}}))
    else {
        return false;
    };
    let Ok(args) = catalog::arguments(&call) else {
        return false;
    };
    read_authorized(app, actor, row.tool, args, row.project_ids)
        .await
        .is_ok_and(|now| now == data)
}

fn projects_visible(
    acl: &crate::access::Access,
    options: &Options,
    row: &HistoricalResult<'_>,
    payload: &Value,
) -> bool {
    let ids = row.project_ids;
    if !options.write_project_ids.is_empty()
        && (ids.is_empty() || ids.iter().any(|id| !options.write_project_ids.contains(id)))
    {
        return false;
    }
    if ids.is_empty() {
        return match row.tool {
            "create_label" | "save_chat_image_to_drive" => true,
            "create_project" => payload["id"]
                .as_i64()
                .is_some_and(|id| acl.permission(ProjectId(id)).is_ok_and(|level| level >= 2)),
            // Saved filters can include tasks from several projects. Do not
            // infer access from the filter owner or a negative project ID.
            _ => false,
        };
    }
    let level = if grants::writes(row.tool)
        || checkpoints::writes(row.tool)
        || row.tool == "set_view_buckets"
    {
        2
    } else {
        1
    };
    ids.iter()
        .all(|id| *id > 0 && acl.permission(ProjectId(*id)).is_ok_and(|n| n >= level))
        && scoped_projects(payload, ids)
}
async fn attached_scope(tx: &mut sqlx::PgConnection, payload: &Value) -> bool {
    let (Ok(task), Ok(project), Some(rows)) = (
        number(payload, "task_id"),
        number(payload, "project_id"),
        payload["attachments"].as_array(),
    ) else {
        return false;
    };
    let ids = rows
        .iter()
        .map(|row| number(row, "id"))
        .collect::<ToolResult<Vec<_>>>();
    let Ok(ids) = ids else {
        return false;
    };
    if ids.is_empty() || ids.len() > astering_conversations::MAX_CHAT_ATTACHMENTS {
        return false;
    }
    sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM task_attachments a JOIN tasks t ON t.id=a.task_id
         WHERE t.id=$1 AND t.project_id=$2 AND t.deleted_at IS NULL AND a.id=ANY($3)",
    )
    .bind(task)
    .bind(project)
    .bind(&ids)
    .fetch_one(tx)
    .await
    .is_ok_and(|count| count == ids.len() as i64)
}

fn scoped_projects(value: &Value, ids: &[i64]) -> bool {
    match value {
        Value::Array(items) => items.iter().all(|v| scoped_projects(v, ids)),
        Value::Object(map) => map.iter().all(|(k, v)| {
            if k == "project_id" {
                return v.as_i64().is_some_and(|id| ids.contains(&id));
            }
            scoped_projects(v, ids)
        }),
        _ => true,
    }
}

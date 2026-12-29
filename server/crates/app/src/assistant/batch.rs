//! Agent patches can target different projects and values in one batch.
//! Lock the union of source and destination projects once, then task rows
//! in numeric order. A stale approval or one failed item rolls back the lot.
use super::*;
use crate::access::TaskEvent;
use crate::{
    access::{Access, Tx},
    mutations::Op,
};
use serde_json::Map;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

type Changes = BTreeMap<i64, Map<String, Value>>;
struct Locked {
    tx: Tx,
    plan: Plan,
    changes: Changes,
    projects: BTreeMap<i64, ProjectId>,
}
pub(super) fn writes(name: &str) -> bool {
    matches!(name, "bulk_update_tasks" | "update_task" | "delete_task")
}
fn parse(name: &str, args: &Value) -> ToolResult<Changes> {
    let mut result = Changes::new();
    if name == "bulk_update_tasks" {
        let updates = args["updates"].as_array().ok_or(ToolError::Invalid)?;
        if !(1..=25).contains(&updates.len()) {
            return Err(ToolError::Invalid);
        }
        for item in updates {
            let id = number(item, "id")?;
            let fields = item["changes"]
                .as_object()
                .filter(|o| !o.is_empty())
                .ok_or(ToolError::Invalid)?;
            if result.insert(id, fields.clone()).is_some() {
                return Err(ToolError::Invalid);
            }
        }
    } else {
        let mut fields = args.as_object().cloned().ok_or(ToolError::Invalid)?;
        fields.remove("id");
        if !matches!(name, "delete_task" | "update_task")
            || fields.is_empty() != (name == "delete_task")
        {
            return Err(ToolError::Invalid);
        }
        result.insert(number(args, "id")?, fields);
    }
    Ok(result)
}
fn destination(fields: &Map<String, Value>) -> Option<ProjectId> {
    fields
        .get("project_id")
        .and_then(Value::as_i64)
        .map(ProjectId)
}
fn limited(value: &Value) -> Value {
    if let Some(text) = value.as_str().filter(|t| t.len() > 2048) {
        json!({"preview":text.chars().take(500).collect::<String>(),"bytes":text.len()})
    } else {
        value.clone()
    }
}
async fn locked(app: &Application, actor: &Actor, name: &str, args: &Value) -> ToolResult<Locked> {
    let changes = parse(name, args)?;
    let ids = changes.keys().copied().collect::<Vec<_>>();
    let targets = changes
        .values()
        .filter_map(destination)
        .collect::<BTreeSet<_>>();
    let (mut tx, projects) = mutations::lock_many(app, actor, &ids, &targets)
        .await
        .map_err(map_error)?;
    let used = projects
        .values()
        .chain(&targets)
        .map(|p| p.0)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    let names =
        sqlx::query_as::<_, (i64, String)>("SELECT id,title FROM projects WHERE id=ANY($1)")
            .bind(&used)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| map_error(e.into()))?
            .into_iter()
            .collect::<BTreeMap<_, _>>();
    let scope = Access::load(&mut tx, actor).await.map_err(map_error)?;
    let page = Page::parse(Some("expand=buckets&expand=comment_count"), 25).map_err(map_error)?;
    let mut tasks = tasks::hydrate(&mut tx, &scope, actor, &ids, None, &page)
        .await
        .map_err(map_error)?;
    let mut proof = Sha256::new();
    proof.update(json!([actor.id(), name, args, used, names]).to_string());
    let mut before = Vec::new();
    for (&id, fields) in &changes {
        let item = tasks.remove(&id).ok_or(ToolError::Missing)?;
        let p = projects[&id];
        let mut card = read::card(&item);
        card["project_title"] = names.get(&p.0).ok_or(ToolError::Missing)?.clone().into();
        for key in fields.keys() {
            card[key] = limited(&item[key]);
        }
        if name == "delete_task" || fields.contains_key("project_id") {
            for key in ["assignees", "attachments", "labels"] {
                card[format!("{key}_count")] = item[key].as_array().map_or(0, Vec::len).into();
            }
            if let Some(dest) = destination(fields) {
                card["destination_title"] =
                    names.get(&dest.0).ok_or(ToolError::Missing)?.clone().into();
            }
        }
        // Keep the exact original for compare-and-swap without retaining
        // all task descriptions, recipients and comments in the run log.
        let mut guard = card.clone();
        for key in [
            "description",
            "routine",
            "reminders",
            "cover_image_attachment_id",
            "attachments",
            "assignees",
            "labels",
            "comment_count",
            "buckets",
            "is_favorite",
        ] {
            guard[key] = item[key].clone();
        }
        proof.update(guard.to_string());
        before.push(card)
    }
    let version = format!("{:x}", proof.finalize());
    let plan = Plan {
        project_ids: used,
        units: changes.len() as u32,
        before: Value::Array(before),
        after: args.clone(),
        version,
    };
    Ok(Locked {
        tx,
        changes,
        plan,
        projects,
    })
}
pub(super) async fn prepare(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
) -> ToolResult<Plan> {
    let Locked { tx, plan, .. } = locked(app, actor, name, args).await?;
    tx.rollback().await.map_err(|_| ToolError::Unavailable)?;
    Ok(plan)
}
pub(super) async fn execute(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
    approved: &Plan,
    op: Uuid,
) -> ToolResult<Value> {
    let Locked {
        mut tx,
        changes,
        plan,
        projects,
    } = locked(app, actor, name, args).await?;
    if plan != *approved || op.is_nil() {
        return Err(ToolError::Conflict);
    }
    let mut rows = Vec::new();
    let mut transferred = Vec::new();
    for (id, mut fields) in changes {
        let source = projects[&id];
        let task = TaskId(id);
        if name == "delete_task" {
            tasks::lifecycle::remove_in(&mut tx, actor, source, task)
                .await
                .map_err(map_error)?;
            rows.push(json!({"id":id,"project_id":source,"deleted":true,"success":true}));
            continue;
        }
        let target = destination(&fields).unwrap_or(source);
        fields.remove("project_id");
        if target != source {
            mutations::transfer_in(&mut tx, target, &[id])
                .await
                .map_err(map_error)?;
            transferred.push(id);
            sqlx::query("UPDATE projects SET updated=clock_timestamp() WHERE id IN ($1,$2)")
                .bind(source)
                .bind(target)
                .execute(&mut *tx)
                .await
                .map_err(|e| map_error(e.into()))?;
        }
        let item = if fields.is_empty() {
            tasks::one(&mut tx, actor, task).await
        } else {
            let ops = fields
                .iter()
                .map(|(k, v)| Op {
                    op: "replace".into(),
                    path: format!("/{k}"),
                    value: v.clone(),
                })
                .collect();
            mutations::apply_batch_patch(app, &mut tx, actor, task, target, ops).await
        }
        .map_err(map_error)?;
        if item["id"] != id || item["project_id"] != target.0 {
            return Err(ToolError::Conflict);
        }
        let mut row = if name == "bulk_update_tasks" {
            read::card(&item)
        } else {
            read::task_receipt(&item)
        };
        for key in fields.keys() {
            if let Some(value) = item.get(key) {
                let mut field = limited(value);
                if let Some(text) = value.as_str().filter(|_| field.is_object()) {
                    field["stored"] = true.into();
                    field["characters"] = text.chars().count().into();
                    field["sha256"] = format!("{:x}", Sha256::digest(text.as_bytes())).into();
                }
                row[key] = field
            }
        }
        if let Some(buckets) = item.get("buckets") {
            row["buckets"] = buckets.clone();
        }
        if target != source {
            row["previous_project_id"] = source.0.into();
        }
        rows.push(row)
    }
    if name != "delete_task" {
        let ids = rows
            .iter()
            .filter_map(|row| row["id"].as_i64())
            .collect::<Vec<_>>();
        crate::filters::sync_transferred(&mut tx, app, &ids, &plan.project_ids, &transferred)
            .await
            .map_err(map_error)?;
    }
    actor
        .0
        .revalidate(&mut tx)
        .await
        .map_err(|_| ToolError::Denied)?;
    tx.commit().await.map_err(|_| ToolError::Unknown)?;
    for id in rows.iter().filter_map(|row| row["id"].as_i64()) {
        app.audit(
            actor,
            if name == "delete_task" {
                TaskEvent::Deleted(id)
            } else {
                TaskEvent::Updated(id)
            },
        );
    }
    let mut answer = if name == "bulk_update_tasks" {
        json!({"updated":rows.len(),"items":rows})
    } else {
        rows.pop().ok_or(ToolError::Unknown)?
    };
    answer["verified"] = true.into();
    answer["operation_id"] = json!(op);
    Ok(answer)
}

use super::*;
use crate::{
    access::Tx,
    mutations::{NewTask, Op},
    query::stamp,
};
pub(super) fn mutating(call: &Call) -> bool {
    matches!(call.function.name.as_str(), "create_task" | "update_task")
}

pub(super) async fn locked(
    app: &Application,
    actor: &Actor,
    call: &Call,
    args: &Value,
) -> ToolResult<(Tx, Plan)> {
    let (tx, p, before, version) = match call.function.name.as_str() {
        "create_task" => {
            let p = ProjectId(number(args, "project_id")?);
            let _: NewTask =
                serde_json::from_value(args.clone()).map_err(|_| ToolError::Invalid)?;
            let mut tx = app.write(actor, p).await.map_err(map_error)?;
            let (title, updated) = sqlx::query_as::<_, (String, chrono::NaiveDateTime)>(
                "SELECT title,updated FROM projects WHERE id=$1",
            )
            .bind(p)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| map_error(e.into()))?;
            let mut before = json!({"project_id":p,"project":title});
            if args.get("bucket_id").is_some() {
                let id = number(args, "bucket_id")?;
                let row=sqlx::query_as::<_,(String,i64,bool)>("SELECT b.title,v.id,coalesce(v.done_bucket_id=b.id,false) FROM buckets b JOIN project_views v ON v.id=b.project_view_id WHERE b.id=$1 AND v.project_id=$2 AND v.view_kind=3 AND v.bucket_configuration_mode=1")
                    .bind(id).bind(p).fetch_optional(&mut *tx).await.map_err(|e|map_error(e.into()))?.ok_or(ToolError::Missing)?;
                before["target"] = json!({"bucket":row.0,"view_id":row.1,"marks_done":row.2});
            }
            (tx, p, before, stamp(Some(updated)))
        }
        "update_task" => {
            let id = TaskId(number(args, "id")?);
            let (mut tx, p) = mutations::begin_task(app, actor, id, None)
                .await
                .map_err(map_error)?;
            let item = tasks::one(&mut tx, actor, id).await.map_err(map_error)?;
            let mut before = read::card(&item);
            for k in args.as_object().ok_or(ToolError::Invalid)?.keys() {
                before[k] = item[k].clone()
            }
            let version = item["updated"]
                .as_str()
                .ok_or(ToolError::Missing)?
                .to_string();
            (tx, p, before, version)
        }
        _ => return Err(ToolError::Denied),
    };
    Ok((
        tx,
        Plan {
            project_ids: vec![p.0],
            units: 1,
            before,
            after: args.clone(),
            version,
        },
    ))
}
pub(super) async fn execute(
    app: &Application,
    actor: &Actor,
    call: &Call,
    args: Value,
    approved: &Plan,
    op: Uuid,
) -> ToolResult<Value> {
    let (mut tx, current) = locked(app, actor, call, &args).await?;
    if &current != approved || op.is_nil() {
        return Err(ToolError::Conflict);
    }
    let p = ProjectId(current.project_ids[0]);
    let item = match call.function.name.as_str() {
        "create_task" => {
            // Deterministic receipt UID under the project gate. Never blindly
            // repeat a create, even if a transport dies while committing.
            if sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT 1 FROM tasks WHERE project_id=$1 AND uid=$2)",
            )
            .bind(p)
            .bind(op.to_string())
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| map_error(e.into()))?
            {
                return Err(ToolError::Conflict);
            }
            let task = serde_json::from_value(args).map_err(|_| ToolError::Invalid)?;
            mutations::create_in(&mut tx, actor, p, task, op)
                .await
                .map_err(map_error)?
        }
        "update_task" => {
            let id = TaskId(number(&args, "id")?);
            let ops = args
                .as_object()
                .ok_or(ToolError::Invalid)?
                .iter()
                .filter(|(k, _)| k.as_str() != "id")
                .map(|(key, value)| Op {
                    op: "replace".into(),
                    path: format!("/{key}"),
                    value: value.clone(),
                })
                .collect();
            mutations::apply_patch(app, &mut tx, actor, id, p, ops)
                .await
                .map_err(map_error)?
        }
        _ => return Err(ToolError::Denied),
    };
    if item["project_id"] != p.0 || item["id"].as_i64().is_none_or(|id| id <= 0) {
        return Err(ToolError::Conflict);
    }
    let mut answer = read::card(&item);
    answer["verified"] = true.into();
    answer["operation_id"] = json!(op);
    for k in current.after.as_object().ok_or(ToolError::Invalid)?.keys() {
        if item.get(k).is_some() {
            answer[k] = item[k].clone()
        }
    }
    if let Some(buckets) = item.get("buckets") {
        answer["buckets"] = buckets.clone();
    }
    actor
        .0
        .revalidate(&mut tx)
        .await
        .map_err(|_| ToolError::Denied)?;
    tx.commit().await.map_err(|_| ToolError::Unknown)?;
    Ok(answer)
}

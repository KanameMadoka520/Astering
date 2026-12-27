//! Read the same project views, filter projections and order versions as the
//! web application. Never hydrate an entire board to answer a column query.
use super::*;
use crate::{
    access::{Access, BucketId, Tx},
    projects::order,
};
use serde_json::Value;
use sha2::{Digest, Sha256};
mod edits;
mod placement;
pub(super) use edits::{execute, prepare};
pub(super) fn writes(name: &str) -> bool {
    matches!(
        name,
        "create_bucket"
            | "update_bucket"
            | "delete_bucket"
            | "move_task_to_bucket"
            | "set_view_buckets"
            | "set_task_repeat_bucket"
            | "reorder_view_tasks"
    )
}
pub(super) fn reads(name: &str) -> bool {
    matches!(
        name,
        "list_project_views" | "list_buckets" | "get_task_repeat_bucket" | "list_view_tasks"
    )
}
fn int(args: &Value, key: &str, otherwise: i64) -> ToolResult<i64> {
    match args.get(key) {
        None => Ok(otherwise),
        Some(value) => value
            .as_i64()
            .filter(|n| (0..=9_007_199_254_740_991).contains(n))
            .ok_or(ToolError::Invalid),
    }
}
fn project(args: &Value) -> ToolResult<ProjectId> {
    args["project_id"]
        .as_i64()
        .filter(|n| !matches!(n, 0 | -1) && n.unsigned_abs() <= 9_007_199_254_740_991)
        .map(ProjectId)
        .ok_or(ToolError::Invalid)
}
pub(super) async fn inspect(
    app: &Application,
    principal: &Principal,
    name: &str,
    args: &Value,
) -> ToolResult<Value> {
    let actor = Actor(principal.clone());
    let p = project(args)?;
    if name == "list_project_views" {
        return views(app, &actor, p).await.map_err(map_error);
    }
    let v = ViewId(number(args, "view_id")?);
    let page = int(args, "page", 1)?;
    if !(1..=10_000_000).contains(&page) {
        return Err(ToolError::Invalid);
    }
    match name {
        "list_view_tasks" => {
            let (mut tx, acl) = app.snapshot(&actor).await.map_err(map_error)?;
            acl.permission(p).map_err(map_error)?;
            let result = order::inspect(&mut tx, p, v, int(args, "bucket_id", 0)?, page as usize)
                .await
                .map_err(map_error)?;
            tx.commit().await.map_err(|_| ToolError::Unavailable)?;
            Ok(result)
        }
        "list_buckets" => {
            if args.get("page").is_some() && args.get("bucket_id").is_none() {
                return Err(ToolError::Invalid);
            }
            let bucket = args
                .get("bucket_id")
                .map(|_| int(args, "bucket_id", 0))
                .transpose()?;
            let paging =
                Page::parse(Some(&format!("page={page}&per_page=25")), 25).map_err(map_error)?;
            let (mut view, rows) = board::inspect(app, &actor, p, v, paging, bucket)
                .await
                .map_err(map_error)?;
            if view["bucket_configuration_mode"] == "filter" {
                view["note"] =
                    "Read-only filter buckets. To change grouping, edit the view criteria.".into();
            }
            let mut summaries = Vec::new();
            for (order, lane) in rows.iter().enumerate() {
                if bucket.is_some_and(|id| lane["id"] != id) {
                    continue;
                }
                let count = lane["count"].as_i64().ok_or(ToolError::Unavailable)?;
                let limit = lane["limit"].as_i64().unwrap_or_default();
                let mut info = read::pick(lane, &["id", "title", "limit"]);
                info["order"] = (order + 1).into();
                info["task_count"] = count.into();
                info["full"] = (limit > 0 && count >= limit).into();
                if view["bucket_configuration_mode"] == "manual" {
                    info["is_default"] = (lane["id"] == view["default_bucket_id"]).into();
                    info["is_done"] = (lane["id"] == view["done_bucket_id"]).into();
                }
                if bucket.is_some() {
                    let tasks = lane["tasks"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .map(|t| {
                            read::pick(
                                t,
                                &["id", "title", "done", "project_id", "due_date", "priority"],
                            )
                        })
                        .collect::<Vec<_>>();
                    return Ok(
                        json!({"project_id":p,"view":view,"bucket":info,"tasks":tasks,"page":page,"per_page":25,"total":count,"total_pages":(count+24)/25}),
                    );
                }
                summaries.push(info)
            }
            if bucket.is_some() {
                return Err(ToolError::Missing);
            }
            Ok(
                json!({"project_id":p,"view":view,"buckets":summaries,"total":summaries.len(),"note":"Left to right. Pass bucket_id and optionally page to list tasks in that lane."}),
            )
        }
        "get_task_repeat_bucket" => {
            let (mut tx, acl) = app.snapshot(&actor).await.map_err(map_error)?;
            let task = TaskId(number(args, "task_id")?);
            let projected = if p.0 < -1 {
                Some(
                    board::saved::members(app, &actor, &mut tx, p, v)
                        .await
                        .map_err(map_error)?
                        .require(task)
                        .map_err(map_error)?
                        .1,
                )
            } else {
                acl.permission(p).map_err(map_error)?;
                if tasks::project_id(&mut tx, task).await.map_err(map_error)? != p {
                    return Err(ToolError::Denied);
                }
                None
            };
            board::manual(&mut tx, p, v).await.map_err(map_error)?;
            let mut result = mutations::inspect_policy(&mut tx, task, v)
                .await
                .map_err(map_error)?;
            if let Some(b) = projected {
                result["bucket_id"] = json!(b);
            }
            tx.commit().await.map_err(|_| ToolError::Unavailable)?;
            Ok(result)
        }
        _ => Err(ToolError::Denied),
    }
}
async fn views(app: &Application, actor: &Actor, p: ProjectId) -> crate::Result<Value> {
    use std::collections::BTreeMap;
    let (mut tx, acl) = app.snapshot(actor).await?;
    let saved = if p.0 < -1 {
        let rule = crate::filters::rule(&mut tx, actor, p).await?;
        let title = sqlx::query_scalar::<_, String>(
            "SELECT title FROM saved_filters WHERE id=$1 AND owner_id=$2",
        )
        .bind(crate::filters::from_project(p)?)
        .bind(actor.id())
        .fetch_one(&mut *tx)
        .await?;
        Some(
            json!({"title":title,"filter":rule.filter.chars().take(300).collect::<String>(),
            "note":"This private board spans projects. Moving a task also requires permission to write its real project."}),
        )
    } else {
        acl.permission(p)?;
        None
    };
    let rows = projects::fetch_views(&mut tx, &[p.0]).await?;
    let counts=sqlx::query_as::<_,(i64,i64)>("SELECT b.project_view_id,count(*) FROM buckets b JOIN project_views pv ON b.project_view_id=pv.id WHERE pv.project_id=$1 GROUP BY b.project_view_id").bind(p).fetch_all(&mut *tx).await?.into_iter().collect::<BTreeMap<_,_>>();
    tx.commit().await?;
    let views = rows
        .iter()
        .map(|row| {
            let mut item = read::pick(row, &["id", "title", "view_kind"]);
            if let Some(filter) = row["filter"]["filter"].as_str().filter(|s| !s.is_empty()) {
                item["filter"] = filter.chars().take(300).collect::<String>().into();
            }
            if row["view_kind"] == "kanban" {
                item["bucket_configuration_mode"] = row["bucket_configuration_mode"].clone();
                if row["bucket_configuration_mode"] == "manual" {
                    item["done_bucket_id"] = row["done_bucket_id"].clone();
                    item["default_bucket_id"] = row["default_bucket_id"].clone();
                    item["bucket_count"] = counts
                        .get(&row["id"].as_i64().unwrap_or_default())
                        .copied()
                        .unwrap_or(0)
                        .into();
                } else {
                    item["bucket_count"] = row["bucket_configuration"]
                        .as_array()
                        .map_or(0, Vec::len)
                        .into();
                }
            }
            item
        })
        .collect::<Vec<_>>();
    let mut result = json!({"project_id":p,"total":views.len(),"views":views,"note":"Use a kanban view_id with list_buckets. Missing or zero default/done IDs are unset."});
    if let Some(filter) = saved {
        result["saved_filter"] = filter;
    }
    Ok(result)
}

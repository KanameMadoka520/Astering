//! Project operations share human CRUD, lifecycle and announcement commands.
//! Locks and effective permissions are reacquired after interactive review.
use super::*;
use crate::{access::Tx, assistant::map_error};
use astering_conversations::{Plan, ToolError};
use axum::extract::Query;
use sha2::{Digest, Sha256};
use uuid::Uuid;

/// Keep the same identifiers in a creation receipt and the next read.
/// Never copy the unrestricted view object (filters may include user input).
pub(crate) fn view_references(views: &[Value]) -> Value {
    views
        .iter()
        .map(|view| {
            let mut item = json!({});
            for key in [
                "id",
                "title",
                "position",
                "view_kind",
                "bucket_configuration_mode",
                "done_bucket_id",
                "default_bucket_id",
            ] {
                if let Some(value) = view.get(key).filter(|v| !v.is_null()) {
                    item[key] = value.clone();
                }
            }
            item
        })
        .collect()
}

pub(crate) fn writes(name: &str) -> bool {
    matches!(
        name,
        "create_project"
            | "update_project"
            | "set_project_completed"
            | "update_project_announcement"
    )
}
pub(crate) fn reads(name: &str) -> bool {
    matches!(
        name,
        "list_project_timeline" | "list_project_history" | "get_project_announcement"
    )
}
fn id(args: &Value) -> Result<ProjectId> {
    args["id"]
        .as_i64()
        .filter(|n| *n > 0)
        .map(ProjectId)
        .ok_or_else(Problem::invalid)
}
pub(crate) async fn inspect(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
) -> Result<Value> {
    if name == "get_project_announcement" {
        let p = id(args)?;
        let (mut tx, acl) = app.snapshot(actor).await?;
        let role = acl.permission(p)?;
        let mut item = announcement::get(&mut tx, p).await?;
        item["max_permission"] = role.into();
        tx.commit().await?;
        return Ok(item);
    }
    let mut fields = args.as_object().cloned().ok_or_else(Problem::invalid)?;
    if let Some(q) = fields.remove("query") {
        fields.insert("q".into(), q);
    }
    if let Some(pid) = fields.remove("project_id") {
        fields.insert("project".into(), pid);
    }
    let state = State(app.clone());
    let actor = AccountActor::from(actor);
    let result = match name {
        "list_project_timeline" => {
            timeline::read(
                state,
                actor,
                Ok(Query(
                    serde_json::from_value(fields.into()).map_err(|_| Problem::invalid())?,
                )),
            )
            .await?
        }
        "list_project_history" => {
            history::read(
                state,
                actor,
                Ok(Query(
                    serde_json::from_value(fields.into()).map_err(|_| Problem::invalid())?,
                )),
            )
            .await?
        }
        _ => return Err(Problem::denied()),
    };
    Ok(result.0)
}

async fn snapshot(db: &mut PgConnection, actor: &Actor, p: ProjectId) -> Result<Value> {
    sqlx::query_scalar("SELECT jsonb_build_object(
        'id',id,'title',title,'description',coalesce(description,''),'hex_color',coalesce(hex_color,''),
        'identifier',coalesce(identifier,''),'is_archived',is_archived,'is_completed',is_completed,
        'completed_at',completed_at,'parent_project_id',coalesce(parent_project_id,0),'updated',updated,
        'is_favorite',EXISTS(SELECT FROM favorites WHERE entity_id=p.id AND kind=2 AND user_id=$2)
        ) FROM projects p WHERE id=$1")
        .bind(p).bind(actor.id()).fetch_optional(db).await?.ok_or_else(Problem::denied)
}
struct Prepared {
    tx: Tx,
    plan: Plan,
}
async fn locked(app: &Application, actor: &Actor, name: &str, args: &Value) -> Result<Prepared> {
    let (tx, ids, mut before) = if name == "create_project" {
        let tx = app.0.auth.begin_authorized(&actor.0).await?;
        (tx, vec![], Value::Null)
    } else {
        let p = id(args)?;
        let mut tx = match name {
            "set_project_completed" => {
                edit::completion_lock(app, &AccountActor::from(actor), p).await?
            }
            "update_project" | "update_project_announcement" => app.write(actor, p).await?,
            _ => return Err(Problem::denied()),
        };
        let mut existing = snapshot(&mut tx, actor, p).await?;
        if name == "update_project_announcement" {
            let old = announcement::get(&mut tx, p).await?;
            if old["revision"] != args["revision"] {
                return Err(Problem::conflict());
            }
            existing = json!({"id":p,"title":existing["title"],"announcement":old});
        }
        if name == "update_project" && args.as_object().is_none_or(|o| o.len() < 2) {
            return Err(Problem::invalid());
        }
        (tx, vec![p.0], existing)
    };
    // Hash the full previous value. Keep oversized HTML out of the audit card.
    let version = format!(
        "{:x}",
        Sha256::digest(json!([actor.id(), name, args, before, ids]).to_string())
    );
    if let Some(article) = before.get_mut("description")
        && let Some(text) = article.as_str()
        && text.len() > 4096
    {
        *article = json!({"bytes":text.len(),"preview":text.chars().take(500).collect::<String>()});
    }
    Ok(Prepared {
        tx,
        plan: Plan {
            version,
            before,
            after: args.clone(),
            project_ids: ids,
            ..Default::default()
        },
    })
}
pub(crate) async fn prepare(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
) -> Result<Plan> {
    let Prepared { tx, plan } = locked(app, actor, name, args).await?;
    tx.rollback().await?;
    Ok(plan)
}
pub(crate) async fn execute(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
    approved: &Plan,
    op: Uuid,
) -> std::result::Result<Value, ToolError> {
    let Prepared { mut tx, plan } = locked(app, actor, name, args).await.map_err(map_error)?;
    if op.is_nil() || *approved != plan {
        return Err(ToolError::Conflict);
    }
    let (project, mut result) = apply(&mut tx, actor, name, &plan)
        .await
        .map_err(map_error)?;
    actor
        .0
        .revalidate(&mut tx)
        .await
        .map_err(|_| ToolError::Denied)?;
    tx.commit().await.map_err(|_| ToolError::Unknown)?;
    match name {
        "create_project" => edit::audit_created(app, actor, project),
        "update_project" | "update_project_announcement" => {
            app.audit(actor, Activity::ProjectUpdated(project.0))
        }
        _ => {}
    }
    result["verified"] = true.into();
    result["operation_id"] = json!(op);
    Ok(result)
}
async fn apply(
    db: &mut PgConnection,
    actor: &Actor,
    name: &str,
    plan: &Plan,
) -> Result<(ProjectId, Value)> {
    let args = &plan.after;
    let p = match name {
        "create_project" => {
            let mut fields:edit::Fields=serde_json::from_value(json!({"title":args["title"],"description":args["description"].as_str().unwrap_or_default()})).map_err(|_|Problem::invalid())?;
            fields.validate().await?;
            edit::insert(db, actor, fields, None).await?
        }
        "update_project" => {
            let p = id(args)?;
            edit::patch_in(db, actor, p, args).await?;
            p
        }
        "set_project_completed" => {
            let p = id(args)?;
            edit::complete_in(
                db,
                p,
                args["completed"].as_bool().ok_or_else(Problem::invalid)?,
            )
            .await?;
            p
        }
        "update_project_announcement" => {
            let notice = serde_json::from_value(args.clone()).map_err(|_| Problem::invalid())?;
            let project = id(args)?;
            let result =
                announcement::replace_in(db, actor, project, &plan.before["announcement"], notice)
                    .await?;
            return Ok((project, result));
        }
        _ => return Err(Problem::denied()),
    };
    let mut result = snapshot(db, actor, p).await?;
    if name == "create_project" {
        // IDs are generated by initial_views. Return the actual rows from
        // this transaction so a follow-up action never has to guess a view.
        result["views"] = view_references(&fetch_views(db, &[p.0]).await?);
    }
    if args.get("description").is_none()
        && let Some(map) = result.as_object_mut()
    {
        map.remove("description");
    }
    Ok((p, result))
}

//! Task collaboration effects are planned under the same ordered project,
//! task, label and assignment locks as the interactive API. Each approved
//! operation is rebuilt in a fresh transaction. No stale membership grant
//! or guessed user, task or label ID can make an otherwise private link.
use super::*;
use crate::access::TaskEvent;
use crate::{
    Result,
    access::{AccountActor, SharedActor, Tx},
    query::stamp,
    tasks::{assignees, discussion, labels, relations},
};
use axum::extract::Path;
use sha2::{Digest, Sha256};
use sqlx::PgConnection;
pub(super) fn writes(name: &str) -> bool {
    matches!(
        name,
        "create_label"
            | "add_task_label"
            | "remove_task_label"
            | "add_comment"
            | "assign_task"
            | "unassign_task"
            | "relate_tasks"
            | "unrelate_tasks"
    )
}

pub(super) async fn comments(
    app: &Application,
    actor: &Actor,
    id: TaskId,
    q: Option<String>,
) -> Result<Value> {
    let mut list = discussion::list(
        State(app.clone()),
        SharedActor::Human(Actor(actor.0.clone())),
        Path(id),
        RawQuery(q),
    )
    .await?
    .0;
    for row in list["items"].as_array_mut().into_iter().flatten() {
        let author = read::pick(&row["author"], &["id", "name", "username"]);
        let mut item = read::pick(row, &["id", "created", "updated", "comment"]);
        read::reactions(&mut item, &row["reactions"], 16);
        *row = item;
        row["author"] = author;
    }
    Ok(list)
}

fn id(value: &Value, key: &str) -> Result<i64> {
    value[key]
        .as_i64()
        .filter(|n| *n > 0)
        .ok_or_else(Problem::invalid)
}
async fn task(db: &mut PgConnection, id: TaskId) -> Result<Value> {
    let (project, title, timestamp) = sqlx::query_as::<_, (i64, String, chrono::NaiveDateTime)>(
        "SELECT project_id,title,updated FROM tasks WHERE id=$1 AND deleted_at IS NULL",
    )
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or_else(Problem::no_task)?;
    Ok(json!({"id":id,"project_id":project,"title":title,"updated":stamp(Some(timestamp))}))
}
enum Edit {
    Label,
    Link(TaskId, i64, bool),
    Assign(TaskId, i64, bool),
    Post(TaskId, String),
    Relate(TaskId, TaskId, String, bool),
}
struct Prepared {
    tx: Tx,
    plan: Plan,
    edit: Edit,
}
fn compose(
    actor: &Actor,
    tx: Tx,
    edit: Edit,
    name: &str,
    project_ids: Vec<i64>,
    before: Value,
    after: Value,
) -> Prepared {
    let version = format!(
        "{:x}",
        Sha256::digest(json!([actor.id(), name, project_ids, before, after]).to_string())
    );
    Prepared {
        tx,
        edit,
        plan: Plan {
            version,
            project_ids,
            before,
            after,
            ..Default::default()
        },
    }
}
async fn locked(app: &Application, actor: &Actor, name: &str, args: &Value) -> Result<Prepared> {
    let mut after = args.clone();
    if name == "create_label" {
        let tx = app.0.auth.begin_authorized(&actor.0).await?;
        return Ok(compose(
            actor,
            tx,
            Edit::Label,
            name,
            vec![],
            Value::Null,
            after,
        ));
    }
    let a = TaskId(id(args, "id")?);
    if matches!(name, "relate_tasks" | "unrelate_tasks") {
        let b = TaskId(id(args, "other_task_id")?);
        let kind = args["relation_kind"]
            .as_str()
            .ok_or_else(Problem::invalid)?;
        let mut tx =
            relations::gate(app, &AccountActor::Human(Actor(actor.0.clone())), a, b).await?;
        let left = task(&mut tx, a).await?;
        let right = task(&mut tx, b).await?;
        let mut projects = vec![id(&left, "project_id")?, id(&right, "project_id")?];
        projects.dedup();
        let add = name == "relate_tasks";
        let existing:Option<i64>=sqlx::query_scalar("SELECT id FROM task_relations WHERE task_id=$1 AND other_task_id=$2 AND relation_kind=$3")
           .bind(a).bind(b).bind(kind).fetch_optional(&mut *tx).await?;
        if existing.is_some() == add {
            return Err(Problem::conflict());
        }
        let before = json!({"task":left,"other_task":right,"relation_id":existing});
        return Ok(compose(
            actor,
            tx,
            Edit::Relate(a, b, kind.into(), add),
            name,
            projects,
            before,
            after,
        ));
    }
    // Parse untrusted markup outside the transaction, before acquiring locks.
    let comment = if name == "add_comment" {
        let text = args["comment"].as_str().ok_or_else(Problem::invalid)?;
        Some(discussion::body(text.into()).await?)
    } else {
        None
    };
    let (mut tx, p) = mutations::begin_task(app, actor, a, None).await?;
    let mut before = json!({"task":task(&mut tx,a).await?});
    let edit = match name {
        "add_task_label" | "remove_task_label" => {
            let label = id(args, "label_id")?;
            let row = labels::permitted(&mut tx, actor, &[label])
                .await?
                .pop()
                .ok_or_else(Problem::denied)?;
            before["label"] = read::pick(&row, &["id", "title", "hex_color"]);
            let add = name == "add_task_label";
            let current: Option<i64> =
                sqlx::query_scalar("SELECT id FROM label_tasks WHERE task_id=$1 AND label_id=$2")
                    .bind(a)
                    .bind(label)
                    .fetch_optional(&mut *tx)
                    .await?;
            if current.is_some() == add {
                return Err(Problem::conflict());
            }
            before["link_id"] = json!(current);
            Edit::Link(a, label, add)
        }
        "assign_task" | "unassign_task" => {
            let user = id(args, "user_id")?;
            let add = name == "assign_task";
            let current: Option<i64> =
                sqlx::query_scalar("SELECT id FROM task_assignees WHERE task_id=$1 AND user_id=$2")
                    .bind(a)
                    .bind(user)
                    .fetch_optional(&mut *tx)
                    .await?;
            if current.is_some() == add {
                return Err(Problem::conflict());
            }
            if add {
                assignees::validate(&mut tx, p, &[user]).await?
            }
            let account: Option<String> =
                sqlx::query_scalar("SELECT username FROM users WHERE id=$1")
                    .bind(user)
                    .fetch_optional(&mut *tx)
                    .await?;
            before["username"] = json!(account);
            before["assignment_id"] = json!(current);
            Edit::Assign(a, user, add)
        }
        "add_comment" => {
            let text = comment.ok_or_else(Problem::invalid)?;
            let clean = discussion::current_body(app, &mut tx, a, text).await?;
            after["comment"] = clean.clone().into();
            Edit::Post(a, clean)
        }
        _ => return Err(Problem::denied()),
    };
    Ok(compose(actor, tx, edit, name, vec![p.0], before, after))
}
pub(super) async fn prepare(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
) -> Result<Plan> {
    let Prepared { tx, plan, .. } = locked(app, actor, name, args).await?;
    tx.rollback().await?;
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
    let Prepared { mut tx, plan, edit } =
        locked(app, actor, name, args).await.map_err(map_error)?;
    if plan != *approved || op.is_nil() {
        return Err(ToolError::Conflict);
    }
    let (mut result, events) = apply(&mut tx, actor, &plan, edit)
        .await
        .map_err(map_error)?;
    actor
        .0
        .revalidate(&mut tx)
        .await
        .map_err(|_| ToolError::Denied)?;
    tx.commit().await.map_err(|_| ToolError::Unknown)?;
    for event in events {
        app.audit(actor, event);
    }
    result["verified"] = true.into();
    result["operation_id"] = json!(op);
    Ok(result)
}
async fn apply(
    db: &mut PgConnection,
    actor: &Actor,
    plan: &Plan,
    edit: Edit,
) -> Result<(Value, Vec<TaskEvent>)> {
    let mut events = Vec::new();
    if matches!(edit, Edit::Label) {
        let row = labels::new_in(db, actor, &plan.after).await?;
        let mut label = read::pick(
            &row,
            &[
                "id",
                "title",
                "hex_color",
                "description",
                "created",
                "updated",
            ],
        );
        if row["created_by"].is_object() {
            label["created_by"] = read::pick(&row["created_by"], &["id", "name", "username"]);
        }
        return Ok((label, events));
    }
    let p = ProjectId(*plan.project_ids.first().ok_or_else(Problem::invalid)?);
    let mut result = plan.after.clone();
    result["project_id"] = p.0.into();
    result["task_id"] = plan.after["id"].clone();
    match edit {
        Edit::Link(task, label, true) => {
            let at = labels::attach_in(db, actor, task, label).await?;
            result["created"] = stamp(Some(at)).into();
            events.push(TaskEvent::Updated(task.0));
        }
        Edit::Link(task, label, false) => {
            labels::detach_in(db, task, label).await?;
            events.push(TaskEvent::Updated(task.0));
        }
        Edit::Assign(task, uid, add) => {
            events = if add {
                tasks::assign(db, p, task, actor, &[uid], false).await?
            } else {
                assignees::remove_in(db, task, uid).await?
            };
            if !events.is_empty() {
                events.push(TaskEvent::Updated(task.0));
            }
        }
        Edit::Post(task, body) => {
            let row = discussion::create_in(db, actor, p, task, &body).await?;
            // The .81 API uses id for the persisted comment, not its parent.
            // Keep both explicit IDs for agents following up a prior response.
            if let Some(comment) = row["id"].as_i64() {
                events.push(TaskEvent::CommentCreated {
                    task: task.0,
                    comment,
                });
            }
            result["comment_id"] = row["id"].clone();
            for key in ["id", "comment", "created", "updated"] {
                result[key] = row[key].clone();
            }
            result["author"] = read::pick(&row["author"], &["id", "name", "username"]);
        }
        Edit::Relate(a, b, kind, true) => {
            let row = relations::create_in(db, actor, a, b, &kind).await?;
            events.push(relations::change(a, b, &kind, true)?);
            result["relation_id"] = row["id"].clone();
            result["task_id"] = row["task_id"].clone();
            result["created"] = row["created"].clone();
            result["created_by"] = read::pick(&row["created_by"], &["id", "name", "username"]);
        }
        Edit::Relate(a, b, kind, false) => {
            relations::remove_in(db, a, b, &kind).await?;
            events.push(relations::change(a, b, &kind, false)?);
        }
        Edit::Label => return Err(Problem::invalid()),
    }
    result["success"] = true.into();
    Ok((result, events))
}

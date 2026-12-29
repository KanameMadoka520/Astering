use super::*;
use crate::access::AccountActor;
use crate::access::TaskEvent;
use crate::access::Tx;
use crate::object::NamedJson;
use axum::{
    http::StatusCode,
    routing::{delete, post},
};
use serde::Deserialize;

pub(super) fn routes() -> Router<Application> {
    Router::new()
        .route("/tasks/{task}/relations", post(create))
        .route("/tasks/{task}/relations/{kind}/{other}", delete(remove))
        .route("/tasks/{task}/read", put(mark_read))
}

pub(crate) fn inverse(kind: &str) -> Result<&'static str> {
    Ok(match kind {
        "subtask" => "parenttask",
        "parenttask" => "subtask",
        "related" => "related",
        "duplicateof" => "duplicates",
        "duplicates" => "duplicateof",
        "blocked" => "blocking",
        "blocking" => "blocked",
        "precedes" => "follows",
        "follows" => "precedes",
        "copiedfrom" => "copiedto",
        "copiedto" => "copiedfrom",
        _ => return Err(Problem::invalid()),
    })
}

/// Round-trip through the inverse table to use the exact validated static
/// label, never a body or URL captured from the caller.
pub(crate) fn change(a: TaskId, b: TaskId, kind: &str, added: bool) -> Result<TaskEvent> {
    let kind = inverse(inverse(kind)?)?;
    Ok(if added {
        TaskEvent::Related {
            task: a.0,
            other: b.0,
            kind,
        }
    } else {
        TaskEvent::Unrelated {
            task: a.0,
            other: b.0,
            kind,
        }
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edge {
    other_task_id: TaskId,
    relation_kind: String,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
    #[serde(rename = "task_id")]
    _task_id: Option<i64>,
    #[serde(rename = "created")]
    _created: Option<chrono::DateTime<chrono::Utc>>,
    #[serde(
        default,
        rename = "created_by",
        deserialize_with = "crate::object::optional"
    )]
    _created_by: Option<assignees::Member>,
}

async fn projects(
    db: &mut PgConnection,
    a: TaskId,
    b: TaskId,
    lock: bool,
) -> Result<Vec<(TaskId, ProjectId)>> {
    const PAIR: &str =
        "SELECT id,project_id FROM tasks WHERE id IN ($1,$2) AND deleted_at IS NULL ORDER BY id";
    let query = if lock {
        const_str::concat!(PAIR, " FOR UPDATE")
    } else {
        PAIR
    };
    let pairs = sqlx::query_as(query).bind(a).bind(b).fetch_all(db).await?;
    if pairs.len() != 2 {
        return Err(Problem::no_task());
    }
    Ok(pairs)
}

pub(crate) async fn gate(
    app: &Application,
    actor: &AccountActor,
    a: TaskId,
    b: TaskId,
) -> Result<Tx> {
    if a == b {
        return Err(Problem::Request(
            StatusCode::BAD_REQUEST,
            4010,
            "You cannot relate a task with itself",
        ));
    }
    let mut tx = actor.begin(app).await?;
    let pairs = projects(&mut tx, a, b, false).await?;
    let left = pairs[usize::from(a > b)].1;
    let right = pairs[usize::from(a < b)].1;
    for attempt in 0..2 {
        let acl = Access::load(&mut tx, actor).await?;
        if acl.permission(left)? < 1 {
            return Err(Problem::denied());
        }
        acl.permission(right)?;
        if attempt == 0 {
            let locked:Vec<(ProjectId,bool)>=sqlx::query_as(
                "SELECT id,is_archived AND id IN (SELECT ancestor_id FROM project_ancestors WHERE project_id=$1)
                 FROM projects WHERE id IN (SELECT ancestor_id FROM project_ancestors WHERE project_id IN ($1,$2))
                 ORDER BY id FOR UPDATE")
                .bind(left).bind(right).fetch_all(&mut *tx).await?;
            if ![left, right]
                .iter()
                .all(|id| locked.iter().any(|(locked, _)| id == locked))
            {
                return Err(Problem::conflict());
            }
            if locked.iter().any(|(_, archived)| *archived) {
                return Err(Problem::Request(
                    StatusCode::PRECONDITION_FAILED,
                    3008,
                    "This project is archived. Editing or creating new tasks is not possible.",
                ));
            }
            if pairs != projects(&mut tx, a, b, true).await? {
                return Err(Problem::conflict());
            }
            actor.revalidate(&mut tx).await?;
        }
    }
    Ok(tx)
}

// A share can only edit a pair in its one project. Use the same write
// transaction and live link verification as task edits. Account operations
// retain cross-project support with read access to the second endpoint.
async fn http_gate(
    app: &Application,
    actor: SharedActor,
    a: TaskId,
    b: TaskId,
) -> Result<(Tx, Box<dyn Subject>)> {
    if let SharedActor::Link(link) = &actor {
        let (pid, _) = link
            .current(&mut *app.0.pool.acquire().await?, false)
            .await?;
        let mut tx = app.write(&actor, ProjectId(pid)).await?;
        if a == b {
            return Err(Problem::Request(
                StatusCode::BAD_REQUEST,
                4010,
                "You cannot relate a task with itself",
            ));
        }
        let pair = projects(&mut tx, a, b, false).await?;
        if pair.iter().any(|(_, p)| p.0 != pid) {
            return Err(Problem::denied());
        }
        if pair != projects(&mut tx, a, b, true).await? {
            return Err(Problem::conflict());
        }
        return Ok((tx, Box::new(actor)));
    }
    let account = actor.require_account()?;
    let tx = gate(app, &account, a, b).await?;
    Ok((tx, Box::new(account)))
}

async fn create(
    State(app): State<Application>,
    actor: SharedActor,
    Path(a): Path<TaskId>,
    NamedJson(edge): NamedJson<Edge>,
) -> Result<(StatusCode, Json<Value>)> {
    let b = edge.other_task_id;
    let kind = edge.relation_kind;
    let (mut tx, actor) = http_gate(&app, actor, a, b).await?;
    let event = change(a, b, &kind, true)?;
    let data = create_in(&mut tx, actor.as_ref(), a, b, &kind).await?;
    tx.commit().await?;
    app.audit(actor.as_ref(), event);
    Ok((StatusCode::CREATED, app.envelope("TaskRelation", data)))
}

pub(crate) async fn create_in(
    db: &mut PgConnection,
    actor: &dyn Subject,
    a: TaskId,
    b: TaskId,
    kind: &str,
) -> Result<Value> {
    let back = inverse(kind)?;
    if sqlx::query_scalar::<_, bool>(
        "SELECT exists(SELECT 1 FROM task_relations WHERE
        (task_id=$1 AND other_task_id=$2 AND relation_kind=$3) OR
        (task_id=$2 AND other_task_id=$1 AND relation_kind=$4))",
    )
    .bind(a)
    .bind(b)
    .bind(kind)
    .bind(back)
    .fetch_one(&mut *db)
    .await?
    {
        return Err(Problem::Request(
            StatusCode::CONFLICT,
            4008,
            "The task relation already exists.",
        ));
    }
    if matches!(kind, "subtask" | "parenttask") {
        // Even disjoint pairs of endpoints can close a long path concurrently.
        // Serialize only graph traversal plus insert, after acquiring resource locks.
        sqlx::query("SELECT pg_advisory_xact_lock(270,4023)")
            .execute(&mut *db)
            .await?;
        let cycle:bool=sqlx::query_scalar("WITH RECURSIVE reach(id) AS (
            SELECT $2::bigint UNION SELECT other_task_id FROM task_relations r JOIN reach p ON p.id=r.task_id
            WHERE r.relation_kind=$3)
            SELECT EXISTS(SELECT 1 FROM reach WHERE id=$1)")
            .bind(a).bind(b).bind(kind).fetch_one(&mut *db).await?;
        if cycle {
            return Err(Problem::Request(
                StatusCode::CONFLICT,
                4023,
                "This task relation would create a cycle.",
            ));
        }
    }
    let r=sqlx::query(
        "WITH edges AS (INSERT INTO task_relations(task_id,other_task_id,relation_kind,created_by_id,created)
            VALUES($1,$2,$3,$5,clock_timestamp()),($2,$1,$4,$5,clock_timestamp())
            RETURNING id,task_id,created_by_id,created)
        SELECT e.created,coalesce(u.id,-s.id) AS author_id,
          coalesce(u.username,'link-share-'||s.id) username,
          CASE WHEN s.id IS NULL THEN u.name WHEN coalesce(s.name,'')='' THEN 'Link Share'
            ELSE s.name||' (Link Share)' END AS name,
          coalesce(u.created,s.created) AS author_created,coalesce(u.updated,s.updated) AS author_updated
        FROM edges e LEFT JOIN users u ON e.created_by_id=u.id
        LEFT JOIN link_shares s ON e.created_by_id<0 AND s.id=-e.created_by_id WHERE e.task_id=$1")
        .bind(a).bind(b).bind(kind).bind(back).bind(actor.id()).fetch_one(&mut *db).await?;
    let data = json!({"task_id":a,"other_task_id":b,"relation_kind":kind,
            "created":stamp(r.try_get("created")?), "created_by": user(&r)?});

    // .81's relation event invalidates the source task, not the related
    // project where the caller may have read access only.
    mutations::sync_task_activity(db, a).await?;
    Ok(data)
}
async fn remove(
    State(app): State<Application>,
    actor: SharedActor,
    Path((a, kind, b)): Path<(TaskId, String, TaskId)>,
) -> Result<StatusCode> {
    let (mut tx, actor) = http_gate(&app, actor, a, b).await?;
    let event = change(a, b, &kind, false)?;
    remove_in(&mut tx, a, b, &kind).await?;
    tx.commit().await?;
    app.audit(actor.as_ref(), event);
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn remove_in(
    db: &mut PgConnection,
    a: TaskId,
    b: TaskId,
    kind: &str,
) -> Result<()> {
    let back = inverse(kind)?;
    let ids:Vec<TaskId>=sqlx::query_scalar("DELETE FROM task_relations WHERE
            (task_id=$1 AND other_task_id=$2 AND relation_kind=$3) OR (task_id=$2 AND other_task_id=$1 AND relation_kind=$4)
            RETURNING task_id")
        .bind(a).bind(b).bind(kind).bind(back).fetch_all(&mut *db).await?;
    if !ids.contains(&a) {
        return Err(Problem::Request(
            StatusCode::NOT_FOUND,
            4009,
            "The task relation does not exist.",
        ));
    }

    mutations::sync_task_activity(db, a).await
}
async fn mark_read(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<TaskId>,
) -> Result<Json<Value>> {
    let mut tx = actor.begin(&app).await?;
    sqlx::query("DELETE FROM task_unread_statuses WHERE user_id=$1 AND task_id=$2")
        .bind(actor.id())
        .bind(id)
        .execute(&mut *tx)
        .await?;
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    Ok(app.envelope("TaskReadBodyBody", json!({"message":"success"})))
}
#[cfg(test)]
mod tests {
    #[test]
    fn relation_commands_reject_unrecognized_fields_and_positional_authors() {
        let mut edge = serde_json::json!({"task_id":5,"other_task_id":7,"relation_kind":"related",
            "created_by":{"id":8}});
        assert!(serde_json::from_value::<super::Edge>(edge.clone()).is_ok());
        edge["created_by"] = serde_json::json!([8]);
        assert!(serde_json::from_value::<super::Edge>(edge.clone()).is_err());
        edge["created_by"] = serde_json::Value::Null;
        edge["unknown"] = serde_json::Value::Bool(true);
        assert!(serde_json::from_value::<super::Edge>(edge).is_err());
    }

    #[test]
    fn inverse_round_trip() {
        for name in [
            "related",
            "blocking",
            "duplicates",
            "precedes",
            "parenttask",
            "copiedto",
        ] {
            assert_eq!(super::inverse(super::inverse(name).unwrap()).unwrap(), name);
        }
    }
}

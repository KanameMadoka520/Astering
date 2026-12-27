use super::*;
use crate::access::TaskEvent;
use crate::access::{SharedActor, Subject};
use axum::http::StatusCode;
use mutations::{begin_task, clean};
use serde::Deserialize;

pub(super) fn routes() -> Router<Application> {
    if !crate::features::comments() {
        return Router::new();
    }
    Router::new()
        .route("/tasks/{task}/comments", get(list).post(create))
        .route(
            "/tasks/{task}/comments/{commentid}",
            get(read).patch(patch).put(update).delete(remove),
        )
}
pub(super) fn missing() -> Problem {
    Problem::Request(
        StatusCode::NOT_FOUND,
        4015,
        "This task comment does not exist",
    )
}
const FIELDS: &str = "SELECT c.id,c.task_id,c.comment,c.created,c.updated,c.author_id,
        u.username,u.name,u.created author_created,u.updated author_updated FROM task_comments c
        LEFT JOIN users u ON u.id=c.author_id";
fn comment(r: &sqlx::postgres::PgRow) -> Result<Value> {
    let uid = r.try_get::<i64, _>("author_id")?;
    let author = if r.try_get::<Option<&str>, _>("username")?.is_some() {
        user(r)?
    } else if uid < 0 {
        json!({"id":uid,"username":"link-share","name":""})
    } else {
        Value::Null
    };
    Ok(
        json!({"id":r.try_get::<i64,_>("id")?,"comment":r.try_get::<String,_>("comment")?,
        "author":author,"created":stamp(r.try_get("created")?),"updated":stamp(r.try_get("updated")?),"reactions":null}),
    )
}
async fn add_reactions(db: &mut PgConnection, rows: &mut [Value]) -> Result<()> {
    let ids = rows
        .iter()
        .filter_map(|r| r["id"].as_i64())
        .collect::<Vec<_>>();
    let mut grouped = reactions::batch(db, reactions::Kind::Comment, &ids).await?;
    for row in rows {
        if let Some(map) = row["id"].as_i64().and_then(|id| grouped.remove(&id)) {
            row["reactions"] = map;
        }
    }
    Ok(())
}
// A comment grant alone must not reveal people who reacted. The same
// projection rule applies to comments nested in a task and the list API.
fn can_see_reactions(actor: &dyn Subject) -> bool {
    !matches!(actor.subject(),crate::access::SubjectRef::Key(key) if !key.allows("reactions","read_all"))
}
/// Keep the .81 first-page cap across all tasks in this projection.
pub(super) async fn expand(
    db: &mut PgConnection,
    tasks: &mut BTreeMap<i64, Value>,
    page: &Page,
    actor: &dyn Subject,
) -> Result<()> {
    let want_comments = crate::features::comments() && page.has("expand", "comments");
    let want_reactions = page.has("expand", "reactions");
    if (!want_comments && !want_reactions) || tasks.is_empty() {
        return Ok(());
    }
    let ids = tasks.keys().copied().collect::<Vec<_>>();
    if want_reactions {
        for (id, map) in reactions::batch(db, reactions::Kind::Task, &ids).await? {
            if let Some(task) = tasks.get_mut(&id) {
                task["reactions"] = map;
            }
        }
    }
    if want_comments {
        let rows = sqlx::query(&format!(
            "{FIELDS} WHERE c.task_id=ANY($1) ORDER BY c.created,c.id LIMIT 50"
        ))
        .bind(&ids)
        .fetch_all(&mut *db)
        .await?;
        let mut comments = rows.iter().map(comment).collect::<Result<Vec<_>>>()?;
        if can_see_reactions(actor) {
            add_reactions(db, &mut comments).await?;
        }
        for (row, value) in rows.iter().zip(comments) {
            if let Some(task) = tasks.get_mut(&row.try_get::<i64, _>("task_id")?) {
                append(task, "comments", value);
            }
        }
    }
    Ok(())
}
async fn one(db: &mut PgConnection, id: TaskId, cid: i64) -> Result<Value> {
    let row = sqlx::query(&format!("{FIELDS} WHERE c.task_id=$1 AND c.id=$2"))
        .bind(id)
        .bind(cid)
        .fetch_optional(&mut *db)
        .await?
        .ok_or_else(missing)?;
    // .81 single-comment responses omit reactions, list endpoints include them.
    comment(&row)
}
async fn read(
    State(app): State<Application>,
    actor: SharedActor,
    Path((id, cid)): Path<(TaskId, i64)>,
    headers: axum::http::HeaderMap,
) -> Result<Response> {
    let (mut tx, scope) = app.snapshot(&actor).await?;
    let permission = scope.read_one(project_id(&mut tx, id).await?)?;
    let mut item = one(&mut tx, id, cid).await?;
    item["max_permission"] = permission.into();
    tx.commit().await?;
    crate::query::conditional(&headers, app.envelope("TaskCommentReadBody", item))
}
pub(crate) async fn list(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<TaskId>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let direction = match page.get("order_by") {
        "" | "asc" => "ASC",
        "desc" => "DESC",
        _ => return Err(Problem::invalid()),
    };
    let text = page.get("q");
    if text.contains('\0') {
        return Err(Problem::invalid());
    }
    let (mut tx, scope) = app.snapshot(&actor).await?;
    scope.permission(project_id(&mut tx, id).await?)?;
    let cond = "WHERE c.task_id=$1 AND ($2='' OR position(lower($2) in lower(c.comment))>0)";
    let total =
        sqlx::query_scalar::<_, i64>(&format!("SELECT count(*) FROM task_comments c {cond}"))
            .bind(id)
            .bind(text)
            .fetch_one(&mut *tx)
            .await?;
    let mut items = sqlx::query(&format!(
        "{FIELDS} {cond} ORDER BY c.created {direction},c.id {direction} LIMIT $3 OFFSET $4"
    ))
    .bind(id)
    .bind(text)
    .bind(page.size)
    .bind(page.offset)
    .fetch_all(&mut *tx)
    .await?
    .iter()
    .map(comment)
    .collect::<Result<Vec<_>>>()?;
    if can_see_reactions(&actor) {
        add_reactions(&mut tx, &mut items).await?;
    }
    tx.commit().await?;
    Ok(page.response(&app, "PaginatedTaskComment", items, total))
}

#[derive(Deserialize)]
struct Edit {
    comment: String,
}
pub(crate) async fn body(text: String) -> Result<String> {
    let result = clean(text).await?;
    if result.trim().is_empty() {
        return Err(Problem::invalid());
    }
    Ok(result)
}
async fn create(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<TaskId>,
    crate::markup::Payload(input): crate::markup::Payload<Edit>,
) -> Result<(StatusCode, Json<Value>)> {
    let text = body(input.comment).await?;
    let (mut tx, p) = begin_task(&app, &actor, id, None).await?;
    let row = create_in(&mut tx, &actor, p, id, &text).await?;
    tx.commit().await?;
    if let Some(comment) = row["id"].as_i64() {
        app.audit(
            &actor,
            TaskEvent::CommentCreated {
                task: id.0,
                comment,
            },
        );
    }
    Ok((StatusCode::CREATED, Json(row)))
}

pub(crate) async fn create_in(
    db: &mut PgConnection,
    actor: &dyn Subject,
    p: ProjectId,
    id: TaskId,
    text: &str,
) -> Result<Value> {
    let cid = sqlx::query_scalar(
        "INSERT INTO task_comments(task_id,author_id,comment,created,updated)
                  VALUES($1,$2,$3,now(),now()) RETURNING id",
    )
    .bind(id)
    .bind(actor.id())
    .bind(text)
    .fetch_one(&mut *db)
    .await?;
    crate::notifications::events::comment(db, actor, p, id, cid, text, false).await?;
    one(db, id, cid).await
}
async fn own(db: &mut PgConnection, actor: &SharedActor, id: TaskId, cid: i64) -> Result<String> {
    let (uid, text) = sqlx::query_as::<_, (i64, String)>(
        "SELECT author_id,comment FROM task_comments WHERE id=$1 AND task_id=$2 FOR UPDATE",
    )
    .bind(cid)
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or_else(missing)?;
    if uid != actor.id() {
        return Err(Problem::denied());
    }
    Ok(text)
}
enum Change {
    Replace(Edit),
    Patch(Value),
}
async fn save(
    app: Application,
    actor: SharedActor,
    (id, cid): (TaskId, i64),
    input: Change,
) -> Result<Json<Value>> {
    let (mut tx, p) = begin_task(&app, &actor, id, None).await?;
    let old = own(&mut tx, &actor, id, cid).await?;
    let edit = match input {
        Change::Replace(value) => value,
        Change::Patch(ops) => {
            serde_json::from_value(crate::partial::scalar(json!({"comment":old}), ops)?)
                .map_err(|_| Problem::invalid())?
        }
    };
    let text = body(edit.comment).await?;
    let updated = sqlx::query_scalar::<_, chrono::NaiveDateTime>(
        "UPDATE task_comments SET comment=$1,updated=clock_timestamp()
         WHERE id=$2 AND task_id=$3 AND author_id=$4 RETURNING updated",
    )
    .bind(&text)
    .bind(cid)
    .bind(id)
    .bind(actor.id())
    .fetch_one(&mut *tx)
    .await?;
    crate::notifications::events::comment(&mut tx, &actor, p, id, cid, &text, true).await?;
    tx.commit().await?;
    app.audit(
        &actor,
        TaskEvent::CommentUpdated {
            task: id.0,
            comment: cid,
        },
    );
    Ok(Json(
        json!({"id":cid,"comment":text,"author":null,"reactions":null,"created":stamp(None),"updated":stamp(Some(updated))}),
    ))
}
async fn update(
    State(app): State<Application>,
    actor: SharedActor,
    Path(keys): Path<(TaskId, i64)>,
    crate::markup::Payload(input): crate::markup::Payload<Edit>,
) -> Result<Json<Value>> {
    save(app, actor, keys, Change::Replace(input)).await
}
async fn patch(
    State(app): State<Application>,
    actor: SharedActor,
    Path(keys): Path<(TaskId, i64)>,
    crate::markup::Patch(ops): crate::markup::Patch,
) -> Result<Json<Value>> {
    save(app, actor, keys, Change::Patch(ops)).await
}
async fn remove(
    State(app): State<Application>,
    actor: SharedActor,
    Path((id, cid)): Path<(TaskId, i64)>,
) -> Result<StatusCode> {
    let (mut tx, _) = begin_task(&app, &actor, id, None).await?;
    own(&mut tx, &actor, id, cid).await?;
    sqlx::query("DELETE FROM reactions WHERE entity_id=$1 AND entity_kind=1")
        .bind(cid)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM task_comments WHERE id=$1 AND task_id=$2 AND author_id=$3")
        .bind(cid)
        .bind(id)
        .bind(actor.id())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    app.audit(
        &actor,
        TaskEvent::CommentDeleted {
            task: id.0,
            comment: cid,
        },
    );
    Ok(StatusCode::NO_CONTENT)
}

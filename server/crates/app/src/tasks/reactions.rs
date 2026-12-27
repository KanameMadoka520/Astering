//! Reaction targets are typed by the registered route. For comments, always
//! resolve the owning task on the server and check it again after row locks.
use super::*;

use axum::{Extension, http::StatusCode, routing::post};
use serde::Deserialize;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Kind {
    Task = 0,
    Comment = 1,
}

pub(super) fn routes() -> Router<Application> {
    let mut routes = Router::new();
    for (kind, path) in [
        (Kind::Task, "/tasks/{task}/reactions"),
        (Kind::Comment, "/comments/{comment}/reactions"),
    ] {
        if kind == Kind::Comment && !crate::features::comments() {
            continue;
        }
        routes = routes.merge(
            Router::new()
                .route(path, get(read).post(create))
                .route(&format!("{path}/delete"), post(remove))
                .layer(Extension(kind)),
        );
    }
    routes
}

async fn task(db: &mut PgConnection, kind: Kind, id: i64) -> Result<TaskId> {
    match kind {
        Kind::Task => Ok(TaskId(id)),
        Kind::Comment => sqlx::query_scalar("SELECT task_id FROM task_comments WHERE id=$1")
            .bind(id)
            .fetch_optional(db)
            .await?
            .ok_or_else(discussion::missing),
    }
}
/// IDs have already passed the containing task projection's ACL.
pub(super) async fn batch(
    db: &mut PgConnection,
    kind: Kind,
    ids: &[i64],
) -> Result<BTreeMap<i64, Value>> {
    let mut result: BTreeMap<i64, Value> = BTreeMap::new();
    if ids.is_empty() {
        return Ok(result);
    }
    let rows = sqlx::query(
        "SELECT r.entity_id,r.value,u.id author_id,u.username,u.name,
           u.created author_created,u.updated author_updated FROM reactions r
           JOIN users u ON u.id=r.user_id WHERE r.entity_kind=$1 AND r.entity_id=ANY($2)
           ORDER BY r.entity_id,r.created,r.id",
    )
    .bind(kind as i64)
    .bind(ids)
    .fetch_all(db)
    .await?;
    for r in rows {
        let users = result
            .entry(r.try_get("entity_id")?)
            .or_insert_with(|| json!({}));
        append(users, r.try_get::<&str, _>("value")?, user(&r)?);
    }
    Ok(result)
}
async fn read(
    State(app): State<Application>,
    actor: SharedActor,
    Extension(kind): Extension<Kind>,
    Path(id): Path<i64>,
) -> Result<Json<Value>> {
    let (mut tx, scope) = app.snapshot(&actor).await?;
    let owner = task(&mut tx, kind, id).await?;
    scope.permission(project_id(&mut tx, owner).await?)?;
    let mut rows = batch(&mut tx, kind, &[id]).await?;
    tx.commit().await?;
    Ok(Json(rows.remove(&id).unwrap_or_else(|| json!({}))))
}
#[derive(Deserialize)]
struct Reaction {
    value: String,
}
async fn change(
    app: Application,
    actor: SharedActor,
    kind: Kind,
    id: i64,
    value: &str,
    add: bool,
) -> Result<Option<chrono::NaiveDateTime>> {
    let actor = actor.require_account()?;
    if value.is_empty() || value.contains('\0') || value.chars().count() > 20 {
        return Err(Problem::invalid());
    }
    let target = task(&mut *app.0.pool.acquire().await?, kind, id).await?;
    let (mut tx, _) = mutations::begin_task(&app, &actor, target, None).await?;
    if task(&mut tx, kind, id).await? != target {
        return Err(Problem::conflict());
    }
    let mut at = None;
    if add {
        at=sqlx::query_scalar("INSERT INTO reactions(user_id,entity_id,entity_kind,value,created)
            SELECT $1,$2,$3,$4,clock_timestamp()
            WHERE NOT EXISTS(SELECT 1 FROM reactions WHERE user_id=$1 AND entity_id=$2 AND entity_kind=$3 AND value=$4)
            RETURNING created")
            .bind(actor.id()).bind(id).bind(kind as i64).bind(value).fetch_optional(&mut *tx).await?;
    } else {
        sqlx::query("DELETE FROM reactions WHERE user_id=$1 AND entity_id=$2 AND entity_kind=$3 AND value=$4")
            .bind(actor.id()).bind(id).bind(kind as i64).bind(value).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(at)
}
async fn create(
    State(app): State<Application>,
    actor: SharedActor,
    Extension(kind): Extension<Kind>,
    Path(id): Path<i64>,
    Json(input): Json<Reaction>,
) -> Result<(StatusCode, Json<Value>)> {
    let at = change(app, actor, kind, id, &input.value, true).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"value":input.value,"user":null,"created":stamp(at)})),
    ))
}
async fn remove(
    State(app): State<Application>,
    actor: SharedActor,
    Extension(kind): Extension<Kind>,
    Path(id): Path<i64>,
    Json(input): Json<Reaction>,
) -> Result<StatusCode> {
    change(app, actor, kind, id, &input.value, false).await?;
    Ok(StatusCode::OK)
}

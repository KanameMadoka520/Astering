//! Only a label creator (or their bot's owner) may edit it. Reading also
//! follows .81's one-hop bot family or a visible live task using the label.
//! This does not grant any access to a relative's projects or other data.
use super::*;
use crate::access::AccountActor;
use crate::access::TaskEvent;
use crate::object::Object;
use crate::{
    mutations::{begin_task, clean, color_valid},
    query::conditional,
};
use axum::{
    http::{HeaderMap, StatusCode},
    routing::{delete, put},
};
use serde::Deserialize;
use sqlx::postgres::PgRow;
use std::collections::BTreeSet;

pub(super) fn routes() -> Router<Application> {
    Router::new()
        .route("/labels", get(list).post(create))
        .route(
            "/labels/{label}",
            get(read_label).put(update).patch(patch).delete(remove),
        )
        .route("/tasks/{task}/labels", get(task_list).post(attach))
        .route("/tasks/{task}/labels/{label}", delete(detach))
        .route("/tasks/{task}/labels/bulk", put(replace))
}
fn missing() -> Problem {
    Problem::Request(StatusCode::NOT_FOUND, 8002, "This label does not exist.")
}
const FIELDS: &str =
    "l.id,l.title,coalesce(l.description,'') description,coalesce(l.hex_color,'') hex_color,
    l.created,l.updated,l.created_by_id,u.id author_id,u.username,u.name,u.created author_created,
    u.updated author_updated,coalesce(u.bot_owner_id,0) bot_owner_id";
// Shared by single reads, counts, pages and attachment validation. Resolve
// the authenticated account once in the same DB snapshot. Exclude zero
// owners explicitly; zero is shared by independent human accounts.
const VISIBLE: &str = " FROM labels l LEFT JOIN users u ON l.created_by_id=u.id WHERE
    (($1::bigint>0 AND (l.created_by_id=$1 OR u.bot_owner_id=$1 OR l.created_by_id IN (
        SELECT peer.id FROM users actor JOIN users peer ON
          (peer.id=actor.bot_owner_id OR peer.bot_owner_id=actor.bot_owner_id)
        WHERE actor.id=$1 AND actor.bot_owner_id>0
    ))) OR EXISTS(
        SELECT 1 FROM label_tasks lt JOIN tasks t ON t.id=lt.task_id WHERE lt.label_id=l.id
        AND t.project_id=ANY($2) AND t.deleted_at IS NULL))";

fn owned(r: &PgRow, uid: i64) -> Result<bool> {
    Ok(uid > 0
        && (r.try_get::<i64, _>("created_by_id")? == uid
            || r.try_get::<i64, _>("bot_owner_id")? == uid))
}
fn project(r: &PgRow) -> Result<Value> {
    let author = if r.try_get::<Option<i64>, _>("author_id")?.is_some() {
        let mut creator = user(r)?;
        let owner = r.try_get::<i64, _>("bot_owner_id")?;
        if owner > 0 {
            creator["bot_owner_id"] = owner.into();
        }
        creator
    } else {
        Value::Null
    };
    Ok(
        json!({"id":r.try_get::<i64,_>("id")?,"title":r.try_get::<String,_>("title")?,
    "hex_color":r.try_get::<String,_>("hex_color")?,"description":r.try_get::<String,_>("description")?,
    "created":stamp(r.try_get("created")?),"updated":stamp(r.try_get("updated")?),"created_by":author}),
    )
}
async fn one(db: &mut PgConnection, actor: &dyn Subject, id: i64, write: bool) -> Result<Value> {
    const BY_ID: &str = const_str::concat!(
        "SELECT ",
        FIELDS,
        " FROM labels l LEFT JOIN users u ON l.created_by_id=u.id WHERE l.id=$1"
    );
    let row = sqlx::query(if write {
        const_str::concat!(BY_ID, " FOR UPDATE OF l")
    } else {
        BY_ID
    })
    .bind(id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(missing)?;
    if !owned(&row, actor.id())? {
        return Err(Problem::denied());
    }
    project(&row)
}
async fn read_label(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<i64>,
    headers: HeaderMap,
) -> Result<Response> {
    let (mut tx, acl) = app.snapshot(&actor).await?;
    let row = sqlx::query(const_str::concat!(
        "SELECT ",
        FIELDS,
        " ",
        VISIBLE,
        " AND l.id=$3"
    ))
    .bind(actor.id())
    .bind(acl.ids())
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(Problem::read_denied)?;
    let mut doc = project(&row)?;
    doc["max_permission"] = if owned(&row, actor.id())? { 2 } else { 0 }.into();
    tx.commit().await?;
    conditional(&headers, app.envelope("LabelReadBody", doc))
}
pub(crate) async fn list(
    State(app): State<Application>,
    actor: SharedActor,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    listing_labels(app, actor, q, None).await
}
async fn task_list(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<TaskId>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    listing_labels(app, actor, q, Some(id)).await
}
async fn listing_labels(
    app: Application,
    actor: SharedActor,
    q: Option<String>,
    id: Option<TaskId>,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let (mut tx, acl) = app.snapshot(&actor).await?;
    if let Some(task) = id {
        acl.permission(project_id(&mut tx, task).await?)
            .map_err(|_| {
                Problem::Request(
                    axum::http::StatusCode::FORBIDDEN,
                    4005,
                    "You don't have the permission to see this task.",
                )
            })?;
    }
    let q = page.get("q").trim();
    let ids: Vec<i64> = q.split(',').filter_map(|s| s.trim().parse().ok()).collect();
    const MATCHES:&str=const_str::concat!(VISIBLE, " AND ($3::bigint IS NULL OR EXISTS (SELECT FROM label_tasks x WHERE x.label_id=l.id AND x.task_id=$3))
        AND (CASE WHEN cardinality($4::bigint[])>0 THEN l.id=ANY($4) ELSE
             ($5='' OR position(lower($5) in lower(l.title))>0 OR position(lower($5) in lower(l.description))>0) END)");
    let visible = acl.ids();
    let total = sqlx::query_scalar(const_str::concat!("SELECT count(*) ", MATCHES))
        .bind(actor.id())
        .bind(&visible)
        .bind(id)
        .bind(&ids)
        .bind(q)
        .fetch_one(&mut *tx)
        .await?;
    let rows = sqlx::query(const_str::concat!(
        "SELECT ",
        FIELDS,
        " ",
        MATCHES,
        " ORDER BY l.id LIMIT $6 OFFSET $7"
    ))
    .bind(actor.id())
    .bind(visible)
    .bind(id)
    .bind(ids)
    .bind(q)
    .bind(page.size)
    .bind(page.offset)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(page.response(
        &app,
        "PaginatedLabelWithTaskID",
        rows.iter().map(project).collect::<Result<Vec<_>>>()?,
        total,
    ))
}
#[derive(Default, Deserialize)]
#[serde(default)]
struct Fields {
    title: String,
    description: String,
    hex_color: String,
}
impl Fields {
    async fn validate(&mut self) -> Result<()> {
        if let Some(hex) = self.hex_color.strip_prefix('#') {
            self.hex_color = hex.to_owned()
        }
        if self.title.trim().is_empty()
            || self.title.contains('\0')
            || self.title.chars().count() > 250
            || !color_valid(&self.hex_color)
        {
            return Err(Problem::invalid());
        }
        self.description = clean(std::mem::take(&mut self.description)).await?;
        Ok(())
    }
}
async fn create(
    State(app): State<Application>,
    actor: SharedActor,
    crate::markup::Payload(mut f): crate::markup::Payload<Fields>,
) -> Result<(StatusCode, Json<Value>)> {
    let actor = actor.require_account()?;
    f.validate().await?;
    let mut tx = actor.begin(&app).await?;
    let item = insert(&mut tx, &actor, f).await?;
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, app.envelope("Label", item)))
}

async fn insert(db: &mut PgConnection, actor: &dyn Subject, f: Fields) -> Result<Value> {
    let id = sqlx::query_scalar(
        "INSERT INTO labels(title,description,hex_color,created_by_id,created,updated)
        VALUES($1,$2,$3,$4,now(),now()) RETURNING id",
    )
    .bind(f.title)
    .bind(f.description)
    .bind(f.hex_color)
    .bind(actor.id())
    .fetch_one(&mut *db)
    .await?;
    one(db, actor, id, false).await
}
pub(crate) async fn new_in(
    db: &mut PgConnection,
    actor: &dyn Subject,
    args: &Value,
) -> Result<Value> {
    let mut fields: Fields =
        serde_json::from_value(args.clone()).map_err(|_| Problem::invalid())?;
    fields.validate().await?;
    insert(db, actor, fields).await
}
async fn patch(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<i64>,
    crate::markup::Patch(ops): crate::markup::Patch,
) -> Result<Json<Value>> {
    save(app, actor.require_account()?, id, None, ops).await
}
async fn update(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<i64>,
    crate::markup::Payload(f): crate::markup::Payload<Fields>,
) -> Result<Json<Value>> {
    save(app, actor.require_account()?, id, Some(f), Value::Null).await
}
async fn save(
    app: Application,
    actor: AccountActor,
    id: i64,
    fields: Option<Fields>,
    ops: Value,
) -> Result<Json<Value>> {
    let mut tx = actor.begin(&app).await?;
    let old = one(&mut tx, &actor, id, true).await?;
    let mut f = match fields {
        Some(f) => f,
        None => {
            let input = json!({"title":old["title"],"description":old["description"],"hex_color":old["hex_color"]});
            serde_json::from_value(crate::partial::scalar(input, ops)?)
                .map_err(|_| Problem::invalid())?
        }
    };
    f.validate().await?;
    sqlx::query("UPDATE labels SET title=$2,description=$3,hex_color=$4,updated=clock_timestamp() WHERE id=$1")
        .bind(id).bind(f.title).bind(f.description).bind(f.hex_color).execute(&mut *tx).await?;
    let item = one(&mut tx, &actor, id, false).await?;
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    Ok(app.envelope("Label", item))
}
async fn remove(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<i64>,
) -> Result<StatusCode> {
    let actor = actor.require_account()?;
    let mut tx = actor.begin(&app).await?;
    one(&mut tx, &actor, id, true).await?;
    sqlx::query(
        "WITH gone AS (DELETE FROM label_tasks WHERE label_id=$1) DELETE FROM labels WHERE id=$1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn permitted(
    db: &mut PgConnection,
    actor: &dyn Subject,
    ids: &[i64],
) -> Result<Vec<Value>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let locked: Vec<i64> =
        sqlx::query_scalar("SELECT id FROM labels WHERE id=ANY($1) ORDER BY id FOR SHARE")
            .bind(ids)
            .fetch_all(&mut *db)
            .await?;
    if locked.len() != ids.len() {
        return Err(missing());
    }
    let visible = Access::load(db, actor).await?;
    let rows = sqlx::query(const_str::concat!(
        "SELECT ",
        FIELDS,
        " ",
        VISIBLE,
        " AND l.id=ANY($3) ORDER BY l.id"
    ))
    .bind(actor.id())
    .bind(visible.ids())
    .bind(ids)
    .fetch_all(db)
    .await?;
    if rows.len() != ids.len() {
        return Err(Problem::Request(
            StatusCode::FORBIDDEN,
            8003,
            "You don't have access to this label.",
        ));
    }
    rows.iter().map(project).collect()
}
#[derive(Deserialize)]
struct Connect {
    label_id: i64,
}
async fn attach(
    State(app): State<Application>,
    actor: SharedActor,
    Path(task): Path<TaskId>,
    Json(Object(req)): Json<Object<Connect>>,
) -> Result<(StatusCode, Json<Value>)> {
    let (mut tx, _) = begin_task(&app, &actor, task, None).await?;
    let time = attach_in(&mut tx, &actor, task, req.label_id).await?;
    tx.commit().await?;
    app.audit(&actor, TaskEvent::Updated(task.0));
    Ok((
        StatusCode::CREATED,
        app.envelope(
            "LabelTask",
            json!({"label_id":req.label_id,"created":stamp(Some(time))}),
        ),
    ))
}

pub(crate) async fn attach_in(
    db: &mut PgConnection,
    actor: &dyn Subject,
    task: TaskId,
    id: i64,
) -> Result<chrono::NaiveDateTime> {
    permitted(db, actor, &[id]).await?;
    let time=sqlx::query_scalar("INSERT INTO label_tasks(task_id,label_id,created)
        SELECT $1,$2,now() WHERE NOT EXISTS(SELECT FROM label_tasks WHERE task_id=$1 AND label_id=$2) RETURNING created")
        .bind(task).bind(id).fetch_optional(&mut *db).await?
        .ok_or(Problem::Request(StatusCode::BAD_REQUEST,8001,"This label already exists on the task."))?;
    mutations::sync_task_links(db, task).await?;
    Ok(time)
}
async fn detach(
    State(app): State<Application>,
    actor: SharedActor,
    Path((task, id)): Path<(TaskId, i64)>,
) -> Result<StatusCode> {
    let (mut tx, _) = begin_task(&app, &actor, task, None).await?;
    detach_in(&mut tx, task, id).await?;
    tx.commit().await?;
    app.audit(&actor, TaskEvent::Updated(task.0));
    Ok(StatusCode::NO_CONTENT)
}
pub(crate) async fn detach_in(db: &mut PgConnection, task: TaskId, id: i64) -> Result<()> {
    let result = sqlx::query("DELETE FROM label_tasks WHERE task_id=$1 AND label_id=$2")
        .bind(task)
        .bind(id)
        .execute(&mut *db)
        .await?;
    if result.rows_affected() == 0 {
        return Err(Problem::denied());
    }
    mutations::sync_task_links(db, task).await
}
#[derive(Deserialize)]
struct LabelId {
    id: i64,
}
#[derive(Deserialize)]
struct Set {
    #[serde(default, deserialize_with = "crate::object::optional_array")]
    labels: Option<Vec<LabelId>>,
}
async fn replace(
    State(app): State<Application>,
    actor: SharedActor,
    Path(task): Path<TaskId>,
    Json(Object(req)): Json<Object<Set>>,
) -> Result<Json<Value>> {
    let ids = req
        .labels
        .ok_or_else(Problem::invalid)?
        .into_iter()
        .map(|l| l.id)
        .collect::<BTreeSet<i64>>()
        .into_iter()
        .collect::<Vec<_>>();
    let (mut tx, _) = begin_task(&app, &actor, task, None).await?;
    let labels = permitted(&mut tx, &actor, &ids).await?;
    sqlx::query(
        "WITH gone AS (DELETE FROM label_tasks WHERE task_id=$1 AND NOT label_id=ANY($2))
        INSERT INTO label_tasks(task_id,label_id,created)
        SELECT $1,n,now() FROM unnest($2::bigint[]) AS ids(n)
        WHERE NOT EXISTS(SELECT FROM label_tasks WHERE task_id=$1 AND label_id=n)",
    )
    .bind(task)
    .bind(ids)
    .execute(&mut *tx)
    .await?;
    mutations::sync_task_links(&mut tx, task).await?;
    tx.commit().await?;
    app.audit(&actor, TaskEvent::Updated(task.0));
    Ok(app.envelope("LabelTaskBulk", json!({"labels":labels})))
}

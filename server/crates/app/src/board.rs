use crate::object::NamedJson;
use crate::{
    Application, Problem, Result,
    access::{BucketId, ProjectId, SharedActor, Subject, ViewId},
    mutations,
    query::{Page, stamp},
    tasks,
};
use axum::{
    Json, Router,
    extract::{Path, RawQuery, State},
    http::StatusCode,
    routing::{get, put},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};

mod projection;
pub(crate) mod saved;
pub(crate) use projection::apply as apply_filter;
pub(crate) use projection::{inspect, legacy_groups};
pub fn routes() -> Router<Application> {
    Router::new()
        .route(
            "/projects/{project}/views/{view}/buckets",
            get(list::<SharedActor>).post(create),
        )
        .route(
            "/projects/{project}/views/{view}/buckets/tasks",
            get(projection::cards),
        )
        .route(
            "/projects/{project}/views/{view}/buckets/{bucket}",
            put(update).delete(remove),
        )
        .route(
            "/projects/{project}/views/{view}/buckets/{bucket}/tasks",
            put(mutations::move_card),
        )
}

#[derive(sqlx::FromRow)]
pub struct LaneView {
    pub id: ViewId,
    pub default_id: BucketId,
    pub done_id: BucketId,
}
async fn lane_view(
    db: &mut PgConnection,
    p: ProjectId,
    v: ViewId,
    manual: bool,
) -> Result<LaneView> {
    let row = sqlx::query(
        "SELECT id,view_kind,bucket_configuration_mode,coalesce(default_bucket_id,0) default_id,
        coalesce(done_bucket_id,0) done_id FROM project_views WHERE id=$1 AND project_id=$2",
    )
    .bind(v)
    .bind(p)
    .fetch_optional(db)
    .await?
    .ok_or_else(Problem::no_view)?;
    if manual
        && (row.try_get::<i32, _>("view_kind")? != 3
            || row.try_get::<Option<i32>, _>("bucket_configuration_mode")? != Some(1))
    {
        return Err(Problem::unsupported());
    }
    Ok(sqlx::FromRow::from_row(&row)?)
}

pub async fn manual(db: &mut PgConnection, p: ProjectId, v: ViewId) -> Result<LaneView> {
    lane_view(db, p, v, true).await
}

pub(crate) async fn buckets(db: &mut PgConnection, p: ProjectId, v: ViewId) -> Result<Vec<Value>> {
    sqlx::query(r#"SELECT b.*,COALESCE(u.id,-s.id) author_id,COALESCE(u.username,'link-share-'||s.id) username,
       CASE WHEN s.id IS NULL THEN u.name WHEN COALESCE(s.name,'')='' THEN 'Link Share' ELSE s.name||' (Link Share)' END AS name,
       COALESCE(u.created,s.created) AS author_created,COALESCE(u.updated,s.updated) AS author_updated,
       coalesce(c.amount,0) AS count FROM buckets b LEFT JOIN users u ON u.id=b.created_by_id
       LEFT JOIN link_shares s ON b.created_by_id<0 AND s.id=-b.created_by_id AND s.project_id=$1
       LEFT JOIN (SELECT tb.bucket_id,count(*) amount FROM task_buckets tb
           JOIN tasks t ON t.id=tb.task_id AND t.project_id=$1 AND t.deleted_at IS NULL
           WHERE tb.project_view_id=$2 GROUP BY tb.bucket_id) c ON c.bucket_id=b.id
       WHERE b.project_view_id=$2 ORDER BY b.position,b.id"#)
       .bind(p).bind(v).fetch_all(db).await?.iter()
       .map(|r|Ok(json!({
         "id":r.try_get::<i64,_>("id")?,"title":r.try_get::<String,_>("title")?,"project_view_id":v,
         "position":r.try_get::<Option<f64>,_>("position")?.unwrap_or_default(),
         "count":r.try_get::<i64,_>("count")?,"limit":r.try_get::<Option<i64>,_>("limit")?.unwrap_or_default(),
         "created":stamp(r.try_get("created")?),"updated":stamp(r.try_get("updated")?),
         "created_by":if r.try_get::<Option<i64>,_>("author_id")?.is_some(){tasks::user(r)?}else{Value::Null}
       }))).collect()
}
pub async fn bucket(db: &mut PgConnection, p: ProjectId, v: ViewId, b: BucketId) -> Result<Value> {
    buckets(db, p, v)
        .await?
        .into_iter()
        .find(|r| r["id"] == b.0)
        .ok_or_else(Problem::no_bucket)
}

pub(crate) async fn list<S: Subject>(
    State(app): State<Application>,
    actor: S,
    Path((p, v)): Path<(ProjectId, ViewId)>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    if p.0 <= -1 {
        let (_, lanes) =
            projection::inspect(&app, &actor, p, v, Page::parse(None, 1)?, None).await?;
        let total = lanes.len() as i64;
        let items = lanes
            .into_iter()
            .skip(page.offset as usize)
            .take(page.size as usize)
            .collect();
        return Ok(page.response(&app, "PaginatedBucket", items, total));
    }
    let (mut tx, scope) = app.snapshot(&actor).await?;
    scope.permission(p)?;
    lane_view(&mut tx, p, v, false).await?;
    let items = buckets(&mut tx, p, v).await?;
    tx.commit().await?;
    let total = items.len() as i64;
    let items = items
        .into_iter()
        .skip(page.offset as usize)
        .take(page.size as usize)
        .collect();
    Ok(page.response(&app, "PaginatedBucket", items, total))
}

#[derive(Deserialize)]
pub(crate) struct Change {
    pub(crate) title: String,
    pub(crate) position: Option<f64>,
    pub(crate) limit: Option<i64>,
}
impl Change {
    fn request(raw: Value) -> Result<Self> {
        let fields = raw.as_object().ok_or_else(Problem::invalid)?;
        if fields.keys().any(|key| {
            !matches!(
                key.as_str(),
                "$schema"
                    | "id"
                    | "title"
                    | "project_view_id"
                    | "tasks"
                    | "count"
                    | "limit"
                    | "position"
                    | "created"
                    | "updated"
                    | "created_by"
            )
        }) {
            return Err(Problem::invalid());
        }
        serde_json::from_value(raw).map_err(|_| Problem::invalid())
    }

    pub(crate) fn validate(&self) -> Result<()> {
        if self.title.is_empty()
            || self.title.contains('\0')
            || self.limit.is_some_and(|n| n < 0)
            || self.position.is_some_and(|p| !p.is_finite())
        {
            return Err(Problem::invalid());
        }
        Ok(())
    }
}

async fn create(
    State(app): State<Application>,
    actor: SharedActor,
    Path((p, v)): Path<(ProjectId, ViewId)>,
    NamedJson(raw): NamedJson<Value>,
) -> Result<(StatusCode, Json<Value>)> {
    let req = Change::request(raw)?;
    req.validate()?;
    let mut tx = saved::write(&app, &actor, p).await?;

    let mut item = create_in(&mut tx, actor.id(), p, v, req).await?;
    if p.0 < -1 {
        saved::members(&app, &actor, &mut tx, p, v)
            .await?
            .fill(std::slice::from_mut(&mut item));
    }
    tx.commit().await?;
    Ok((StatusCode::CREATED, app.envelope("Bucket", item)))
}
pub(crate) async fn create_in(
    db: &mut PgConnection,
    user: i64,
    p: ProjectId,
    v: ViewId,
    req: Change,
) -> Result<Value> {
    req.validate()?;
    lane_view(db, p, v, false).await?;
    let n = sqlx::query_scalar::<_, i64>("SELECT count(*) FROM buckets WHERE project_view_id=$1")
        .bind(v)
        .fetch_one(&mut *db)
        .await?;
    if n >= 100 {
        return Err(Problem::Request(
            StatusCode::PRECONDITION_FAILED,
            10007,
            "Too many buckets.",
        ));
    }
    let id:BucketId=sqlx::query_scalar(r#"INSERT INTO buckets (title,project_view_id,"limit",position,created_by_id,created,updated)
      VALUES ($1,$2,$3,$4,$5,now(),now()) RETURNING id"#)
        .bind(req.title).bind(v).bind(req.limit.unwrap_or_default())
        .bind(req.position.unwrap_or_default()).bind(user)
        .fetch_one(&mut *db).await?;
    if req.position.unwrap_or_default() == 0. {
        sqlx::query("UPDATE buckets SET position=id::float8*65536 WHERE id=$1")
            .bind(id)
            .execute(&mut *db)
            .await?;
    }
    let item = bucket(db, p, v, id).await?;

    Ok(item)
}

async fn update(
    State(app): State<Application>,
    actor: SharedActor,
    Path((p, v, b)): Path<(ProjectId, ViewId, BucketId)>,
    NamedJson(raw): NamedJson<Value>,
) -> Result<Json<Value>> {
    let req = Change::request(raw)?;
    req.validate()?;
    let mut tx = saved::write(&app, &actor, p).await?;

    let mut item = update_in(&mut tx, p, v, b, req).await?;
    if p.0 < -1 {
        saved::members(&app, &actor, &mut tx, p, v)
            .await?
            .fill(std::slice::from_mut(&mut item));
    }
    tx.commit().await?;
    Ok(app.envelope("Bucket", item))
}
pub(crate) async fn update_in(
    db: &mut PgConnection,
    p: ProjectId,
    v: ViewId,
    b: BucketId,
    req: Change,
) -> Result<Value> {
    req.validate()?;
    lane_view(db, p, v, false).await?;
    let rows=sqlx::query(r#"UPDATE buckets SET title=$3,position=coalesce($4,position),"limit"=coalesce($5,"limit"),updated=now()
      WHERE id=$1 AND project_view_id=$2"#).bind(b).bind(v).bind(req.title).bind(req.position).bind(req.limit).execute(&mut *db).await?;
    if rows.rows_affected() != 1 {
        return Err(Problem::no_bucket());
    }
    let item = bucket(db, p, v, b).await?;

    Ok(item)
}

async fn remove(
    State(app): State<Application>,
    actor: SharedActor,
    Path((p, v, b)): Path<(ProjectId, ViewId, BucketId)>,
) -> Result<StatusCode> {
    let mut tx = saved::write(&app, &actor, p).await?;

    remove_in(&mut tx, p, v, b).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
pub(crate) async fn remove_in(
    db: &mut PgConnection,
    p: ProjectId,
    v: ViewId,
    b: BucketId,
) -> Result<BucketId> {
    let view = lane_view(db, p, v, false).await?;
    let mut lanes = sqlx::query_scalar::<_, BucketId>(
        "SELECT id FROM buckets WHERE project_view_id=$1
         ORDER BY COALESCE(position,0),id FOR UPDATE",
    )
    .bind(v)
    .fetch_all(&mut *db)
    .await?;
    if !lanes.contains(&b) {
        return Err(Problem::no_bucket());
    }
    lanes.retain(|id| *id != b);
    let Some(first) = lanes.first() else {
        return Err(Problem::Request(
            StatusCode::PRECONDITION_FAILED,
            10003,
            "Cannot remove the last bucket.",
        ));
    };
    // Same semantics as .81: deleting a column is a structural operation,
    // independent of completion, position, repeat rules and destination WIP.
    let destination = if lanes.contains(&view.default_id) {
        view.default_id
    } else {
        *first
    };
    sqlx::query("UPDATE project_views SET
        default_bucket_id=CASE WHEN default_bucket_id=$2 THEN 0 ELSE default_bucket_id END,
        done_bucket_id=CASE WHEN done_bucket_id=$2 THEN 0 ELSE done_bucket_id END,updated=clock_timestamp()
        WHERE id=$1 AND (default_bucket_id=$2 OR done_bucket_id=$2)")
        .bind(v).bind(b).execute(&mut *db).await?;
    sqlx::query("UPDATE task_buckets SET bucket_id=$3 WHERE project_view_id=$1 AND bucket_id=$2")
        .bind(v)
        .bind(b)
        .bind(destination)
        .execute(&mut *db)
        .await?;
    sqlx::query("DELETE FROM buckets WHERE project_view_id=$1 AND id=$2")
        .bind(v)
        .bind(b)
        .execute(&mut *db)
        .await?;
    Ok(destination)
}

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

pub fn routes() -> Router<Application> {
    Router::new()
        .route(
            "/projects/{project}/views/{view}/buckets",
            get(list::<SharedActor>).post(create),
        )
        .route("/projects/{project}/views/{view}/buckets/tasks", get(cards))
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
pub async fn manual(db: &mut PgConnection, p: ProjectId, v: ViewId) -> Result<LaneView> {
    let row=sqlx::query("SELECT id,view_kind,bucket_configuration_mode,coalesce(default_bucket_id,0) default_id,
        coalesce(done_bucket_id,0) done_id, filter->>'filter' AS expr FROM project_views WHERE id=$1 AND project_id=$2")
        .bind(v).bind(p).fetch_optional(db).await?.ok_or_else(Problem::no_view)?;
    if row.try_get::<i32, _>("view_kind")? != 3
        || row.try_get::<Option<i32>, _>("bucket_configuration_mode")? != Some(1)
        || row
            .try_get::<Option<String>, _>("expr")?
            .is_some_and(|s| !s.trim().is_empty())
    {
        return Err(Problem::unsupported());
    }
    Ok(sqlx::FromRow::from_row(&row)?)
}

async fn buckets(db: &mut PgConnection, p: ProjectId, v: ViewId) -> Result<Vec<Value>> {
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
    let (mut tx, scope) = app.snapshot(&actor).await?;
    scope.permission(p)?;
    manual(&mut tx, p, v).await?;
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

async fn cards(
    State(app): State<Application>,
    actor: SharedActor,
    Path((p, v)): Path<(ProjectId, ViewId)>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let (mut tx, scope) = app.snapshot(&actor).await?;
    scope.permission(p)?;
    manual(&mut tx, p, v).await?;
    let mut lanes = buckets(&mut tx, p, v).await?;
    let done = match page.get("filter").trim() {
        "" => None,
        "done = true" => Some(true),
        "done = false" => Some(false),
        _ => return Err(Problem::unsupported()),
    };
    let search = page.get("q");
    // Rank narrow IDs once across the view. Load full cards for the visible
    // slice only. COUNT is evaluated before pagination, including deep pages.
    let rows=sqlx::query_as::<_,(i64,i64,i64)>("SELECT bucket_id,id,total FROM (
        SELECT b.bucket_id,t.id,row_number() OVER (PARTITION BY b.bucket_id ORDER BY pos.position,t.id) AS seq,
        count(*) OVER (PARTITION BY b.bucket_id) AS total
        FROM task_buckets b JOIN tasks t ON b.task_id=t.id AND t.project_id=$1 AND t.deleted_at IS NULL
        LEFT JOIN task_positions pos ON pos.task_id=t.id AND pos.project_view_id=$2
        WHERE b.project_view_id=$2 AND ($3::boolean IS NULL OR t.done=$3)
        AND ($4='' OR position(lower($4) in lower(t.title))>0)
    ) ranked WHERE (seq>$5 AND seq-$5<=$6) OR seq=1 ORDER BY bucket_id,seq")
    .bind(p).bind(v).bind(done).bind(search).bind(page.offset).bind(page.size).fetch_all(&mut *tx).await?;
    let lane_index: std::collections::BTreeMap<_, _> = lanes
        .iter()
        .enumerate()
        .filter_map(|(i, l)| l["id"].as_i64().map(|id| (id, i)))
        .collect();
    for lane in &mut lanes {
        lane["count"] = 0.into();
    }
    let mut keys = Vec::new();
    for (lid, id, count) in rows {
        let Some(index) = lane_index.get(&lid) else {
            continue;
        };
        let lane = &mut lanes[*index];
        let is_head = lane["count"] == 0;
        lane["count"] = count.into();
        if !is_head || page.offset == 0 {
            keys.push((*index, lid, id));
        }
    }
    let ids: Vec<_> = keys.iter().map(|(_, _, id)| *id).collect();
    let mut items = tasks::hydrate(&mut tx, &scope, &actor, &ids, Some(v), &page).await?;
    tx.commit().await?;
    for (index, lid, id) in keys {
        if let Some(mut item) = items.remove(&id) {
            item["bucket_id"] = lid.into();
            tasks::append(&mut lanes[index], "tasks", item);
        }
    }
    let total = lanes.len();
    Ok(app.envelope(
        "BucketsWithTasksBodyBody",
        json!({"items":lanes,"total":total}),
    ))
}

#[derive(Deserialize)]
struct Change {
    title: String,
    position: Option<f64>,
    limit: Option<i64>,
}
impl Change {
    fn validate(&self) -> Result<()> {
        if self.title.trim().is_empty()
            || self.title.chars().count() > 250
            || self.limit.is_some_and(|n| n < 0)
            || self.position.is_some_and(|p| !p.is_finite() || p < 0.)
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
    Json(req): Json<Change>,
) -> Result<(StatusCode, Json<Value>)> {
    req.validate()?;
    let mut tx = app.write(&actor, p).await?;
    manual(&mut tx, p, v).await?;
    let (n, last) = sqlx::query_as::<_, (i64, Option<f64>)>(
        "SELECT count(*),max(position) FROM buckets WHERE project_view_id=$1",
    )
    .bind(v)
    .fetch_one(&mut *tx)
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
        .bind(req.position.filter(|v|*v>0.).unwrap_or_else(||last.unwrap_or_default()+100.)).bind(actor.id())
        .fetch_one(&mut *tx).await?;
    let item = bucket(&mut tx, p, v, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, app.envelope("Bucket", item)))
}

async fn update(
    State(app): State<Application>,
    actor: SharedActor,
    Path((p, v, b)): Path<(ProjectId, ViewId, BucketId)>,
    Json(req): Json<Change>,
) -> Result<Json<Value>> {
    req.validate()?;
    let mut tx = app.write(&actor, p).await?;
    manual(&mut tx, p, v).await?;
    let rows=sqlx::query(r#"UPDATE buckets SET title=$3,position=coalesce($4,position),"limit"=coalesce($5,"limit"),updated=now()
      WHERE id=$1 AND project_view_id=$2"#).bind(b).bind(v).bind(req.title).bind(req.position).bind(req.limit).execute(&mut *tx).await?;
    if rows.rows_affected() != 1 {
        return Err(Problem::no_bucket());
    }
    let item = bucket(&mut tx, p, v, b).await?;
    tx.commit().await?;
    Ok(app.envelope("Bucket", item))
}

async fn remove(
    State(app): State<Application>,
    actor: SharedActor,
    Path((p, v, b)): Path<(ProjectId, ViewId, BucketId)>,
) -> Result<StatusCode> {
    let mut tx = app.write(&actor, p).await?;
    let view = manual(&mut tx, p, v).await?;
    let mut lanes = sqlx::query_scalar::<_, BucketId>(
        "SELECT id FROM buckets WHERE project_view_id=$1
         ORDER BY COALESCE(position,0),id FOR UPDATE",
    )
    .bind(v)
    .fetch_all(&mut *tx)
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
        .bind(v).bind(b).execute(&mut *tx).await?;
    sqlx::query("UPDATE task_buckets SET bucket_id=$3 WHERE project_view_id=$1 AND bucket_id=$2")
        .bind(v)
        .bind(b)
        .bind(destination)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM buckets WHERE project_view_id=$1 AND id=$2")
        .bind(v)
        .bind(b)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

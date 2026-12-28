//! A version covers the whole view, even when the member list is paged
//! or only one manual column is shown. Never accept guessed float positions.
use super::*;
use crate::access::TaskEvent;
use crate::object::NamedJson;
use axum::http::{StatusCode, header};
use serde::Deserialize;
use std::collections::{BTreeMap, HashSet};
mod placement;
mod version;

pub(super) fn routes() -> Router<Application> {
    Router::new().route(
        "/projects/{project}/views/{view}/task-order",
        get(read).post(update),
    )
}
fn invalid() -> Problem {
    Problem::Request(
        StatusCode::BAD_REQUEST,
        0,
        "Use a list, table or manual column and choose distinct tasks and adjacent neighbours.",
    )
}

#[derive(Clone, Copy, Debug, sqlx::FromRow)]
struct Record {
    id: i64,
    done: Option<bool>,
    pos: Option<f64>,
    bucket: i64,
}
impl Record {
    fn position(self) -> f64 {
        self.pos.unwrap_or_default()
    }
}

struct Snapshot {
    p: ProjectId,
    v: ViewId,
    bucket: i64,
    kind: &'static str,
    version: String,
    visible: Vec<i64>,
    records: Vec<Record>,
}
impl Snapshot {
    async fn load(db: &mut PgConnection, p: ProjectId, v: ViewId, bucket: i64) -> Result<Self> {
        let row=sqlx::query("SELECT view_kind,coalesce(bucket_configuration_mode,0) mode,filter FROM project_views WHERE id=$1 AND project_id=$2")
            .bind(v).bind(p).fetch_optional(&mut *db).await?.ok_or_else(Problem::no_view)?;
        let mode = match row.try_get::<i32, _>("mode")? {
            0 => "none",
            1 => "manual",
            2 => "filter",
            _ => return Err(invalid()),
        };
        let kind = match row.try_get::<i32, _>("view_kind")? {
            0 if bucket == 0 => "list",
            2 if bucket == 0 => "table",
            3 if mode == "manual" && bucket > 0 => {
                if !sqlx::query_scalar::<_, bool>(
                    "SELECT EXISTS(SELECT 1 FROM buckets WHERE project_view_id=$1 AND id=$2)",
                )
                .bind(v)
                .bind(bucket)
                .fetch_one(&mut *db)
                .await?
                {
                    return Err(Problem::no_bucket());
                }
                "kanban"
            }
            _ => return Err(invalid()),
        };
        let filter = row
            .try_get::<Option<Value>, _>("filter")?
            .unwrap_or_default();
        if filter["s"].as_str().is_some_and(|s| !s.is_empty()) {
            return Err(invalid());
        }
        let expr = filter["filter"].as_str().unwrap_or_default();
        let wanted = if expr.is_empty() {
            None
        } else {
            let (field, value) = expr.split_once('=').ok_or_else(invalid)?;
            if !field.trim().eq_ignore_ascii_case("done") {
                return Err(invalid());
            }
            Some(
                value
                    .trim()
                    .to_ascii_lowercase()
                    .parse::<bool>()
                    .map_err(|_| invalid())?,
            )
        };
        let nulls = filter["filter_include_nulls"].as_bool().unwrap_or_default();
        let records = sqlx::query_as::<_, Record>(
            "SELECT t.id,t.done,pos.position AS pos,coalesce(tb.bucket_id,0) AS bucket
            FROM tasks t LEFT JOIN task_positions pos ON pos.task_id=t.id AND pos.project_view_id=$2
            LEFT JOIN task_buckets tb ON $3 AND tb.task_id=t.id AND tb.project_view_id=$2
            WHERE t.deleted_at IS NULL AND t.project_id=$1 ORDER BY coalesce(pos.position,0),t.id",
        )
        .bind(p)
        .bind(v)
        .bind(bucket > 0)
        .fetch_all(&mut *db)
        .await?;
        if records.iter().any(|r| !r.position().is_finite()) {
            return Err(invalid());
        }
        let visible = records
            .iter()
            .filter(|r| {
                r.bucket == bucket && wanted.is_none_or(|done| r.done.map_or(nulls, |d| d == done))
            })
            .map(|r| r.id)
            .collect();
        let mut result = Self {
            p,
            v,
            bucket,
            kind,
            records,
            visible,
            version: String::new(),
        };
        result.version = version::stamp(
            &result,
            row.try_get("view_kind")?,
            row.try_get("mode")?,
            &filter,
        )?;
        Ok(result)
    }

    async fn page(&self, db: &mut PgConnection, n: usize) -> Result<Value> {
        let total = self.visible.len();
        let start = total.min((n - 1) * 25);
        let end = total.min(start + 25);
        let ids = &self.visible[start..end];
        let items = self.items(db, ids).await?;
        Ok(
            json!({"project_id":self.p,"view_id":self.v,"bucket_id":self.bucket,"view_kind":self.kind,
            "order_version":self.version,"items":items,"total":total,"page":n,"per_page":25,
            "total_pages":total.div_ceil(25),"previous_task_id":start.checked_sub(1).map(|i|self.visible[i]).unwrap_or_default(),
            "next_task_id":self.visible.get(end).copied().unwrap_or_default(),"manual_order":true}),
        )
    }
    async fn items(&self, db: &mut PgConnection, ids: &[i64]) -> Result<Vec<Value>> {
        let details=sqlx::query("SELECT id,title,start_date,end_date,due_date FROM tasks
             WHERE project_id=$1 AND id=ANY($2) AND deleted_at IS NULL ORDER BY array_position($2,id)")
            .bind(self.p).bind(ids).fetch_all(&mut *db).await?;
        if ids.len() != details.len() {
            return Err(Problem::conflict());
        }
        let index: BTreeMap<_, _> = self
            .records
            .iter()
            .filter(|r| ids.contains(&r.id))
            .map(|r| (r.id, r))
            .collect();
        let mut items = Vec::with_capacity(ids.len());
        for row in details {
            let id = row.try_get::<i64, _>("id")?;
            let r = index.get(&id).ok_or_else(Problem::conflict)?;
            items.push(json!({"id":id,"project_id":self.p,"title":row.try_get::<String,_>("title")?,
                "position":r.position(),"done":r.done.unwrap_or_default(),"start_date":stamp(row.try_get("start_date")?),
                "end_date":stamp(row.try_get("end_date")?),"due_date":stamp(row.try_get("due_date")?)}));
        }
        Ok(items)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    #[serde(rename = "$schema", default)]
    _schema: Option<serde::de::IgnoredAny>,
    task_ids: Vec<i64>,
    #[serde(default)]
    after_task_id: i64,
    #[serde(default)]
    before_task_id: i64,
    order_version: String,
    #[serde(default)]
    bucket_id: i64,
}

async fn read(
    State(app): State<Application>,
    actor: SharedActor,
    Path((p, v)): Path<(ProjectId, ViewId)>,
    RawQuery(q): RawQuery,
) -> Result<impl axum::response::IntoResponse> {
    let page = Page::parse(q.as_deref(), 25)?;
    if !(1..=10_000_000).contains(&page.number) {
        return Err(Problem::invalid());
    }
    let bucket = match page.get("bucket_id") {
        "" => 0,
        val => val.parse().map_err(|_| Problem::invalid())?,
    };
    if bucket < 0 || p.0 < 1 || v.0 < 1 {
        return Err(Problem::invalid());
    }
    let (mut tx, scope) = app.snapshot(&actor).await?;
    scope.permission(p)?;
    let snapshot = Snapshot::load(&mut tx, p, v, bucket).await?;
    let result = snapshot.page(&mut tx, page.number as usize).await?;
    tx.commit().await?;
    Ok((
        [(header::CACHE_CONTROL, "private, no-store")],
        app.envelope("TaskOrderPage", result),
    ))
}

async fn update(
    State(app): State<Application>,
    actor: SharedActor,
    Path((p, v)): Path<(ProjectId, ViewId)>,
    NamedJson(req): NamedJson<Change>,
) -> Result<Json<Value>> {
    if p.0 < 1
        || v.0 < 1
        || !(1..=100).contains(&req.task_ids.len())
        || req.order_version.len() != 64
        || req.before_task_id < 0
        || req.after_task_id < 0
        || req.bucket_id < 0
    {
        return Err(Problem::invalid());
    }
    let mut tx = app.write(&actor, p).await?;

    let result = apply(&mut tx, p, v, req).await?;
    tx.commit().await?;
    audit(&app, &actor, &result);
    Ok(app.envelope("TaskOrderResult", result))
}
/// Only positions selected by the locked order planner count. A stale
/// version or an unchanged sequence must not claim any task updates.
pub(crate) fn audit(app: &Application, actor: &dyn crate::access::Subject, result: &Value) {
    for change in result["changed_positions"].as_array().into_iter().flatten() {
        if let Some(id) = change["task_id"].as_i64() {
            app.audit(actor, TaskEvent::Updated(id));
        }
    }
}
pub(crate) async fn inspect(
    db: &mut PgConnection,
    p: ProjectId,
    v: ViewId,
    bucket: i64,
    page: usize,
) -> Result<Value> {
    if !(1..=10_000_000).contains(&page) || bucket < 0 {
        return Err(Problem::invalid());
    }
    Snapshot::load(db, p, v, bucket).await?.page(db, page).await
}
pub(crate) async fn proposed(
    db: &mut PgConnection,
    p: ProjectId,
    v: ViewId,
    args: &Value,
) -> Result<Value> {
    let req: Change = serde_json::from_value(args.clone()).map_err(|_| Problem::invalid())?;
    let snapshot = Snapshot::load(db, p, v, req.bucket_id).await?;
    let plan = placement::plan(&snapshot, &req)?;
    // Build the preview from the same authorized snapshot and placement
    // calculation as commit. req.task_ids is the proposed sequence; using
    // it for the old sequence makes a reversal look like a no-op.
    let selected: HashSet<_> = req.task_ids.iter().copied().collect();
    let ranks = |sequence: &[i64]| {
        sequence
            .iter()
            .enumerate()
            .filter_map(|(index, id)| selected.contains(id).then_some((*id, index + 1)))
            .collect::<BTreeMap<_, _>>()
    };
    let previous = ranks(&snapshot.visible);
    let next = ranks(&plan.expected);
    let mut ids = req.task_ids.clone();
    ids.sort_unstable_by_key(|id| previous[id]);
    let mut items = snapshot.items(db, &ids).await?;
    for (row, id) in items.iter_mut().zip(ids) {
        row["rank"] = previous[&id].into();
        row["next_rank"] = next[&id].into();
    }
    Ok(
        json!({"project_id":p,"view_id":v,"bucket_id":req.bucket_id,"items":items,"order_version":snapshot.version,"position_recalculated":plan.repair,"positions_to_change":plan.changes.len()}),
    )
}
pub(crate) async fn commit(
    db: &mut PgConnection,
    p: ProjectId,
    v: ViewId,
    args: Value,
) -> Result<Value> {
    apply(
        db,
        p,
        v,
        serde_json::from_value(args).map_err(|_| Problem::invalid())?,
    )
    .await
}
async fn apply(db: &mut PgConnection, p: ProjectId, v: ViewId, req: Change) -> Result<Value> {
    let snapshot = Snapshot::load(db, p, v, req.bucket_id).await?;
    let plan = placement::plan(&snapshot, &req)?;
    let (ids, positions): (Vec<i64>, Vec<f64>) = plan.changes.iter().copied().unzip();
    if !ids.is_empty() {
        let applied = sqlx::query(
            "INSERT INTO task_positions(task_id,project_view_id,position)
            SELECT t.id,$2,delta.position FROM unnest($3::bigint[],$4::float8[]) delta(id,position)
            JOIN tasks t ON t.id=delta.id AND t.project_id=$1 AND t.deleted_at IS NULL
            ON CONFLICT(task_id,project_view_id) DO UPDATE SET position=excluded.position",
        )
        .bind(p)
        .bind(v)
        .bind(&ids)
        .bind(&positions)
        .execute(&mut *db)
        .await?;
        if applied.rows_affected() != ids.len() as u64 {
            return Err(Problem::conflict());
        }
    }
    let fresh = Snapshot::load(db, p, v, req.bucket_id).await?;
    if plan.expected != fresh.visible {
        return Err(Problem::conflict());
    }
    let changed: Vec<_> = plan
        .changes
        .into_iter()
        .map(|(id, pos)| json!({"task_id":id,"project_view_id":v,"position":pos}))
        .collect();
    Ok(
        json!({"project_id":p,"view_id":v,"bucket_id":fresh.bucket,"view_kind":fresh.kind,"task_ids":req.task_ids,
      "order_version":fresh.version,"changed_positions":changed,"manual_order_saved":true,"verified":true,"position_recalculated":plan.repair}),
    )
}

//! View edits share the project write lock with task insertion, moves,
//! role changes and bucket deletion. No client-supplied parent is trusted.
use super::*;
use crate::object::NamedJson;
use crate::{
    access::{Access, Tx},
    mutations::Op,
    tasks::filter,
};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Collection {
    s: String,
    sort_by: Option<Vec<String>>,
    order_by: Option<Vec<String>>,
    filter: String,
    filter_include_nulls: bool,
}
impl Collection {
    fn validate(&self) -> Result<()> {
        let mut query = sqlx::QueryBuilder::new("SELECT 1 WHERE true");
        filter::add(
            &mut query,
            &self.filter,
            self.filter_include_nulls,
            Some(0),
            "UTC",
        )
    }
}
#[derive(Serialize, Deserialize)]
struct Column {
    #[serde(default)]
    title: String,
    #[serde(default, deserialize_with = "crate::object::optional")]
    filter: Option<Collection>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Fields {
    title: String,
    view_kind: Option<String>,
    bucket_configuration_mode: Option<String>,
    default_bucket_id: i64,
    done_bucket_id: i64,
    #[serde(default, deserialize_with = "crate::object::optional")]
    filter: Option<Collection>,
    #[serde(default, deserialize_with = "crate::object::optional_array")]
    bucket_configuration: Option<Vec<Column>>,
    position: f64,
}

impl Fields {
    fn normalize(&mut self, old: &Value) -> Result<(i32, i32)> {
        if self.title.trim().is_empty()
            || self.title.contains('\0')
            || self.title.chars().count() > 250
            || !self.position.is_finite()
            || self
                .bucket_configuration
                .as_ref()
                .is_some_and(|cfg| cfg.len() > 50)
        {
            return Err(Problem::invalid());
        }
        let kind = match self.view_kind.as_deref().unwrap_or("list") {
            "list" => 0,
            "gantt" => 1,
            "table" => 2,
            "kanban" => 3,
            _ => return Err(Problem::invalid()),
        };
        let mut mode = match self.bucket_configuration_mode.as_deref().unwrap_or("none") {
            "none" => 0,
            "manual" => 1,
            "filter" => 2,
            _ => return Err(Problem::invalid()),
        };
        if kind != 3 {
            mode = 0
        } else if mode == 0 {
            mode = 1;
            if old["view_kind"] == "kanban" && old["bucket_configuration_mode"] == "filter" {
                mode = 2;
                if self.bucket_configuration.as_ref().is_none_or(Vec::is_empty) {
                    self.bucket_configuration =
                        serde_json::from_value(old["bucket_configuration"].clone())
                            .map_err(|_| Problem::invalid())?;
                }
            }
        }
        if let Some(q) = &self.filter {
            q.validate()?
        }
        if mode == 2 {
            for c in self.bucket_configuration.iter().flatten() {
                c.filter.as_ref().ok_or_else(Problem::invalid)?.validate()?;
            }
        }
        Ok((kind, mode))
    }
}
async fn admin(app: &Application, actor: &SharedActor, p: ProjectId) -> Result<Tx> {
    let mut tx = app.write(actor, p).await?;
    if Access::load(&mut tx, actor).await?.permission(p)? != 2 {
        return Err(Problem::denied());
    }
    Ok(tx)
}
async fn one(db: &mut PgConnection, p: ProjectId, v: ViewId) -> Result<Value> {
    fetch_views(db, &[p.0])
        .await?
        .into_iter()
        .find(|row| row["id"] == v.0)
        .ok_or_else(Problem::no_view)
}
pub(super) async fn create(
    State(app): State<Application>,
    actor: SharedActor,
    Path(p): Path<ProjectId>,
    NamedJson(mut f): NamedJson<Fields>,
) -> Result<(StatusCode, Json<Value>)> {
    let (kind, mode) = f.normalize(&Value::Null)?;
    let mut tx = admin(&app, &actor, p).await?;
    let v:ViewId=sqlx::query_scalar(
        "INSERT INTO project_views(project_id,view_kind,title,filter,position,bucket_configuration_mode,
            bucket_configuration,default_bucket_id,done_bucket_id,created,updated)
         VALUES($1,$2,$3,$4,$5,$6,$7,0,0,now(),now()) RETURNING id")
        .bind(p).bind(kind).bind(f.title).bind(f.filter.map(|c|json!(c))).bind(f.position)
        .bind(mode).bind(json!(f.bucket_configuration)).fetch_one(&mut *tx).await?;
    if f.position == 0. {
        sqlx::query("UPDATE project_views SET position=id::float8*65536 WHERE id=$1")
            .bind(v)
            .execute(&mut *tx)
            .await?;
    }
    if mode == 1 {
        enable_board(&mut tx, p, v, actor.id(), &Value::Null).await?;
    }
    positions(&mut tx, p, v).await?;
    let item = one(&mut tx, p, v).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, app.envelope("ProjectView", item)))
}

// Keep the old rank order on a view converted back to a manual board.
// One statement also covers large projects without loading IDs in memory.
async fn positions(db: &mut PgConnection, p: ProjectId, v: ViewId) -> Result<()> {
    sqlx::query(
        "INSERT INTO task_positions(task_id,project_view_id,position)
        SELECT t.id,$2,4294967296::float8 / count(*) OVER () *
             row_number() OVER (ORDER BY pos.position,t.id)
        FROM tasks t LEFT JOIN task_positions pos ON t.id=pos.task_id AND pos.project_view_id=$2
        WHERE t.project_id=$1 AND t.deleted_at IS NULL
        ON CONFLICT(task_id,project_view_id) DO UPDATE SET position=excluded.position",
    )
    .bind(p)
    .bind(v)
    .execute(db)
    .await?;
    Ok(())
}

async fn enable_board(
    db: &mut PgConnection,
    p: ProjectId,
    v: ViewId,
    uid: i64,
    old: &Value,
) -> Result<bool> {
    let ids = sqlx::query_scalar::<_, i64>(
        "SELECT id FROM buckets WHERE project_view_id=$1 ORDER BY coalesce(position,0),id",
    )
    .bind(v)
    .fetch_all(&mut *db)
    .await?;
    if let Some(first) = ids.first() {
        let keep = |field: &str| old[field].as_i64().filter(|n| ids.contains(n));
        sqlx::query(
            "UPDATE project_views SET default_bucket_id=coalesce(nullif(default_bucket_id,0),$2),
                   done_bucket_id=coalesce(nullif(done_bucket_id,0),$3) WHERE id=$1",
        )
        .bind(v)
        .bind(keep("default_bucket_id").unwrap_or(*first))
        .bind(keep("done_bucket_id").unwrap_or(0))
        .execute(&mut *db)
        .await?;
    } else {
        astering_project_core::initial_buckets(db, v.0, uid, chrono::Utc::now().naive_utc())
            .await?;
    }
    let affected=sqlx::query("INSERT INTO task_buckets(task_id,bucket_id,project_view_id)
        SELECT t.id,pv.default_bucket_id,pv.id FROM tasks t JOIN project_views pv ON pv.project_id=t.project_id
        WHERE t.project_id=$1 AND pv.id=$2 AND t.deleted_at IS NULL
        ON CONFLICT(task_id,project_view_id) DO NOTHING")
        .bind(p).bind(v).execute(db).await?.rows_affected();
    Ok(affected > 0)
}

async fn resolve(db: &mut PgConnection, v: ViewId, id: i64, previous: i64) -> Result<i64> {
    if id == 0 {
        return Ok(0);
    }
    match sqlx::query_scalar::<_, ViewId>("SELECT project_view_id FROM buckets WHERE id=$1")
        .bind(id)
        .fetch_optional(db)
        .await?
    {
        Some(view) if view == v => Ok(id),
        Some(_) if previous != id => Err(Problem::Request(
            StatusCode::BAD_REQUEST,
            10002,
            "This bucket does not belong to that project.",
        )),
        _ => Ok(0),
    }
}
enum Edit {
    Put(Fields),
    Patch(Vec<Op>),
}

fn change(old: &Value, ops: Vec<Op>) -> Result<Fields> {
    if ops.is_empty() || ops.len() > 64 {
        return Err(Problem::invalid());
    }
    let mut next = old.clone();
    for op in ops {
        let key = op.path.strip_prefix('/').ok_or_else(Problem::invalid)?;
        let slot = next.get_mut(key).ok_or_else(Problem::invalid)?;
        if op.op == "test" {
            if *slot != op.value && (slot.as_f64().is_none() || slot.as_f64() != op.value.as_f64())
            {
                return Err(Problem::conflict());
            }
            continue;
        }
        if !matches!(
            key,
            "title"
                | "view_kind"
                | "filter"
                | "position"
                | "bucket_configuration_mode"
                | "bucket_configuration"
                | "default_bucket_id"
                | "done_bucket_id"
        ) {
            return Err(Problem::invalid());
        }
        match op.op.as_str() {
            "replace" | "add" => *slot = op.value,
            "remove" if matches!(key, "filter" | "bucket_configuration") => *slot = Value::Null,
            _ => return Err(Problem::invalid()),
        }
    }
    serde_json::from_value(next).map_err(|_| Problem::invalid())
}

async fn update(
    app: Application,
    actor: SharedActor,
    (p, v): (ProjectId, ViewId),
    edit: Edit,
) -> Result<Json<Value>> {
    let mut tx = admin(&app, &actor, p).await?;
    let old = one(&mut tx, p, v).await?;
    let mut f = match edit {
        Edit::Put(f) => f,
        Edit::Patch(ops) => change(&old, ops)?,
    };
    let (kind, mode) = f.normalize(&old)?;
    let default = resolve(
        &mut tx,
        v,
        f.default_bucket_id,
        old["default_bucket_id"].as_i64().unwrap_or_default(),
    )
    .await?;
    let done = resolve(
        &mut tx,
        v,
        f.done_bucket_id,
        old["done_bucket_id"].as_i64().unwrap_or_default(),
    )
    .await?;
    sqlx::query(
        "UPDATE project_views SET title=$3,view_kind=$4,filter=$5,position=$6,
        bucket_configuration_mode=$7,bucket_configuration=$8,
        default_bucket_id=CASE WHEN $4=3 THEN $9 ELSE default_bucket_id END,
        done_bucket_id=CASE WHEN $4=3 THEN $10 ELSE done_bucket_id END,
        updated=clock_timestamp() WHERE project_id=$1 AND id=$2",
    )
    .bind(p)
    .bind(v)
    .bind(f.title)
    .bind(kind)
    .bind(f.filter.map(|q| json!(q)))
    .bind(f.position)
    .bind(mode)
    .bind(json!(f.bucket_configuration))
    .bind(default)
    .bind(done)
    .execute(&mut *tx)
    .await?;
    if mode == 1
        && old["bucket_configuration_mode"] != "manual"
        && enable_board(&mut tx, p, v, actor.id(), &old).await?
    {
        positions(&mut tx, p, v).await?;
    }
    let item = one(&mut tx, p, v).await?;
    tx.commit().await?;
    Ok(app.envelope("ProjectView", item))
}
pub(super) async fn put(
    State(app): State<Application>,
    actor: SharedActor,
    Path(ids): Path<(ProjectId, ViewId)>,
    NamedJson(fields): NamedJson<Fields>,
) -> Result<Json<Value>> {
    update(app, actor, ids, Edit::Put(fields)).await
}
pub(super) async fn patch(
    State(app): State<Application>,
    actor: SharedActor,
    Path(ids): Path<(ProjectId, ViewId)>,
    crate::partial::Edits(ops): crate::partial::Edits,
) -> Result<Json<Value>> {
    update(app, actor, ids, Edit::Patch(ops)).await
}
pub(super) async fn delete(
    State(app): State<Application>,
    actor: SharedActor,
    Path((p, v)): Path<(ProjectId, ViewId)>,
) -> Result<StatusCode> {
    let mut tx = admin(&app, &actor, p).await?;
    let deleted = sqlx::query("DELETE FROM project_views WHERE project_id=$1 AND id=$2")
        .bind(p)
        .bind(v)
        .execute(&mut *tx)
        .await?;
    if deleted.rows_affected() == 0 {
        return Err(Problem::no_view());
    }
    for sql in [
        "DELETE FROM task_buckets WHERE project_view_id=$1",
        "DELETE FROM task_positions WHERE project_view_id=$1",
        "DELETE FROM buckets WHERE project_view_id=$1",
    ] {
        sqlx::query(sql).bind(v).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

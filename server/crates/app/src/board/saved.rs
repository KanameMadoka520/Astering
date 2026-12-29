//! Saved filters are private boards over tasks from multiple projects.
//! A negative URL ID proves neither ownership of the view nor access to any
//! projected task. Writes lock the actual project/task first, then the
//! filter and its views in the same order used by filter editing.
use super::*;
use crate::{
    access::{Access, SubjectRef, TaskId, Tx},
    filters,
};
use sqlx::QueryBuilder;
use std::collections::BTreeMap;

pub(crate) fn owner(actor: &dyn Subject) -> Result<i64> {
    match actor.subject() {
        SubjectRef::Human(user) => Ok(user.id()),
        SubjectRef::Key(key) => Ok(key.owner()),
        SubjectRef::Link(_) | SubjectRef::Calendar(_) => Err(Problem::denied()),
    }
}

pub(crate) async fn write(app: &Application, actor: &dyn Subject, p: ProjectId) -> Result<Tx> {
    if p.0 >= -1 {
        return app.write(actor, p).await;
    }
    let mut tx = match actor.subject() {
        SubjectRef::Human(user) => app.0.auth.begin_authorized(&user.0).await?,
        SubjectRef::Key(key) => {
            let mut tx = app.0.pool.begin().await?;
            key.revalidate(&mut tx, true).await?;
            if app.0.capture_hooks {
                sqlx::query("SELECT set_config('astering.actor_id',$1,true)")
                    .bind(key.owner().to_string())
                    .execute(&mut *tx)
                    .await?;
            }
            tx
        }
        _ => return Err(Problem::denied()),
    };
    lock(&mut tx, actor, p).await?;
    Ok(tx)
}

pub(crate) async fn lock(db: &mut PgConnection, actor: &dyn Subject, p: ProjectId) -> Result<()> {
    let uid = owner(actor)?;
    sqlx::query("SELECT id FROM saved_filters WHERE id=$1 AND owner_id=$2 FOR UPDATE")
        .bind(filters::from_project(p)?)
        .bind(uid)
        .fetch_optional(&mut *db)
        .await?
        .ok_or_else(Problem::denied)?;
    sqlx::query("SELECT id FROM project_views WHERE project_id=$1 ORDER BY id FOR UPDATE")
        .bind(p)
        .execute(&mut *db)
        .await?;
    match actor.subject() {
        SubjectRef::Human(user) => user.0.revalidate(db).await?,
        SubjectRef::Key(key) => key.revalidate(db, false).await?,
        _ => return Err(Problem::denied()),
    }
    Ok(())
}

#[derive(sqlx::FromRow)]
struct Placement {
    task: TaskId,
    project: ProjectId,
    bucket: BucketId,
    position: Option<f64>,
}

/// One narrow projection per manual operation. No descriptions, media,
/// disconnected task IDs or private project rows enter a preview.
pub(crate) struct Members {
    entries: Vec<Placement>,
    counts: BTreeMap<i64, i64>,
}
impl Members {
    pub(crate) fn require(&self, task: TaskId) -> Result<(ProjectId, BucketId)> {
        self.entries
            .iter()
            .find(|r| r.task == task)
            .map(|r| (r.project, r.bucket))
            .ok_or_else(Problem::denied)
    }
    pub(crate) fn ids(&self, bucket: BucketId) -> Vec<i64> {
        self.entries
            .iter()
            .filter(|r| r.bucket == bucket)
            .map(|r| r.task.0)
            .collect()
    }
    pub(crate) fn entries(&self, bucket: BucketId, except: TaskId) -> Vec<(TaskId, Option<f64>)> {
        self.entries
            .iter()
            .filter(|r| r.bucket == bucket && r.task != except)
            .map(|r| (r.task, r.position))
            .collect()
    }
    pub(crate) fn count(&self, bucket: BucketId) -> i64 {
        self.counts.get(&bucket.0).copied().unwrap_or_default()
    }
    pub(crate) fn fill(&self, lanes: &mut [Value]) {
        for row in lanes {
            if let Some(id) = row["id"].as_i64() {
                row["count"] = self.count(BucketId(id)).into();
            }
        }
    }
}

/// Compute exactly the same membership and fallback lane as the board GET.
/// Stored task_buckets may predate a filter edit, lost access or a new match.
pub(super) fn bucket_expression(q: &mut QueryBuilder<sqlx::Postgres>, fallback: i64, done: i64) {
    q.push("coalesce(tb.bucket_id,CASE WHEN t.done THEN NULLIF(")
        .push_bind(done)
        .push(",0) END,")
        .push_bind(fallback)
        .push(")");
}

pub(crate) async fn members(
    app: &Application,
    actor: &dyn Subject,
    db: &mut PgConnection,
    p: ProjectId,
    v: ViewId,
) -> Result<Members> {
    let rule = filters::owned_rule(db, owner(actor)?, p).await?;
    let ids = Access::load(db, actor).await?.ids();
    let zone = tasks::timezone(db, app, actor, "").await?;
    let (preset, fallback, done) = sqlx::query_as::<_, (Option<Value>, i64, i64)>(
        "SELECT pv.filter,b.id,coalesce(done.id,0) FROM project_views pv
          JOIN buckets b ON b.project_view_id=pv.id
          LEFT JOIN buckets done ON done.project_view_id=pv.id AND done.id=pv.done_bucket_id
          WHERE pv.project_id=$1 AND pv.id=$2 AND pv.view_kind=3 AND pv.bucket_configuration_mode=1
          ORDER BY (b.id=coalesce(pv.default_bucket_id,0)) DESC, b.position,b.id LIMIT 1",
    )
    .bind(p)
    .bind(v)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(Problem::no_view)?;
    let mut q = QueryBuilder::new("SELECT t.id AS task,t.project_id AS project,");
    bucket_expression(&mut q, fallback, done);
    q.push(
        " AS bucket,pos.position FROM tasks t
        LEFT JOIN task_buckets tb ON tb.task_id=t.id AND tb.project_view_id=",
    )
    .push_bind(v)
    .push(" LEFT JOIN task_positions pos ON pos.task_id=t.id AND pos.project_view_id=")
    .push_bind(v)
    .push(" WHERE t.deleted_at IS NULL AND t.project_id=ANY(")
    .push_bind(ids)
    .push(")");
    rule.apply(&mut q, Some(v), &zone)?;
    if let Some(filter) = preset {
        projection::apply(&mut q, &filter, v, &zone)?;
    }
    q.push(" ORDER BY pos.position,t.id");
    let entries = q.build_query_as::<Placement>().fetch_all(db).await?;
    let mut counts = BTreeMap::new();
    for row in &entries {
        *counts.entry(row.bucket.0).or_default() += 1;
    }
    Ok(Members { entries, counts })
}

/// Task belongs to the project locked by begin_task, or was authorized
/// by the supplied read snapshot. The filter owner must still see it now.
pub(crate) async fn task_view(
    app: &Application,
    actor: &dyn Subject,
    db: &mut PgConnection,
    task: TaskId,
    actual: ProjectId,
    v: ViewId,
    lock_view: bool,
) -> Result<ProjectId> {
    let p = sqlx::query_scalar::<_, ProjectId>("SELECT project_id FROM project_views WHERE id=$1")
        .bind(v)
        .fetch_optional(&mut *db)
        .await?
        .ok_or_else(Problem::no_view)?;
    if p == actual {
        return Ok(p);
    }
    if p.0 >= -1 {
        return Err(Problem::no_view());
    }
    if lock_view {
        lock(db, actor, p).await?;
    }
    members(app, actor, db, p, v).await?.require(task)?;
    Ok(p)
}

/// Position edits are available in list and table views too, where there
/// is no manual bucket for members() to join. A full repair must never
/// renumber private positions that the current filter no longer selects.
pub(crate) async fn position_scope(
    app: &Application,
    actor: &dyn Subject,
    db: &mut PgConnection,
    task: TaskId,
    actual: ProjectId,
    v: ViewId,
) -> Result<Option<Vec<i64>>> {
    let p = sqlx::query_scalar::<_, ProjectId>("SELECT project_id FROM project_views WHERE id=$1")
        .bind(v)
        .fetch_optional(&mut *db)
        .await?
        .ok_or_else(Problem::no_view)?;
    if p == actual {
        return Ok(None);
    }
    if p.0 >= -1 {
        return Err(Problem::read_denied());
    }
    lock(db, actor, p).await?;
    let preset = sqlx::query_scalar::<_, Option<Value>>(
        "SELECT filter FROM project_views WHERE id=$1 AND project_id=$2",
    )
    .bind(v)
    .bind(p)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(Problem::no_view)?;
    let rule = filters::owned_rule(db, owner(actor)?, p).await?;
    let ids = Access::load(db, actor).await?.ids();
    let zone = tasks::timezone(db, app, actor, "").await?;
    let mut query = QueryBuilder::new(
        "SELECT t.id FROM tasks t WHERE t.deleted_at IS NULL AND t.project_id=ANY(",
    );
    query.push_bind(ids).push(")");
    rule.apply(&mut query, Some(v), &zone)?;
    if let Some(filter) = preset {
        projection::apply(&mut query, &filter, v, &zone)?;
    }
    let members = query.build_query_scalar::<i64>().fetch_all(db).await?;
    if !members.contains(&task.0) {
        return Err(Problem::read_denied());
    }
    Ok(Some(members))
}

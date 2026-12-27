//! Effective moves on *the task's own* manual project boards, never sibling
//! projects or users' private saved-filter boards. The caller has locked and
//! authorized the real task and project within this transaction. Arona's
//! approval does not grant access and must recompute this list before commit.
use super::*;

#[derive(Clone, Copy, sqlx::FromRow, serde::Serialize)]
pub(crate) struct Target {
    pub view: ViewId,
    pub original: BucketId,
    pub target: BucketId,
}

pub(crate) async fn completion(
    db: &mut PgConnection,
    task: TaskId,
    project: ProjectId,
    source: Option<ViewId>,
) -> Result<Vec<Target>> {
    // Match mark() for non-recurring tasks. It is also valid for an older
    // board to have no task_buckets entry yet. Such a missing row is created.
    Ok(sqlx::query_as::<_,Target>(
        "SELECT v.id AS view, coalesce(tb.bucket_id,0) AS original, v.done_bucket_id AS target
           FROM project_views v
           LEFT JOIN task_buckets tb ON tb.project_view_id=v.id AND tb.task_id=$2
          WHERE v.project_id=$1 AND v.project_id>0 AND v.view_kind=3 AND v.bucket_configuration_mode=1
            AND v.id IS DISTINCT FROM $3 AND v.done_bucket_id>0
            AND tb.bucket_id IS DISTINCT FROM v.done_bucket_id ORDER BY v.id")
        .bind(project).bind(task).bind(source).fetch_all(db).await?)
}

pub(crate) async fn preview_others(
    db: &mut PgConnection,
    task: TaskId,
    project: ProjectId,
    source: ViewId,
    recurring: bool,
) -> Result<Vec<Target>> {
    let moves = if recurring {
        let mut moves = repeat::targets(db, task, project).await?;
        moves.retain(|row| row.view != source && row.original != row.target);
        moves
    } else {
        completion(db, task, project, Some(source)).await?
    };
    for row in &moves {
        check_capacity(db, row.view, row.target, project, task).await?;
    }
    Ok(moves)
}

pub(crate) async fn verify(db: &mut PgConnection, task: TaskId, rows: &[Target]) -> Result<()> {
    if rows.is_empty() {
        return Ok(());
    }
    let (views, targets): (Vec<i64>, Vec<i64>) =
        rows.iter().map(|row| (row.view.0, row.target.0)).unzip();
    let matches = sqlx::query_scalar::<_, i64>(
        "SELECT count(*) FROM unnest($2::bigint[], $3::bigint[]) AS changes(vid,bid)
           JOIN task_buckets tb ON tb.project_view_id=changes.vid AND tb.bucket_id=changes.bid
          WHERE tb.task_id=$1",
    )
    .bind(task)
    .bind(views)
    .bind(targets)
    .fetch_one(db)
    .await?;
    if matches != rows.len() as i64 {
        return Err(Problem::conflict());
    }
    Ok(())
}

//! The v2 delete operation is a soft delete. In particular it must never
//! reap the underlying file, history, comments or factual check-ins.
use super::*;
use axum::http::StatusCode;

pub(super) async fn remove(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<TaskId>,
) -> Result<StatusCode> {
    let (mut tx, project) = mutations::begin_task(&app, &actor, id, None).await?;
    crate::notifications::events::deleted(&mut tx, &actor, project, id).await?;
    sqlx::query("DELETE FROM task_positions WHERE task_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM task_buckets WHERE task_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let result = sqlx::query(
        "UPDATE tasks SET deleted_at=clock_timestamp()
        WHERE id=$1 AND project_id=$2 AND deleted_at IS NULL",
    )
    .bind(id)
    .bind(project)
    .execute(&mut *tx)
    .await?;
    if result.rows_affected() != 1 {
        return Err(Problem::conflict());
    }
    sqlx::query("UPDATE projects SET updated=clock_timestamp() WHERE id=$1")
        .bind(project)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

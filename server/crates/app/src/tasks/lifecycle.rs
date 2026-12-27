//! The v2 delete operation is a soft delete. In particular it must never
//! reap the underlying file, history, comments or factual check-ins.
use super::*;
use crate::access::TaskEvent;
use axum::http::{HeaderMap, StatusCode};

pub(super) async fn remove(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<TaskId>,
    headers: HeaderMap,
) -> Result<StatusCode> {
    let (mut tx, project) = mutations::begin_task(&app, &actor, id, None).await?;
    // A client may pin the task revision seen before opening the dialog.
    // Compare under the write lock, before any notifications are generated.
    if let Some(expected) = headers.get("x-astering-task-updated") {
        let updated = sqlx::query_scalar("SELECT updated FROM tasks WHERE id=$1")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        if expected.as_bytes() != stamp(Some(updated)).as_bytes() {
            return Err(Problem::conflict());
        }
    }
    remove_in(&mut tx, &actor, project, id).await?;
    tx.commit().await?;
    app.audit(&actor, TaskEvent::Deleted(id.0));
    Ok(StatusCode::NO_CONTENT)
}

/// Caller holds the project and task write locks and has checked actor access.
pub(crate) async fn remove_in(
    db: &mut PgConnection,
    actor: &dyn Subject,
    project: ProjectId,
    id: TaskId,
) -> Result<()> {
    crate::notifications::events::deleted(db, actor, project, id).await?;
    sqlx::query("DELETE FROM task_positions WHERE task_id=$1")
        .bind(id)
        .execute(&mut *db)
        .await?;
    sqlx::query("DELETE FROM task_buckets WHERE task_id=$1")
        .bind(id)
        .execute(&mut *db)
        .await?;
    let result = sqlx::query(
        "UPDATE tasks SET deleted_at=clock_timestamp()
        WHERE id=$1 AND project_id=$2 AND deleted_at IS NULL",
    )
    .bind(id)
    .bind(project)
    .execute(&mut *db)
    .await?;
    if result.rows_affected() != 1 {
        return Err(Problem::conflict());
    }
    sqlx::query("UPDATE projects SET updated=clock_timestamp() WHERE id=$1")
        .bind(project)
        .execute(&mut *db)
        .await?;
    Ok(())
}

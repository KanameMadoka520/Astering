//! Project moves preserve task identity, file references and the old index.
//! Caller already holds the full set of ordered project, view and task locks.
use super::*;

pub(crate) async fn move_to(db: &mut PgConnection, target: ProjectId, ids: &[i64]) -> Result<()> {
    let first = insertion::reserve(db, target, ids.len() as i64).await?;
    sqlx::query(
        "INSERT INTO task_index_aliases(project_id,index,task_id)
        SELECT project_id,index,id FROM tasks WHERE id=ANY($1) AND index>0
        ON CONFLICT(project_id,index) DO UPDATE SET task_id=excluded.task_id",
    )
    .bind(ids)
    .execute(&mut *db)
    .await?;
    // Reset private boards with the eventual saved-filter synchronization.
    // Taking those row locks here would invert the order of a filter save.
    for sql in [
        "DELETE FROM task_positions p WHERE p.task_id=ANY($1) AND NOT EXISTS (
            SELECT FROM project_views v WHERE v.id=p.project_view_id AND v.project_id < -1)",
        "DELETE FROM task_buckets b WHERE b.task_id=ANY($1) AND NOT EXISTS (
            SELECT FROM project_views v WHERE v.id=b.project_view_id AND v.project_id < -1)",
    ] {
        sqlx::query(sql).bind(ids).execute(&mut *db).await?;
    }
    let changed=sqlx::query("UPDATE tasks t SET project_id=$1,index=$2::bigint+x.n-1,updated=statement_timestamp()
        FROM unnest($3::bigint[]) WITH ORDINALITY AS x(id,n) WHERE t.id=x.id AND t.deleted_at IS NULL")
        .bind(target).bind(first).bind(ids).execute(&mut *db).await?;
    if changed.rows_affected() != ids.len() as u64 {
        return Err(Problem::conflict());
    }
    let done = sqlx::query_scalar::<_, i64>("SELECT id FROM tasks WHERE id=ANY($1) AND done")
        .bind(ids)
        .fetch_all(&mut *db)
        .await?
        .into_iter()
        .collect::<std::collections::BTreeSet<_>>();
    for view in lanes(db, target).await? {
        let mut groups = std::collections::BTreeMap::<i64, Vec<i64>>::new();
        for &id in ids {
            let lane = if done.contains(&id) && view.done_id.0 > 0 {
                view.done_id
            } else {
                view.default_id
            };
            groups.entry(lane.0).or_default().push(id);
        }
        for (lane, tasks) in groups {
            let counts = occupancy(db, view.id, BucketId(lane), target, TaskId(0)).await?;
            require_capacity(counts, tasks.len() as i64)?;
            sqlx::query(
                "INSERT INTO task_buckets (task_id,project_view_id,bucket_id)
                SELECT unnest($1::bigint[]), $2, $3",
            )
            .bind(&tasks)
            .bind(view.id)
            .bind(lane)
            .execute(&mut *db)
            .await?;
        }
    }
    ordering::prepend(db, target, ids, first).await?;
    Ok(())
}

pub(super) async fn patch(
    app: &Application,
    actor: &dyn Subject,
    id: TaskId,
    ops: Vec<Op>,
) -> Result<Value> {
    let mut destination: Option<ProjectId> = None;
    for op in ops
        .iter()
        .filter(|op| op.path == "/project_id" && op.op != "test")
    {
        if destination.is_some() || !matches!(op.op.as_str(), "add" | "replace") {
            return Err(Problem::invalid());
        }
        destination = Some(ProjectId(
            op.value
                .as_i64()
                .filter(|v| *v > 0)
                .ok_or_else(Problem::invalid)?,
        ))
    }
    let (mut tx, source) = replace::lock(app, actor, &[id.0], destination).await?;
    let previous = source[&id.0];
    // Tests on server-generated values before the transfer examine the locked
    // source. A move changes the timestamp, project-local index and view links.
    let mut current = previous;
    let mut source_row = None;
    let mut remaining = Vec::new();
    for op in ops {
        if op.path == "/project_id" {
            if op.op == "test" {
                if op.value.as_i64() != Some(current.0) {
                    return Err(Problem::conflict());
                }
            } else if let Some(target) = destination {
                current = target
            }
        } else if current == previous
            && op.op == "test"
            && matches!(
                op.path.as_str(),
                "/updated" | "/index" | "/positions" | "/buckets"
            )
        {
            if source_row.is_none() {
                source_row = Some(tasks::one(&mut tx, actor, id).await?);
            }
            if source_row.as_ref().and_then(|row| row.pointer(&op.path)) != Some(&op.value) {
                return Err(Problem::conflict());
            }
        } else {
            remaining.push(op);
        }
    }
    let ops = remaining;
    if previous != current {
        move_to(&mut tx, current, &[id.0]).await?;
        sqlx::query("UPDATE projects SET updated=clock_timestamp() WHERE id IN ($1,$2)")
            .bind(previous)
            .bind(current)
            .execute(&mut *tx)
            .await?;
    }
    let mut changes = HttpChanges {
        moved: previous != current,
        ..Default::default()
    };
    let value = apply_edits(app, &mut tx, actor, id, current, ops, Some(&mut changes)).await?;
    if changes.moved {
        task_input::validate_destination(&mut tx, current, &[id.0]).await?;
    }
    let ids = [id.0];
    if changes.moved {
        filters::sync_transferred(&mut tx, app, &ids, &[previous.0, current.0], &ids).await?;
    } else {
        filters::sync_tasks(&mut tx, app, &ids, &[current.0]).await?;
    }
    tx.commit().await?;
    for event in changes.assignments {
        app.audit(actor, event);
    }
    app.audit(actor, TaskEvent::Updated(id.0));
    Ok(value)
}

use super::*;

// Persist only currently visible memberships for backwards compatibility.
// A later grant never relies on this cache. Reads recalculate membership.
pub(super) async fn sync(
    db: &mut PgConnection,
    p: i64,
    rule: &Rule,
    zone: &str,
    projects: Vec<i64>,
) -> Result<()> {
    let views = sqlx::query_as::<_, (i64, i32, i32, i64)>(
        "SELECT id,view_kind,coalesce(bucket_configuration_mode,0),coalesce(default_bucket_id,0)
         FROM project_views WHERE project_id=$1 ORDER BY id FOR UPDATE",
    )
    .bind(p)
    .fetch_all(&mut *db)
    .await?;
    for (view, kind, mode, lane) in views {
        let mut q = QueryBuilder::new(
            "WITH matched AS MATERIALIZED(SELECT t.id FROM tasks t
             WHERE t.deleted_at IS NULL AND t.project_id=ANY(",
        );
        q.push_bind(projects.clone()).push(")");
        rule.apply(&mut q, Some(ViewId(view)), zone)?;
        q.push("), tail AS (SELECT coalesce(max(position),0) last FROM task_positions WHERE project_view_id=").push_bind(view).push(")");
        if kind == 3 && mode == 1 {
            q.push(
                ", lanes AS (INSERT INTO task_buckets(task_id,project_view_id,bucket_id)
            SELECT t.id,",
            )
            .push_bind(view)
            .push(
                ", chosen.id FROM matched t CROSS JOIN
            (SELECT id FROM buckets WHERE project_view_id=",
            )
            .push_bind(view)
            .push(" ORDER BY (id=")
            .push_bind(lane)
            .push(
                ") DESC,position,id LIMIT 1) chosen
            ON CONFLICT(task_id,project_view_id) DO NOTHING)",
            );
        }
        q.push(" INSERT INTO task_positions(task_id,project_view_id,position)
            SELECT t.id,").push_bind(view).push(",tail.last+65536.0*row_number() OVER (ORDER BY t.id)
            FROM matched t CROSS JOIN tail WHERE NOT EXISTS (SELECT FROM task_positions pos WHERE pos.task_id=t.id AND pos.project_view_id=")
            .push_bind(view).push(") ON CONFLICT(task_id,project_view_id) DO NOTHING");
        q.build().execute(&mut *db).await?;
    }
    Ok(())
}
pub(super) async fn remove(db: &mut PgConnection, p: i64) -> Result<()> {
    let ids = sqlx::query_scalar::<_, i64>(
        "SELECT id FROM project_views WHERE project_id=$1 ORDER BY id FOR UPDATE",
    )
    .bind(p)
    .fetch_all(&mut *db)
    .await?;
    for sql in [
        "DELETE FROM task_positions WHERE project_view_id=ANY($1)",
        "DELETE FROM task_buckets WHERE project_view_id=ANY($1)",
        "DELETE FROM buckets WHERE project_view_id=ANY($1)",
        "DELETE FROM project_views WHERE id=ANY($1) AND project_id < -1",
    ] {
        sqlx::query(sql).bind(&ids).execute(&mut *db).await?;
    }
    Ok(())
}

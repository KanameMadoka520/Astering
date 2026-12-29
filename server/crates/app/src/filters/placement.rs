use super::*;

#[derive(sqlx::FromRow)]
struct View {
    id: ViewId,
    view_kind: i32,
    mode: i32,
}

#[derive(sqlx::FromRow)]
struct TaskView {
    #[sqlx(flatten)]
    view: View,
    filters: Value,
    preset: Option<Value>,
    timezone: String,
    projects: Vec<i64>,
}

// Writable real projects and task rows are locked first. Every cross-project
// operation takes filter rows in the same order as a private board edit.
// The reverse lookup only supplies candidates. The placement query checks
// the same effective permission as a read by each saved filter owner.
pub(crate) async fn lock_for_projects(
    db: &mut PgConnection,
    projects: &[i64],
    source: Option<(ProjectId, i64)>,
    transferred: &[i64],
) -> Result<Vec<i64>> {
    let (source, owner) = match source {
        Some((project, owner)) => (Some(from_project(project)?), owner),
        None => (None, 0),
    };
    Ok(sqlx::query_scalar(
        "WITH ancestors AS (
            SELECT DISTINCT ancestor_id FROM project_ancestors WHERE project_id=ANY($1)
         ), candidates AS (
            SELECT p.owner_id AS uid FROM ancestors a JOIN projects p ON p.id=a.ancestor_id
            UNION SELECT up.user_id FROM ancestors a JOIN users_projects up ON up.project_id=a.ancestor_id
            UNION SELECT tm.user_id FROM ancestors a JOIN team_projects tp ON tp.project_id=a.ancestor_id
                  JOIN team_members tm ON tm.team_id=tp.team_id
         ), moved_views AS (
            SELECT project_view_id FROM task_positions WHERE task_id=ANY($4)
            UNION SELECT project_view_id FROM task_buckets WHERE task_id=ANY($4)
         ), boards AS (
            SELECT f.id FROM candidates c JOIN saved_filters f ON f.owner_id=c.uid
            WHERE EXISTS (SELECT FROM project_views v WHERE v.project_id=-f.id-1
                          AND v.view_kind=3 AND v.bucket_configuration_mode=1)
            UNION SELECT id FROM saved_filters WHERE id=$2 AND owner_id=$3
            UNION SELECT f.id FROM moved_views m JOIN project_views v ON v.id=m.project_view_id
                  JOIN saved_filters f ON f.id=-(v.project_id+1) WHERE v.project_id < -1
         )
         SELECT f.id FROM boards s JOIN saved_filters f ON f.id=s.id
         ORDER BY f.id FOR UPDATE OF f",
    )
    .bind(projects)
    .bind(source)
    .bind(owner)
    .bind(transferred)
    .fetch_all(db)
    .await?)
}

pub(crate) async fn sync_tasks(
    db: &mut PgConnection,
    app: &Application,
    ids: &[i64],
    projects: &[i64],
) -> Result<()> {
    sync_transferred(db, app, ids, projects, &[]).await
}

pub(crate) async fn sync_transferred(
    db: &mut PgConnection,
    app: &Application,
    ids: &[i64],
    projects: &[i64],
    transferred: &[i64],
) -> Result<()> {
    let locked = lock_for_projects(db, projects, None, transferred).await?;
    if !transferred.is_empty() {
        // A transfer resets saved placement like .81. A concurrent filter
        // save may be assigning these same row keys, so reset them only
        // after locking all affected filters, including historical owners.
        sqlx::query(
            "WITH positions AS (
                DELETE FROM task_positions p USING project_views v
                WHERE p.task_id=ANY($1) AND p.project_view_id=v.id AND v.project_id < -1
             )
             DELETE FROM task_buckets b USING project_views v
             WHERE b.task_id=ANY($1) AND b.project_view_id=v.id AND v.project_id < -1",
        )
        .bind(transferred)
        .execute(&mut *db)
        .await?;
    }
    sync_tasks_locked(db, app, ids, projects, &locked, None).await
}

pub(crate) async fn sync_tasks_locked(
    db: &mut PgConnection,
    app: &Application,
    ids: &[i64],
    projects: &[i64],
    locked: &[i64],
    source: Option<ViewId>,
) -> Result<()> {
    if locked.is_empty() || ids.is_empty() {
        return Ok(());
    }
    let views = sqlx::query_as::<_, TaskView>(const_str::concat!(
        "WITH owners AS (
            SELECT DISTINCT f.owner_id FROM saved_filters f WHERE f.id=ANY($1) AND f.owner_id>0
         ), eligible AS (
            SELECT o.owner_id,coalesce(u.timezone,'') AS timezone,ARRAY(
                SELECT project_id FROM (",
        const_str::replace!(astering_project_core::GRANTS, "$1", "o.owner_id"),
        ") AS scope(project_id,permission) WHERE project_id=ANY($2) AND permission BETWEEN 0 AND 2
            ) AS projects FROM owners o JOIN users u ON u.id=o.owner_id
         )
         SELECT v.id,v.view_kind,1 AS mode,v.filter AS preset,f.filters,e.timezone,e.projects
         FROM saved_filters f JOIN eligible e ON e.owner_id=f.owner_id
         JOIN project_views v ON v.project_id=-f.id-1
         WHERE f.id=ANY($1) AND cardinality(e.projects)>0 AND v.id IS DISTINCT FROM $3
           AND v.view_kind=3 AND v.bucket_configuration_mode=1 ORDER BY v.id"
    ))
    .bind(locked)
    .bind(projects)
    .bind(source)
    .fetch_all(&mut *db)
    .await?;
    let site = app.0.timezone.parse().map_err(|_| Problem::invalid())?;
    for row in views {
        // A legacy or invalid private filter must not stop another person's
        // task edit. Only the local parse is optional. Database errors still
        // roll back the mutation and all of its placements.
        let Ok(rule) = serde_json::from_value::<Rule>(row.filters) else {
            continue;
        };
        // PostgreSQL text parameters cannot carry NULs from a legacy JSON
        // record, even when the rule's syntax is otherwise well formed.
        if rule.s.contains('\0')
            || rule.filter.contains('\0')
            || row.preset.as_ref().is_some_and(|preset| {
                ["s", "filter"].iter().any(|key| {
                    preset[*key]
                        .as_str()
                        .is_some_and(|text| text.contains('\0'))
                })
            })
        {
            continue;
        }
        let zone = tasks::account_zone(&row.timezone, site).name();
        let Ok(mut matched) = matching(&row.view, &rule, zone, row.projects, Some(ids)) else {
            continue;
        };
        if let Some(preset) = row.preset
            && crate::board::apply_filter(&mut matched, &preset, row.view.id, zone).is_err()
        {
            continue;
        }
        persist(db, &row.view, matched).await?;
    }
    Ok(())
}

// Persist currently visible memberships for backwards compatibility. Reads
// still recalculate membership so a later permission change is respected.
pub(super) async fn sync(
    db: &mut PgConnection,
    p: i64,
    rule: &Rule,
    zone: &str,
    projects: Vec<i64>,
) -> Result<()> {
    let views = sqlx::query_as::<_, View>(
        "SELECT id,view_kind,coalesce(bucket_configuration_mode,0) AS mode
         FROM project_views WHERE project_id=$1 ORDER BY id FOR UPDATE",
    )
    .bind(p)
    .fetch_all(&mut *db)
    .await?;
    for view in views {
        let matched = matching(&view, rule, zone, projects.clone(), None)?;
        persist(db, &view, matched).await?;
    }
    Ok(())
}

fn matching(
    view: &View,
    rule: &Rule,
    zone: &str,
    projects: Vec<i64>,
    ids: Option<&[i64]>,
) -> Result<QueryBuilder<Postgres>> {
    let mut q = QueryBuilder::new(
        "WITH matched AS (SELECT t.id,coalesce(t.done,false) AS done FROM tasks t
         WHERE t.deleted_at IS NULL AND t.project_id=ANY(",
    );
    q.push_bind(projects).push(")");
    if let Some(ids) = ids {
        q.push(" AND t.id=ANY(").push_bind(ids.to_vec()).push(")");
    }
    rule.apply(&mut q, Some(view.id), zone)?;
    Ok(q)
}

async fn persist(db: &mut PgConnection, view: &View, mut q: QueryBuilder<Postgres>) -> Result<()> {
    q.push("), target_view AS (SELECT id,default_bucket_id,done_bucket_id FROM project_views WHERE id=")
        .push_bind(view.id).push("), tail AS (SELECT coalesce(max(position),0) AS last FROM task_positions
            WHERE project_view_id=(SELECT id FROM target_view))");
    if view.view_kind == 3 && view.mode == 1 {
        q.push(
            ", lanes AS (INSERT INTO task_buckets(task_id,project_view_id,bucket_id)
             SELECT t.id,v.id,CASE WHEN t.done THEN coalesce(done.id,stored.bucket_id,fallback.id)
                                  WHEN stored.bucket_id IS DISTINCT FROM done.id
                                       THEN coalesce(stored.bucket_id,fallback.id)
                                  ELSE fallback.id END
             FROM matched t CROSS JOIN target_view v
             CROSS JOIN LATERAL (SELECT b.id FROM buckets b WHERE b.project_view_id=v.id
                 ORDER BY (b.id=coalesce(v.default_bucket_id,0)) DESC,b.position,b.id LIMIT 1) fallback
             LEFT JOIN buckets done ON done.project_view_id=v.id AND done.id=v.done_bucket_id
             LEFT JOIN task_buckets stored ON stored.task_id=t.id AND stored.project_view_id=v.id
             ON CONFLICT(task_id,project_view_id) DO UPDATE SET bucket_id=excluded.bucket_id
             WHERE task_buckets.bucket_id IS DISTINCT FROM excluded.bucket_id)",
        );
    }
    q.push(" INSERT INTO task_positions(task_id,project_view_id,position)
        SELECT t.id,v.id,tail.last+65536.0*row_number() OVER (ORDER BY t.id)
        FROM matched t CROSS JOIN target_view v CROSS JOIN tail
        WHERE NOT EXISTS (SELECT FROM task_positions pos WHERE pos.task_id=t.id AND pos.project_view_id=v.id)
        ON CONFLICT(task_id,project_view_id) DO NOTHING");
    q.build().execute(db).await?;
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

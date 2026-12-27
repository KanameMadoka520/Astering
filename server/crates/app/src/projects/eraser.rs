//! Deleting a project is an explicit, permanent operation. Ordinary task
//! deletion keeps the recoverable .81 tombstone until the retention job runs.
//! Both paths must commit before releasing a single filesystem reference.
use super::*;
use crate::{
    access::{Access, Tx},
    drive,
};
use axum::http::{HeaderMap, StatusCode, header::IF_MATCH};
use sha2::{Digest, Sha256};

mod expiry;

const DEFAULT: Problem = Problem::Request(
    StatusCode::PRECONDITION_FAILED,
    3012,
    "This project cannot be deleted because it is the default project of a user.",
);

/// Traversal comes from the actual hierarchy. Cross-check the ACL closure on
/// both sides: neither a stale extra edge nor a missing edge may cause deletion
/// of the wrong subtree. UNION also terminates if old records contain a cycle.
#[derive(sqlx::FromRow, PartialEq)]
struct Branch {
    descendants: Vec<i64>,
    scope: Vec<i64>,
    valid: bool,
}
impl Branch {
    async fn read(db: &mut PgConnection, root: ProjectId) -> Result<Self> {
        let branch: Self = sqlx::query_as(include_str!("eraser/branch.sql"))
            .bind(root)
            .fetch_one(db)
            .await?;
        if !branch.valid || branch.descendants.binary_search(&root.0).is_err() {
            return Err(Problem::conflict());
        }
        Ok(branch)
    }
    async fn lock(db: &mut PgConnection, root: ProjectId) -> Result<Self> {
        let before = Self::read(db, root).await?;
        let ids = sqlx::query_scalar::<_, i64>(
            "SELECT id FROM projects WHERE id=ANY($1) ORDER BY id FOR UPDATE",
        )
        .bind(&before.scope)
        .fetch_all(&mut *db)
        .await?;
        if ids != before.scope || before != Self::read(db, root).await? {
            return Err(Problem::conflict());
        }
        Ok(before)
    }
}

async fn begin(app: &Application, actor: &SharedActor, root: ProjectId) -> Result<(Tx, Vec<i64>)> {
    if root.0 <= 0 {
        return Err(Problem::denied());
    }
    let mut tx = match actor {
        SharedActor::Human(user) => app.0.auth.begin_authorized(&user.0).await?,
        SharedActor::Key(key) => {
            let mut tx = app.0.pool.begin().await?;
            key.revalidate(&mut tx, true).await?;
            tx
        }
        SharedActor::Link(_) => app.0.pool.begin().await?,
    };
    if Access::load(&mut tx, actor).await?.permission(root)? != 2 {
        return Err(Problem::denied());
    }
    let branch = Branch::lock(&mut tx, root).await?;
    match actor {
        SharedActor::Human(user) => user.0.revalidate(&mut tx).await?,
        SharedActor::Key(key) => key.revalidate(&mut tx, false).await?,
        SharedActor::Link(link) => {
            // Mirrors .81 ProjectDeleteSharedAdminOnlyCascadesLockedSubtree.
            // A root admin link can only request that exact root.
            if link.current(&mut tx, true).await? != (root.0, 2) {
                return Err(Problem::denied());
            }
        }
    }
    if !matches!(actor, SharedActor::Link(_)) {
        let acl = Access::load(&mut tx, actor).await?;
        for &id in &branch.descendants {
            if acl.permission(ProjectId(id))? != 2 {
                return Err(Problem::denied());
            }
        }
    }
    // Preference writes lock user -> project. Do not deadlock a user changing
    // their default while we already own the project locks. A 409 is retryable.
    let defaults: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT u.id,p.owner_id FROM users u JOIN projects p ON p.id=u.default_project_id
         WHERE p.id=ANY($1) ORDER BY u.id FOR NO KEY UPDATE OF u NOWAIT",
    )
    .bind(&branch.descendants)
    .fetch_all(&mut *tx)
    .await?;
    if defaults
        .iter()
        .any(|&(user, owner)| user == owner && user != actor.id())
    {
        return Err(DEFAULT);
    }
    Ok((tx, branch.descendants))
}

/// The same authorized subtree drives the preview and the final DELETE.
/// Bind the confirmation to the administrator and to the exact membership,
/// titles, parents, task revisions and version set. No task text is returned.
async fn impact(
    db: &mut PgConnection,
    user: i64,
    root: ProjectId,
    projects: &[i64],
) -> Result<(Value, String)> {
    let rows: Vec<Value> = sqlx::query_scalar(include_str!("eraser/impact.sql"))
        .bind(projects)
        .fetch_all(db)
        .await?;
    if rows.len() != projects.len() {
        return Err(Problem::conflict());
    }
    let mut hash = Sha256::new();
    hash.update(user.to_be_bytes());
    hash.update(root.0.to_be_bytes());
    let mut list = Vec::with_capacity(rows.len());
    for mut item in rows {
        hash.update(item.to_string().as_bytes());
        if let Some(fields) = item.as_object_mut() {
            fields.remove("task_revision");
            fields.remove("version_revision");
            fields.remove("project_revision");
        }
        list.push(item);
    }
    let tag = format!("\"{:x}\"", hash.finalize());
    Ok((json!({"projects":list,"etag":tag}), tag))
}

pub(super) async fn preview(
    State(app): State<Application>,
    actor: Actor,
    Path(root): Path<ProjectId>,
) -> Result<Json<Value>> {
    let actor = SharedActor::Human(actor);
    let (mut tx, projects) = begin(&app, &actor, root).await?;
    let (summary, _) = impact(&mut tx, actor.id(), root, &projects).await?;
    tx.commit().await?;
    Ok(Json(summary))
}

pub(super) async fn remove(
    State(app): State<Application>,
    actor: SharedActor,
    Path(root): Path<ProjectId>,
    headers: HeaderMap,
) -> Result<StatusCode> {
    let (mut tx, projects) = begin(&app, &actor, root).await?;
    let files =
        Application::erase_locked_projects(&mut tx, &projects, Some((actor.id(), root, &headers)))
            .await?;
    tx.commit().await?;
    app.audit(&actor, Activity::ProjectDeleted(root.0));
    drive::reap_attachments(&app, &files).await;
    Ok(StatusCode::NO_CONTENT)
}

impl Application {
    /// Call only after checking a complete project forest, locking it in ID
    /// order, and revalidating the user's authority or the retirement policy.
    /// HTTP removal always forwards the confirmation, including absent tags.
    /// Return file references for disposal *after* the transaction commits.
    pub(crate) async fn erase_locked_projects(
        db: &mut PgConnection,
        projects: &[i64],
        confirmation: Option<(i64, ProjectId, &HeaderMap)>,
    ) -> Result<Vec<i64>> {
        for lock in [
            "SELECT id FROM project_views WHERE project_id=ANY($1) ORDER BY id FOR UPDATE",
            "SELECT id FROM buckets WHERE project_view_id IN(SELECT id FROM project_views WHERE project_id=ANY($1)) ORDER BY id FOR UPDATE",
        ] {
            sqlx::query(lock).bind(projects).execute(&mut *db).await?;
        }
        let tasks: Vec<i64> = sqlx::query_scalar(
            "SELECT id FROM tasks WHERE project_id=ANY($1) ORDER BY id FOR UPDATE",
        )
        .bind(projects)
        .fetch_all(&mut *db)
        .await?;
        // Legacy callers may omit If-Match. Never accept a malformed tag,
        // a wildcard or a different preview from the interactive application.
        if let Some((user, root, headers)) = confirmation
            && let Some(expected) = headers.get(IF_MATCH)
        {
            let (_, tag) = impact(db, user, root, projects).await?;
            if expected.as_bytes() != tag.as_bytes()
                || headers.get_all(IF_MATCH).iter().count() != 1
            {
                return Err(Problem::conflict());
            }
        }
        let mut files = purge(db, &tasks).await?;
        let (removed, released): (Vec<i64>, Vec<i64>) =
            sqlx::query_as(include_str!("eraser/projects.sql"))
                .bind(projects)
                .fetch_one(&mut *db)
                .await?;
        if removed != projects {
            return Err(Problem::conflict());
        }
        files.extend(released);
        files.sort_unstable();
        files.dedup();
        Ok(files)
    }
}

/// Call only with ordered project gates and a freshly checked, locked task set.
/// IDs must be selected by the database rather than supplied by the request.
async fn purge(db: &mut PgConnection, tasks: &[i64]) -> Result<Vec<i64>> {
    if tasks.is_empty() {
        return Ok(vec![]);
    }
    let (removed, files): (Vec<i64>, Vec<i64>) = sqlx::query_as(include_str!("eraser/tasks.sql"))
        .bind(tasks)
        .fetch_one(db)
        .await?;
    if removed != tasks {
        return Err(Problem::conflict());
    }
    Ok(files)
}

//! Changes to ancestry can change access to every task below the moved project.
//! Lock the relevant rows in the same order as grants and regular writes. Check
//! the closure again after waiting so a concurrent move cannot widen our write.
use super::*;
use crate::access::{Access, Tx};
use axum::http::StatusCode;

async fn scope(db: &mut PgConnection, root: ProjectId, target: i64) -> Result<Vec<i64>> {
    Ok(sqlx::query_scalar(
        "SELECT ancestor_id AS id FROM project_ancestors WHERE project_id IN ($1,$2)
         UNION SELECT project_id FROM project_ancestors WHERE ancestor_id=$1 ORDER BY id",
    )
    .bind(root)
    .bind(target)
    .fetch_all(db)
    .await?)
}

pub(super) async fn lock(
    app: &Application,
    actor: &Actor,
    id: ProjectId,
    target: i64,
) -> Result<Tx> {
    if target < 0 {
        return Err(Problem::Request(
            StatusCode::PRECONDITION_FAILED,
            3009,
            "Invalid parent project.",
        ));
    }
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    let acl = Access::load(&mut tx, actor).await?;
    if acl.permission(id)? < 1 {
        return Err(Problem::denied());
    }
    if target > 0 {
        let same: bool = sqlx::query_scalar(
            "SELECT parent_project_id IS NOT DISTINCT FROM $2 FROM projects WHERE id=$1",
        )
        .bind(id)
        .bind(target)
        .fetch_one(&mut *tx)
        .await?;
        if !same && (acl.permission(id)? != 2 || acl.permission(ProjectId(target))? != 2) {
            return Err(Problem::denied());
        }
    }
    let ids = scope(&mut tx, id, target).await?;
    let locked: Vec<i64> =
        sqlx::query_scalar("SELECT id FROM projects WHERE id=ANY($1) ORDER BY id FOR UPDATE")
            .bind(&ids)
            .fetch_all(&mut *tx)
            .await?;
    if ids.binary_search(&id.0).is_err()
        || ids != locked
        || ids != scope(&mut tx, id, target).await?
    {
        return Err(Problem::conflict());
    }
    actor.0.revalidate(&mut tx).await?;
    if Access::load(&mut tx, actor).await?.permission(id)? < 1 {
        return Err(Problem::denied());
    }
    Ok(tx)
}

pub(super) async fn apply(
    db: &mut PgConnection,
    actor: &Actor,
    id: ProjectId,
    (prev, next): (i64, i64),
    (archived, archive): (bool, bool),
) -> Result<()> {
    if archived && archive {
        return Err(Problem::Request(
            StatusCode::PRECONDITION_FAILED,
            3008,
            "This project is archived. Editing or creating new tasks is not possible.",
        ));
    }
    if prev != next {
        let grants = Access::load(db, actor).await?;
        if grants.permission(id)? != 2 || (next > 0 && grants.permission(ProjectId(next))? != 2) {
            return Err(Problem::denied());
        }
        if next == id.0 {
            return Err(Problem::Request(
                StatusCode::PRECONDITION_FAILED,
                3010,
                "This project cannot be a child of itself.",
            ));
        }
        if next>0 && sqlx::query_scalar::<_,bool>("SELECT exists(SELECT 1 FROM project_ancestors WHERE ancestor_id=$1 AND project_id=$2)")
            .bind(id).bind(next).fetch_one(&mut *db).await?{
            return Err(Problem::Request(StatusCode::PRECONDITION_FAILED,3011,"This project cannot have a cyclic relationship to a parent project."))
        }
    }
    if next > 0
        && (prev != next || archived && !archive)
        && sqlx::query_scalar::<_, bool>("SELECT is_archived FROM projects WHERE id=$1")
            .bind(next)
            .fetch_optional(&mut *db)
            .await?
            .unwrap_or(prev != next)
    {
        return Err(Problem::Request(
            StatusCode::PRECONDITION_FAILED,
            3016,
            "The parent project is archived. Un-archive the parent project first.",
        ));
    }
    if archive != archived {
        if archive && sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT 1 FROM projects p JOIN users u ON u.default_project_id=p.id AND p.owner_id=u.id WHERE p.id=$1)")
            .bind(id).fetch_one(&mut *db).await?{
            return Err(Problem::Request(StatusCode::PRECONDITION_FAILED,3013,"This project cannot be archived because it is the default project of a user."))
        }
        sqlx::query("WITH changed AS (
            UPDATE projects SET is_archived=$2,updated=now() WHERE is_archived<>$2
            AND id IN (SELECT project_id FROM project_ancestors WHERE ancestor_id=$1) RETURNING id)
            INSERT INTO project_lifecycle_events(project_id,kind,occurred_at)
            SELECT id,CASE WHEN $2 THEN 'archived' ELSE 'unarchived' END,now() FROM changed ORDER BY id")
            .bind(id).bind(archive).execute(&mut *db).await?;
    }
    if prev != next {
        move_branch(db, id, next).await?;
    }
    Ok(())
}

async fn move_branch(db: &mut PgConnection, id: ProjectId, next: i64) -> Result<()> {
    let before: Vec<i64> = sqlx::query_scalar(
        "WITH parents AS (
        SELECT ancestor_id AS id FROM project_ancestors WHERE project_id=$1 AND depth>0)
        SELECT owner_id FROM projects JOIN parents USING(id)
        UNION SELECT user_id FROM users_projects up JOIN parents p ON up.project_id=p.id
        UNION SELECT user_id FROM team_projects tp JOIN team_members tm USING(team_id)
        JOIN parents p ON tp.project_id=p.id",
    )
    .bind(id)
    .fetch_all(&mut *db)
    .await?;
    // Remove only links crossing the cut. Internal paths remain untouched.
    sqlx::query("DELETE FROM project_ancestors edge USING project_ancestors up,project_ancestors down
        WHERE up.project_id=$1 AND up.depth>0 AND down.ancestor_id=$1 AND edge.ancestor_id=up.ancestor_id AND edge.project_id=down.project_id")
        .bind(id).execute(&mut *db).await?;
    if next > 0 {
        sqlx::query(
            "INSERT INTO project_ancestors(ancestor_id,project_id,depth)
            SELECT up.ancestor_id,down.project_id,up.depth+1+down.depth FROM project_ancestors up
            CROSS JOIN project_ancestors down WHERE up.project_id=$1 AND down.ancestor_id=$2",
        )
        .bind(next)
        .bind(id)
        .execute(&mut *db)
        .await?;
    }
    sqlx::query("UPDATE projects SET parent_project_id=NULLIF($1::bigint,0) WHERE id=$2")
        .bind(next)
        .bind(id)
        .execute(&mut *db)
        .await?;
    for chunk in before.chunks(128) {
        crate::collaboration::cleanup(db, chunk, &[id.0]).await?;
    }
    Ok(())
}

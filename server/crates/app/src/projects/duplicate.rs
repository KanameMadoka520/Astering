//! Duplicate a single project's active graph. Staging and committing are
//! distinct so large file copies do not block writers on the source project.
use super::*;
use crate::object::NamedJson;
use crate::{
    access::Access,
    drive::project_copy::{self, ProjectCopies},
};
use axum::http::{HeaderMap, StatusCode};
use serde::Deserialize;

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Target {
    parent_project_id: i64,
    duplicate_shares: bool,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
}

async fn validate(
    db: &mut PgConnection,
    actor: &AccountActor,
    source: ProjectId,
    parent: Option<ProjectId>,
) -> Result<()> {
    let scope = Access::load(db, actor).await?;
    scope.permission(source)?;
    if let Some(target) = parent
        && scope.permission(target)? < 1
    {
        return Err(Problem::denied());
    }
    Ok(())
}

async fn lock(
    db: &mut PgConnection,
    actor: &AccountActor,
    source: ProjectId,
    parent: Option<ProjectId>,
) -> Result<()> {
    validate(db, actor, source, parent).await?;
    sqlx::query("SELECT id FROM projects WHERE id IN (SELECT ancestor_id FROM project_ancestors WHERE project_id=$1 OR project_id=$2)
        ORDER BY id FOR UPDATE").bind(source).bind(parent).execute(&mut *db).await?;
    validate(db, actor, source, parent).await?;
    if let Some(target) = parent {
        let archived:bool=sqlx::query_scalar("SELECT EXISTS(SELECT FROM project_ancestors a JOIN projects p ON p.id=a.ancestor_id WHERE a.project_id=$1 AND p.is_archived)")
            .bind(target).fetch_one(&mut *db).await?;
        if archived {
            return Err(Problem::Request(
                StatusCode::PRECONDITION_FAILED,
                3008,
                "The destination is archived.",
            ));
        }
    }
    sqlx::query("SELECT id FROM project_views WHERE project_id=$1 ORDER BY id FOR UPDATE")
        .bind(source)
        .execute(db)
        .await?;
    Ok(())
}
async fn share(
    db: &mut PgConnection,
    app: &Application,
    actor: &AccountActor,
    src: ProjectId,
    dest: ProjectId,
) -> Result<()> {
    // Never duplicate the explicit bot grant created above. It must remain
    // a single revocable admin share even if the source held a lower grant.
    // Do not turn inherited access into permanent grants or copy a public URL.
    sqlx::query("WITH direct AS (
        INSERT INTO users_projects(project_id,user_id,permission,created,updated)
        SELECT $2,user_id,permission,now(),now() FROM users_projects WHERE project_id=$1 AND permission BETWEEN 0 AND 2
            AND user_id IS DISTINCT FROM $3::bigint)
        INSERT INTO team_projects(project_id,team_id,permission,created,updated)
        SELECT $2,team_id,permission,now(),now() FROM team_projects WHERE project_id=$1 AND permission BETWEEN 0 AND 2")
        .bind(src).bind(dest).bind(edit::Creator::from_actor(actor).bot).execute(&mut *db).await?;
    let ids=sqlx::query_scalar::<_,i64>("SELECT id FROM link_shares WHERE project_id=$1 AND permission BETWEEN 0 AND 2 ORDER BY id FOR SHARE")
        .bind(src).fetch_all(&mut *db).await?;
    if !ids.is_empty() {
        let mut keys = Vec::with_capacity(ids.len());
        for _ in &ids {
            keys.push(app.0.auth.prepare_link(String::new()).await?.0)
        }
        sqlx::query("INSERT INTO link_shares(project_id,hash,name,permission,sharing_type,password,shared_by_id,created,updated)
            SELECT $1,k.new_key,s.name,s.permission,s.sharing_type,s.password,$2,now(),now()
            FROM link_shares s JOIN unnest($3::bigint[],$4::text[]) k(src,new_key) ON s.id=k.src WHERE s.project_id=$5")
            .bind(dest).bind(actor.id()).bind(ids).bind(keys).bind(src).execute(db).await?;
    }
    Ok(())
}

pub(super) async fn copy(
    State(app): State<Application>,
    actor: AccountActor,
    Path(src): Path<ProjectId>,
    headers: HeaderMap,
    NamedJson(input): NamedJson<Target>,
) -> Result<(StatusCode, Json<Value>)> {
    if src.0 <= 0 || input.parent_project_id < 0 {
        return Err(Problem::invalid());
    }
    let parent = (input.parent_project_id > 0).then_some(ProjectId(input.parent_project_id));
    let batch = ProjectCopies::stage(&app, &actor, src, parent).await?;
    let mut tx = actor.begin(&app).await?;
    lock(&mut tx, &actor, src, parent).await?;
    actor.revalidate(&mut tx).await?;
    if let Some(version) = headers.get("x-astering-project-updated") {
        let current = sqlx::query_scalar::<_, Option<chrono::NaiveDateTime>>(
            "SELECT updated FROM projects WHERE id=$1",
        )
        .bind(src)
        .fetch_one(&mut *tx)
        .await?;
        if version.to_str().ok() != Some(stamp(current).as_str()) {
            return Err(Problem::conflict());
        }
    }
    let files = batch.persist(&mut tx, &actor).await?;
    let creator = edit::Creator::from_actor(&actor);
    let dest=sqlx::query_scalar::<_,ProjectId>(
        "INSERT INTO projects(title,owner_id,description,identifier,hex_color,
         background_file_id,background_blur_hash,position,parent_project_id,is_archived,is_completed,completed_at,created,updated)
         SELECT left(title,238)||' - duplicate',$2,description,'',hex_color,$3,background_blur_hash,0,$4,is_archived,is_completed,completed_at,now(),now()
         FROM projects WHERE id=$1 RETURNING id")
         .bind(src).bind(creator.owner).bind(files.background).bind(parent).fetch_one(&mut *tx).await?;
    creator.grant(&mut tx, dest).await?;
    edit::init_tree(&mut tx, dest, parent.map(|p| p.0)).await?;
    if input.duplicate_shares {
        share(&mut tx, &app, &actor, src, dest).await?
    }
    let task_uids = if tx.server_version_num().is_some_and(|v| v >= 130_000) {
        None
    } else {
        // PostgreSQL <13 does not provide gen_random_uuid in core. The source
        // project is already locked. Use the same UUIDs as ordinary inserts,
        // in a single array parameter instead of issuing a query per task.
        let count = sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM tasks WHERE project_id=$1 AND deleted_at IS NULL",
        )
        .bind(src)
        .fetch_one(&mut *tx)
        .await?;
        Some(
            (0..count)
                .map(|_| uuid::Uuid::new_v4().to_string())
                .collect::<Vec<_>>(),
        )
    };
    const GRAPH: &str = include_str!("duplicate/graph.sql");
    const LEGACY: &str = const_str::replace!(
        GRAPH,
        "gen_random_uuid()::text",
        "($6::text[])[tt.num::int]"
    );
    let mut statement =
        sqlx::query_as::<_, (i64, i64, i64, i64)>(if task_uids.is_some() { LEGACY } else { GRAPH })
            .bind(src)
            .bind(dest)
            .bind(actor.id())
            .bind(files.originals)
            .bind(files.copies);
    if let Some(keys) = task_uids {
        statement = statement.bind(keys);
    }
    let map = statement.fetch_all(&mut *tx).await?;
    project_copy::rebase(
        &app,
        &mut tx,
        dest,
        map.into_iter()
            .map(|(a, b, c, d)| ((a, b), (c, d)))
            .collect(),
    )
    .await?;
    actor.revalidate(&mut tx).await?;
    batch.commit(tx).await?;
    edit::audit_created(&app, &actor, dest);
    let Json(mut data) = edit::response(&app, &actor, dest).await?;
    data.as_object_mut().unwrap().remove("$schema");
    let mut body = json!({"duplicated_project":data});
    if parent.is_some() {
        body["parent_project_id"] = input.parent_project_id.into()
    }
    if input.duplicate_shares {
        body["duplicate_shares"] = true.into()
    }
    Ok((StatusCode::CREATED, app.envelope("ProjectDuplicate", body)))
}

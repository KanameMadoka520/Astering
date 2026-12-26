//! Access to a background follows the project, never the owner's Drive.
use super::*;
use axum::extract::Multipart;

const NO_BACKGROUND: Problem =
    Problem::Request(StatusCode::NOT_FOUND, 3015, "Project background not found");

pub(super) async fn download(
    State(app): State<Application>,
    actor: crate::access::SharedActor,
    Path(id): Path<ProjectId>,
    headers: HeaderMap,
) -> Result<Response> {
    let (mut tx, scope) = app.snapshot(&actor).await?;
    scope.permission(id)?;
    let item = sqlx::query_as::<_, File>(
        "SELECT f.id,f.name,COALESCE(f.mime,'') mime,f.size,f.created
        FROM projects p JOIN files f ON f.id=p.background_file_id
        LEFT JOIN drive_files d ON d.file_id=f.id WHERE p.id=$1 AND NOT COALESCE(d.purging,false)",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(NO_BACKGROUND)?;
    tx.commit().await?;
    blob::download(&app.0.drive, item, headers).await
}

pub(super) async fn upload(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<ProjectId>,
    headers: HeaderMap,
    form: Multipart,
) -> Result<Response> {
    // Reject non-writers before receiving files, then recheck after decoding.
    let (tx, scope) = app.snapshot(&actor).await?;
    if scope.permission(id)? < 1 {
        return Err(Problem::denied());
    }
    tx.commit().await?;
    let (mut stage, hash) = upload::picture(&app, form, &headers, images::Use::Background).await?;
    let mut tx = app.write(&actor, id).await?;
    app.0.drive.check_background(&mut tx, id, &headers).await?;
    stage.save(&mut tx, actor.id()).await?;
    set(&mut tx, id, stage.file.id, &hash).await?;
    stage.pending.commit();
    tx.commit().await?;
    crate::projects::project_response(&app, &actor, id).await
}

pub(super) async fn remove(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<ProjectId>,
    headers: HeaderMap,
) -> Result<Response> {
    let mut tx = app.write(&actor, id).await?;
    app.0.drive.check_background(&mut tx, id, &headers).await?;
    set(&mut tx, id, 0, "").await?;
    tx.commit().await?;
    crate::projects::project_response(&app, &actor, id).await
}

pub(super) async fn set(
    db: &mut PgConnection,
    id: ProjectId,
    file_id: i64,
    hash: &str,
) -> Result<()> {
    sqlx::query(
        "UPDATE projects SET background_file_id=$2,background_blur_hash=$3,updated=$4 WHERE id=$1",
    )
    .bind(id)
    .bind(file_id)
    .bind(hash)
    .bind(Utc::now().naive_utc())
    .execute(db)
    .await?;
    Ok(())
}

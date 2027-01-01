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
    scope.read_one(id)?;
    let item = sqlx::query_as::<_, File>(
        "SELECT f.id,f.name,COALESCE(f.mime,'') mime,f.size,f.created
        FROM projects p JOIN files f ON f.id=p.background_file_id
        LEFT JOIN drive_files d ON d.file_id=f.id WHERE p.id=$1 AND NOT COALESCE(d.purging,false)",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(NO_BACKGROUND)?;
    let provider = app.0.drive.unsplash.as_ref();
    let photo = if provider.is_some() {
        sqlx::query_scalar::<_,String>("SELECT unsplash_id FROM unsplash_photos WHERE file_id=$1 AND unsplash_id IS NOT NULL ORDER BY id LIMIT 1")
            .bind(item.id).fetch_optional(&mut *tx).await?
    } else {
        None
    };
    tx.commit().await?;
    let response = blob::display(&app.0.drive, item, headers).await?;
    if let (Some(provider), Some(photo)) = (provider, photo) {
        provider.viewed(&photo)
    }
    Ok(response)
}

pub(super) async fn upload(
    State(app): State<Application>,
    actor: AccountActor,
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
    stage
        .save(&mut tx, actor.id(), upload::Origin::Project(id))
        .await?;
    let released = set(&mut tx, id, stage.file.id, &hash).await?;
    actor.revalidate(&mut tx).await?;
    blob::commit_files(tx, || stage.pending.commit()).await?;
    reap_attachments(&app, &released).await;
    crate::projects::background_response(&app, &actor, id).await
}

pub(super) async fn remove(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<ProjectId>,
    headers: HeaderMap,
) -> Result<Response> {
    let mut tx = app.write(&actor, id).await?;
    app.0.drive.check_background(&mut tx, id, &headers).await?;
    let released = set(&mut tx, id, 0, "").await?;
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    reap_attachments(&app, &released).await;
    crate::projects::background_response(&app, &actor, id).await
}

pub(super) async fn set(
    db: &mut PgConnection,
    id: ProjectId,
    file_id: i64,
    hash: &str,
) -> Result<Vec<i64>> {
    // An Unsplash image is a standalone original, not a Drive item.
    // Release only proven previous provider files, and only after commit.
    let released = sqlx::query_scalar(
        "SELECT p.background_file_id FROM projects p WHERE p.id=$1
        AND p.background_file_id>0 AND p.background_file_id<>$2
        AND EXISTS(SELECT FROM unsplash_photos s WHERE s.file_id=p.background_file_id)",
    )
    .bind(id)
    .bind(file_id)
    .fetch_all(&mut *db)
    .await?;
    sqlx::query(
        "UPDATE projects SET background_file_id=$2,background_blur_hash=$3,updated=$4 WHERE id=$1",
    )
    .bind(id)
    .bind(file_id)
    .bind(hash)
    .bind(Utc::now().naive_utc())
    .execute(db)
    .await?;
    Ok(released)
}

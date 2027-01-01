//! Chat originals can be shared with authorized task readers through an
//! attachment link. File ownership stays with the original Drive account.
use super::*;
use astering_conversations::ChatImage;

pub(crate) async fn revision(
    app: &Application,
    db: &mut PgConnection,
    actor: &Actor,
    source: &ChatImage,
) -> Result<i64> {
    if !app.0.drive.attachments {
        return Err(Problem::denied());
    }
    let item = owned(db, actor.id(), source.file_id(), true).await?;
    item.available()?;
    item.file.check(app)?;
    if item.file.size != source.size() || item.file.mime != source.mime() {
        return Err(Problem::conflict());
    }
    Ok(item.revision)
}

pub(crate) async fn attach(
    db: &mut PgConnection,
    actor: &Actor,
    task: TaskId,
    source: &ChatImage,
    revision: i64,
) -> Result<(i64, bool)> {
    let item = bump(db, actor.id(), source.file_id(), revision).await?;
    item.available()?;
    let (link, inserted) = attachments::link(db, actor.id(), task, source.file_id()).await?;
    let id = link["id"]
        .as_i64()
        .filter(|n| *n > 0)
        .ok_or_else(Problem::conflict)?;
    Ok((id, inserted))
}

/// A newly imported blob is removed on rollback. Mark it durable immediately
/// before COMMIT so a lost database response cannot delete a committed file.
pub(crate) struct Import(upload::Staged);
impl Import {
    pub(crate) async fn commit(mut self, tx: crate::access::Tx) -> Result<()> {
        blob::commit_files(tx, || self.0.pending.commit()).await
    }
}
pub(crate) async fn stage(app: &Application, source: &ChatImage, name: &str) -> Result<Import> {
    let bytes = source.import_bytes().ok_or_else(Problem::invalid)?;
    if source.file_id() != 0
        || !blob::valid_name(name)
        || !blob::raster(source.mime())
        || blob::mime(bytes) != source.mime()
    {
        return Err(Problem::invalid());
    }
    if bytes.len() > app.0.drive.file_upload_limit(source.mime()) {
        return Err(LARGE);
    }
    let id = sqlx::query_scalar("SELECT nextval(pg_get_serial_sequence('files','id'))")
        .fetch_one(&app.0.pool)
        .await?;
    let mut pending = blob::Pending::create(&app.0.drive, id).await?;
    pending.write(bytes).await?;
    pending.sync().await?;
    pending.publish(&app.0.drive).await?;
    let file = File {
        id,
        name: name.into(),
        mime: source.mime().into(),
        size: source.size(),
        created: Some(Utc::now().naive_utc()),
    };
    Ok(Import(upload::Staged { file, pending }))
}

pub(crate) async fn status(
    db: &mut PgConnection,
    actor: &Actor,
    project: ProjectId,
) -> Result<Value> {
    let file: i64 =
        sqlx::query_scalar("SELECT COALESCE(background_file_id,0) FROM projects WHERE id=$1")
            .bind(project)
            .fetch_one(&mut *db)
            .await?;
    let mut info = json!({"project_id":project,"has_background":file>0});
    if file > 0
        && let Some(item) = sqlx::query_as::<_, Personal>(const_str::concat!(
            FILES,
            " AND d.file_id=$2 AND NOT d.purging"
        ))
        .bind(actor.id())
        .bind(file)
        .fetch_optional(&mut *db)
        .await?
    {
        info["drive_file_id"] = file.into();
        info["file_name"] = item.file.name.into();
        info["trashed"] = item.trashed_at.is_some().into();
    }
    Ok(info)
}

pub(crate) async fn source_revision(
    app: &Application,
    db: &mut PgConnection,
    actor: &Actor,
    source: &ChatImage,
) -> Result<i64> {
    if source.size() < 1
        || source.size() as usize > app.0.drive.limit
        || !blob::raster(source.mime())
    {
        return Err(Problem::invalid());
    }
    if source.file_id() == 0 && source.import_bytes().is_some() {
        return Ok(0);
    }
    let item = owned(db, actor.id(), source.file_id(), true).await?;
    item.available()?;
    item.file.check(app)?;
    if item.file.size != source.size() || item.file.mime != source.mime() {
        return Err(Problem::conflict());
    }
    Ok(item.revision)
}

pub(crate) async fn save(
    db: &mut PgConnection,
    actor: &Actor,
    source: &ChatImage,
    revision: i64,
    imported: Option<&Import>,
    link: bool,
) -> Result<(i64, String)> {
    let item = if let Some(staged) = imported {
        staged.0.save(db, actor.id(), upload::Origin::Chat).await?;
        owned(db, actor.id(), staged.0.file.id, true).await?
    } else if link {
        bump(db, actor.id(), source.file_id(), revision).await?
    } else {
        owned(db, actor.id(), source.file_id(), true).await?
    };
    item.available()?;
    if item.file.size != source.size() || item.file.mime != source.mime() {
        return Err(Problem::conflict());
    }
    Ok((item.file.id, item.file.name))
}

pub(crate) async fn set(
    db: &mut PgConnection,
    project: ProjectId,
    id: i64,
    source: Option<&ChatImage>,
) -> Result<()> {
    let blur = match source {
        Some(file) => blurhash::encode(
            4,
            3,
            32,
            32,
            file.blur_tile_rgba().ok_or_else(Problem::invalid)?,
        )
        .map_err(|_| Problem::invalid())?,
        None => String::new(),
    };
    background::set(db, project, id, &blur).await?;
    let actual: i64 =
        sqlx::query_scalar("SELECT COALESCE(background_file_id,0) FROM projects WHERE id=$1")
            .bind(project)
            .fetch_one(db)
            .await?;
    if actual != id {
        return Err(Problem::conflict());
    }
    Ok(())
}

pub(crate) async fn verify_file(
    app: &Application,
    file: &astering_conversations::ChatFile,
) -> Result<()> {
    let (id, size) = (file.file_id(), file.size());
    if !app.0.drive.attachments {
        return Err(Problem::denied());
    }
    if let Some(remote) = &app.0.drive.remote {
        return if remote.stat(id).await? == Some(size) {
            Ok(())
        } else {
            Err(MISSING)
        };
    }
    let root = app.0.drive.root.clone();
    tokio::task::spawn_blocking(move || blob::original(&root, id, size).map(|_| ()))
        .await
        .map_err(|_| BUSY)?
}

pub(crate) async fn file_snapshot(
    app: &Application,
    db: &mut PgConnection,
    actor: &Actor,
    task: TaskId,
    source: &astering_conversations::ChatFile,
) -> Result<(i64, Option<i64>, String)> {
    if !app.0.drive.attachments {
        return Err(Problem::denied());
    }
    let item = owned(db, actor.id(), source.file_id(), true).await?;
    item.available()?;
    item.file.check(app)?;
    if item.file.size != source.size() {
        return Err(Problem::conflict());
    }
    let pinned: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM drive_chat_refs
                       WHERE owner_id=$1 AND file_id=$2 AND conversation_id=$3)",
    )
    .bind(actor.id())
    .bind(source.file_id())
    .bind(source.conversation().to_string())
    .fetch_one(&mut *db)
    .await?;
    if !pinned {
        return Err(Problem::conflict());
    }
    let attached =
        sqlx::query_scalar("SELECT MIN(id) FROM task_attachments WHERE task_id=$1 AND file_id=$2")
            .bind(task)
            .bind(source.file_id())
            .fetch_one(db)
            .await?;
    let name = if blob::valid_name(&item.file.name) {
        item.file.name
    } else {
        source.name().to_owned()
    };
    Ok((item.revision, attached, name))
}

// The approval check has already locked every source and the destination.
pub(crate) async fn link_file(
    db: &mut PgConnection,
    actor: &Actor,
    task: TaskId,
    source: &astering_conversations::ChatFile,
    revision: i64,
) -> Result<(i64, bool)> {
    let (link, inserted) = attachments::link(db, actor.id(), task, source.file_id()).await?;
    if inserted {
        bump(db, actor.id(), source.file_id(), revision).await?;
    }
    let id = link["id"]
        .as_i64()
        .filter(|id| *id > 0)
        .ok_or_else(Problem::conflict)?;
    Ok((id, inserted))
}

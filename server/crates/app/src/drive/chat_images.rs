//! An image may be referenced by an authorized task only after the chat
//! service has checked its content and the Drive owner can still share it.
//! The existing blob is reused. There is no copy or ownership transfer.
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
) -> Result<i64> {
    let item = bump(db, actor.id(), source.file_id(), revision).await?;
    item.available()?;
    let link = attachments::insert(db, actor.id(), task, source.file_id()).await?;
    link["id"]
        .as_i64()
        .filter(|n| *n > 0)
        .ok_or_else(Problem::conflict)
}

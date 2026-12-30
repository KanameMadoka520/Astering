use super::{Edit, META, Note, Result, insert};
use crate::creation::Receipt;
use sqlx::PgConnection;

pub(super) async fn once(
    db: &mut PgConnection,
    owner: i64,
    receipt: Receipt,
    mut edit: Edit,
) -> Result<Note> {
    edit.normalize()?;
    if let Some(id) = receipt.claim(db).await? {
        let current = sqlx::query_as::<_, Note>(const_str::concat!(
            "SELECT ",
            META,
            ",content FROM public.aster_notes WHERE owner_id=$1 AND revision=1 AND id=$2"
        ))
        .bind(owner)
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| receipt.conflict())?;
        if current.title != edit.title
            || current.pinned != edit.pinned
            || current.content != edit.content
        {
            return Err(receipt.conflict());
        }
        return Ok(current);
    }

    let note = insert(db, owner, edit, "created").await?;
    receipt.confirm(db, note.id).await?;
    Ok(note)
}

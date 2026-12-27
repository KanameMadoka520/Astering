//! A Drive confirmation and a storage-cleanup receipt both require a fresh
//! sweep of the owner's encrypted legacy references, including after repair.
use super::*;

pub(super) struct Purge<'a> {
    app: &'a Application,
    actor: &'a Actor,
    id: i64,
}

impl<'a> Purge<'a> {
    // Decrypt before taking SQL locks. A tombstone prevents new DB pins but
    // cannot tell us whether an older encrypted backup has been recovered.
    pub(super) async fn check(app: &'a Application, actor: &'a Actor, id: i64) -> Result<Self> {
        if !references::chats(app, actor, id).await?.is_empty() {
            return Err(IN_USE);
        }
        Ok(Self { app, actor, id })
    }

    // Consume this check exactly once. Revalidate the session and reject new
    // pins from concurrent writers while holding the ownership row lock.
    pub(super) async fn finish(self, retry: bool) -> Result<blob::Removal> {
        let Self { app, actor, id } = self;
        let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
        let tomb = sqlx::query_as::<_, (bool, Option<i64>)>(
            "SELECT d.purging,f.size FROM drive_files d LEFT JOIN files f ON f.id=d.file_id
          WHERE d.file_id=$1 AND d.owner_id=$2 FOR UPDATE OF d",
        )
        .bind(id)
        .bind(actor.id())
        .fetch_optional(&mut *tx)
        .await?;
        let Some((purging, expected)) = tomb else {
            return Ok(blob::Removal {
                bytes: 0,
                complete: true,
            });
        };
        if !purging || references::used(&mut tx, id).await? {
            return Err(IN_USE);
        }
        let bytes = expected.filter(|v| *v >= 0).ok_or(PURGE_FAILED)?;
        let removed = blob::remove(
            &app.0.drive,
            id,
            blob::RemovalPlan::Owned { size: bytes, retry },
        )
        .await?;
        sqlx::query("DELETE FROM drive_files WHERE file_id=$1 AND purging")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM files WHERE id=$1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(removed)
    }
}

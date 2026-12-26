//! Run only AFTER the transaction which removed a reference or bot committed.
//! Do not authorize removal using IDs from a request or a stale usage report.
use super::*;

/// Pass the file_id values returned from DELETE ... RETURNING file_id on
/// task_attachments. Shared originals, historical versions and active owners
/// win even if this attachment had been the last visible reference.
pub(crate) async fn reap_attachments(app: &Application, files: &[i64]) {
    for chunk in files.chunks(256) {
        // Keep the common case of many personal originals to one query.
        let candidates = sqlx::query_scalar::<_, i64>(
            "SELECT id FROM files f WHERE id=ANY($1) AND NOT EXISTS(
                SELECT FROM drive_files d JOIN users u ON u.id=d.owner_id WHERE d.file_id=f.id)
              ORDER BY f.id",
        )
        .bind(chunk)
        .fetch_all(&app.0.pool)
        .await;
        match candidates {
            Ok(ids) => {
                for id in ids {
                    retryable(app, id, None).await
                }
            }
            Err(_) => {
                tracing::warn!("Could not check formerly attached files; retained for inspection")
            }
        }
    }
}

/// A missing user row plus orphaned drive_files rows are the same durable
/// retry marker used by .81. A file still used on a task remains pinned.
pub(crate) async fn reap_bot(app: &Application, owner: i64) {
    if owner <= 0 {
        return;
    }
    let mut after = 0i64;
    loop {
        let Ok(ids) = sqlx::query_scalar::<_, i64>(
            "SELECT d.file_id FROM drive_files d
            WHERE d.owner_id=$1 AND d.file_id>$2 AND NOT EXISTS(SELECT FROM users WHERE id=$1)
            ORDER BY d.file_id LIMIT 128",
        )
        .bind(owner)
        .bind(after)
        .fetch_all(&app.0.pool)
        .await
        else {
            tracing::warn!(owner, "Bot files retained for retry");
            return;
        };
        let more = ids.len() == 128;
        for id in ids {
            after = id;
            retryable(app, id, Some(owner)).await
        }
        if !more {
            return;
        }
    }
}
async fn retryable(app: &Application, id: i64, owner: Option<i64>) {
    if id > 0 && collect(app, id, owner).await.is_err() {
        tracing::warn!(file_id = id, "Could not finish released file cleanup");
    }
}
async fn collect(app: &Application, id: i64, owner: Option<i64>) -> Result<()> {
    let mut tx = app.0.pool.begin().await?;
    let current = sqlx::query_scalar::<_, i64>(
        "SELECT owner_id FROM drive_files WHERE file_id=$1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    if owner.is_some() && owner != current {
        return Ok(());
    }
    if let Some(uid) = current
        && (uid <= 0
            || sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT FROM users WHERE id=$1)")
                .bind(uid)
                .fetch_one(&mut *tx)
                .await?)
    {
        return Ok(());
    }
    let found = sqlx::query_scalar::<_, i64>("SELECT id FROM files WHERE id=$1 FOR UPDATE")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
    if found.is_none() || retained(&mut tx, id).await? {
        return Ok(());
    }
    if let Some(uid) = current {
        sqlx::query("UPDATE drive_files SET purging=true WHERE file_id=$1 AND owner_id=$2")
            .bind(id)
            .bind(uid)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        // Never unlink until a durable tombstone exists. Recheck under lock
        // in case a reference appeared before the purge flag became visible.
        let mut tx = app.0.pool.begin().await?;
        let ready = sqlx::query_scalar::<_, i64>(
            "SELECT file_id FROM drive_files WHERE file_id=$1 AND owner_id=$2 AND purging
                AND NOT EXISTS(SELECT FROM users WHERE id=$2) FOR UPDATE",
        )
        .bind(id)
        .bind(uid)
        .fetch_optional(&mut *tx)
        .await?;
        if ready.is_none() || retained(&mut tx, id).await? {
            return Ok(());
        }
        blob::purge(&app.0.drive, id).await?;
        sqlx::query("DELETE FROM drive_files WHERE file_id=$1 AND owner_id=$2 AND purging")
            .bind(id)
            .bind(uid)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM files WHERE id=$1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
    } else {
        // Guests and older uploads have no Drive row. Retire only a still
        // unowned record; file IDs are never reused.
        let n = sqlx::query(
            "DELETE FROM files WHERE id=$1 AND NOT EXISTS(
            SELECT FROM drive_files WHERE file_id=$1)",
        )
        .bind(id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if n == 1 {
            sqlx::query("DELETE FROM unsplash_photos WHERE file_id=$1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        if n == 1 {
            blob::purge(&app.0.drive, id).await?;
        }
    }
    Ok(())
}

// Keep unlinked workspace media and incomplete upload records for inspection,
// even if they have no ordinary task or Drive reference yet.
async fn retained(db: &mut PgConnection, id: i64) -> Result<bool> {
    if references::used(db, id).await? {
        return Ok(true);
    }
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT FROM compass_media WHERE file_id=$1)
          OR EXISTS(SELECT FROM migration_status WHERE upload_file_id=$1)",
    )
    .bind(id)
    .fetch_one(db)
    .await?)
}

impl Application {
    /// Called after the private-store barrier. If the owner, lease or file
    /// association has changed, never infer authority from a stale upload ID.
    pub(crate) async fn cleanup_retired_files(&self, owner: i64, attempt: i64) -> Result<()> {
        // A claimant can have many more personal files than project files,
        // or vice versa. Seek the two lists independently. Sorting the whole
        // union again for every batch makes retirement quadratic.
        let mut offset = 0i32;
        let mut after = 0i64;
        loop {
            let legacy: Vec<i64> = sqlx::query_scalar(
                "UPDATE astering_account_cleanup SET retry_at=clock_timestamp()+interval '5 minutes'
                 WHERE owner_id=$1 AND attempts=$2 AND NOT EXISTS(SELECT FROM users WHERE id=$1)
                 RETURNING file_ids[($3::int+1):($3::int+128)]",
            )
            .bind(owner).bind(attempt).bind(offset)
            .fetch_optional(&self.0.pool).await?.ok_or(CHANGED)?;
            let originals: Vec<i64> = sqlx::query_scalar(
                "SELECT d.file_id FROM drive_files d WHERE d.owner_id=$1 AND d.file_id>$2
                 ORDER BY d.file_id LIMIT 128",
            )
            .bind(owner)
            .bind(after)
            .fetch_all(&self.0.pool)
            .await?;
            let more = legacy.len() == 128 || originals.len() == 128;
            offset = offset.checked_add(128).ok_or(CHANGED)?;
            for file in originals {
                after = file;
                collect(self, file, Some(owner)).await?;
            }
            // Older uploads have no drive_files row. An unlink failure
            // after the metadata commit must still be retryable. The
            // immutable list above came only from locked file rows.
            for file in &legacy {
                collect(self, *file, None).await?;
            }
            if !legacy.is_empty() {
                let retired: Vec<i64> = sqlx::query_scalar(
                    "SELECT id FROM unnest($3::bigint[]) AS prior(id)
                    WHERE EXISTS(SELECT FROM astering_account_cleanup WHERE owner_id=$1 AND attempts=$2)
                      AND NOT EXISTS(SELECT FROM users WHERE id=$1)
                      AND NOT EXISTS(SELECT FROM files WHERE id=prior.id)
                      AND NOT EXISTS(SELECT FROM drive_files WHERE file_id=prior.id)",
                )
                .bind(owner).bind(attempt).bind(&legacy)
                .fetch_all(&self.0.pool).await?;
                for file in retired {
                    let mut db = self.0.pool.acquire().await?;
                    if !retained(&mut db, file).await? {
                        blob::purge(&self.0.drive, file).await?;
                    }
                }
            }
            if !more {
                return Ok(());
            }
        }
    }
}

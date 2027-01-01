use super::{Access, ChatAttachment, Error, PendingUpload, Result, Uuid};
use crate::storage::media::MAX_BYTES;
use sqlx::{Postgres, Transaction};
use tokio::runtime::Handle;

impl Access {
    pub(super) fn allocate_file(&self) -> Result<i64> {
        let mut tx = self.guard()?;
        Handle::current()
            .block_on(
                sqlx::query_scalar("SELECT nextval(pg_get_serial_sequence('files','id'))")
                    .fetch_one(&mut *tx),
            )
            .map_err(|_| Error::Storage)
    }

    pub(super) fn existing_file(&self, file: i64) -> Result<(String, i64)> {
        let mut tx = self.guard()?;
        let (name,size,trashed)=Handle::current().block_on(
           sqlx::query_as::<_,(String,i64,bool)>(
           "SELECT f.name,f.size::bigint,COALESCE(d.trashed_at>TIMESTAMP '1971-01-01',false)
            FROM drive_files d JOIN files f ON f.id=d.file_id
            WHERE d.file_id=$1 AND d.owner_id=$2 AND NOT d.purging"
           ).bind(file).bind(self.principal.user_id.get()).fetch_optional(&mut *tx)
        ).map_err(|_|Error::Storage)?.ok_or(Error::Missing)?;
        if trashed {
            return Err(Error::Trashed);
        }
        if !(1..=MAX_BYTES as i64).contains(&size) {
            return Err(Error::InvalidAttachment);
        }
        Ok((name, size))
    }

    pub(super) fn attach(
        &self,
        id: Uuid,
        file: &ChatAttachment,
        pending: Option<&mut PendingUpload>,
        original: Option<(i64, i64)>,
    ) -> Result<()> {
        let mut tx = self.guard()?;
        let uid = self.principal.user_id.get();
        let fid = file.drive_file_id;
        Handle::current().block_on(async {
            // A re-encoded import needs access to its source until publication.
            // Only the derivative gets a chat pin and a revision change.
            if let Some((source, size)) = original {
                lock_available(&mut tx, uid, source, size).await?;
            }
            if pending.is_some() {
                insert_blob(&mut tx, uid, file).await?;
            }
            lock_available(&mut tx, uid, fid, file.size).await?;
            sqlx::query(
                "UPDATE drive_files SET revision=revision+1 WHERE file_id=$1 AND owner_id=$2",
            )
            .bind(fid)
            .bind(uid)
            .execute(&mut *tx)
            .await
            .map_err(|_| Error::Storage)?;
            sqlx::query(
                "INSERT INTO drive_chat_refs(owner_id,conversation_id,file_id,created)
                 VALUES($1,$2,$3,now()) ON CONFLICT DO NOTHING",
            )
            .bind(uid)
            .bind(id.to_string())
            .bind(fid)
            .execute(&mut *tx)
            .await
            .map_err(|_| Error::Storage)?;
            if let Some(upload) = pending {
                // A definite constraint rejection can still undo this upload.
                // After COMMIT starts an interrupted reply is ambiguous.
                sqlx::query("SET CONSTRAINTS ALL IMMEDIATE")
                    .execute(&mut *tx)
                    .await
                    .map_err(|_| Error::Storage)?;
                upload.keep();
            }
            tx.commit().await.map_err(|_| Error::Unknown)
        })
    }

    pub(super) fn release_draft(&self, id: Uuid, file: i64) -> Result<()> {
        let mut tx = self.guard()?;
        Handle::current().block_on(async{
            sqlx::query("DELETE FROM drive_chat_refs WHERE owner_id=$1 AND conversation_id=$2 AND file_id=$3")
                .bind(self.principal.user_id.get()).bind(id.to_string()).bind(file)
                .execute(&mut *tx).await?;
            tx.commit().await
        }).map_err(|_|Error::Storage)
    }
}

// Ownership or trash state can change while a file is being read or decoded.
async fn lock_available(
    tx: &mut Transaction<'_, Postgres>,
    uid: i64,
    fid: i64,
    size: i64,
) -> Result<()> {
    let trashed = sqlx::query_scalar::<_, bool>(
        "SELECT COALESCE(d.trashed_at>TIMESTAMP '1971-01-01',false)
                 FROM drive_files d JOIN files f ON f.id=d.file_id
                 WHERE d.file_id=$1 AND d.owner_id=$2 AND NOT d.purging AND f.size=$3
                 FOR UPDATE OF d",
    )
    .bind(fid)
    .bind(uid)
    .bind(size)
    .fetch_optional(&mut **tx)
    .await
    .map_err(|_| Error::Storage)?
    .ok_or(Error::Missing)?;
    if trashed {
        return Err(Error::Trashed);
    }
    Ok(())
}

async fn insert_blob(
    tx: &mut Transaction<'_, Postgres>,
    uid: i64,
    file: &ChatAttachment,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO files(id,name,mime,size,created_by_id,created)
        VALUES($1,$2,$3,$4,$5,now())",
    )
    .bind(file.drive_file_id)
    .bind(&file.name)
    .bind(&file.mime)
    .bind(file.size)
    .bind(uid)
    .execute(&mut **tx)
    .await
    .map_err(|_| Error::Storage)?;
    sqlx::query(
        "INSERT INTO drive_files(file_id,owner_id,revision,origin_kind) VALUES($1,$2,1,'chat')",
    )
    .bind(file.drive_file_id)
    .bind(uid)
    .execute(&mut **tx)
    .await
    .map_err(|_| Error::Storage)?;
    Ok(())
}

//! Directory image import is asynchronous and intentionally limited to the
//! account which just completed the entire sign-in, including a second factor.
use super::*;
use tokio::io::AsyncReadExt;

impl Application {
    pub(crate) async fn directory_avatar(&self, uid: i64, subject: &str, raw: &[u8]) -> Result<()> {
        self.external_avatar(uid, "ldap", subject, raw, None).await
    }

    pub(crate) async fn openid_avatar(
        &self,
        picture: &astering_identity::openid::Picture,
        raw: &[u8],
    ) -> Result<()> {
        self.external_avatar(
            picture.uid,
            &picture.issuer,
            &picture.subject,
            raw,
            Some(picture.updated),
        )
        .await
    }

    async fn external_avatar(
        &self,
        uid: i64,
        issuer: &str,
        subject: &str,
        raw: &[u8],
        version: Option<NaiveDateTime>,
    ) -> Result<()> {
        let source = if version.is_some() { "openid" } else { "ldap" };
        let store = &self.0.drive;
        let mime = blob::mime(raw);
        if raw.is_empty() || raw.len() > store.file_upload_limit(mime) {
            return Err(LARGE);
        }
        let _slot = store.upload_slots.try_acquire().map_err(|_| BUSY)?;
        let current=sqlx::query_as::<_,(String,i64)>(
            "SELECT coalesce(avatar_provider,''),coalesce(avatar_file_id,0)
             FROM users WHERE id=$1 AND issuer=$3 AND subject=$2 AND status=0 AND coalesce(bot_owner_id,0)=0
               AND ($4::timestamp IS NULL OR (updated=$4 AND COALESCE(avatar_provider,'') IN ('','default','openid','initials')))")
            .bind(uid).bind(subject).bind(issuer).bind(version).fetch_optional(&self.0.pool).await?;
        let Some((provider, original)) = current else {
            return Ok(());
        };
        let previous = if original > 0 {
            let item = owned(&mut *self.0.pool.acquire().await?, uid, original, false).await?;
            // A missing or discarded original must not be silently replaced
            // by another copy on next sign-in.
            item.available()?;
            Some(item)
        } else {
            None
        };
        let id: i64 = sqlx::query_scalar("SELECT nextval(pg_get_serial_sequence('files','id'))")
            .fetch_one(&self.0.pool)
            .await?;
        let mut pending = blob::Pending::create(store, id).await?;
        pending.write(raw).await?;
        pending.sync().await?;
        let mut file = File {
            id,
            name: String::new(),
            size: raw.len() as i64,
            mime: mime.into(),
            created: Some(Utc::now().naive_utc()),
        };
        let (replacement, _) = images::prepare(store, &file, false, images::Use::Avatar).await?;
        let data = replacement.as_deref().unwrap_or(raw);
        let mime = blob::mime(data);
        if data.len() > store.file_upload_limit(mime) {
            return Err(LARGE);
        }
        file.name = upload::avatar_filename(mime)?;
        file.size = data.len() as i64;
        file.mime = mime.into();
        let reuse = match &previous {
            Some(item) => self.same_directory_avatar(&item.file, data, mime).await?,
            None => false,
        };
        let target = if reuse {
            if provider == source {
                return Ok(());
            }
            original
        } else {
            if let Some(data) = replacement {
                pending.replace(&data).await?;
            }
            pending.publish(store).await?;
            id
        };
        let mut tx = self.0.pool.begin().await?;
        let changed = sqlx::query(
            "UPDATE users SET avatar_provider=$6,avatar_file_id=$3,updated=timezone('UTC',now())
                WHERE id=$1 AND issuer=$7 AND subject=$2 AND status=0 AND coalesce(bot_owner_id,0)=0
                AND coalesce(avatar_file_id,0)=$4 AND coalesce(avatar_provider,'')=$5
                AND ($8::timestamp IS NULL OR updated=$8)",
        )
        .bind(uid)
        .bind(subject)
        .bind(target)
        .bind(original)
        .bind(provider)
        .bind(source)
        .bind(issuer)
        .bind(version)
        .execute(&mut *tx)
        .await?;
        if changed.rows_affected() != 1 {
            return Ok(());
        }
        // Keep the usual users-then-Drive lock order. Recheck after the
        // network and image work, before committing either kind of change.
        if let Some(item) = previous {
            let latest = owned(&mut tx, uid, original, true).await?;
            latest.available()?;
            if latest.revision != item.revision {
                return Err(CHANGED);
            }
        }
        if reuse {
            tx.commit().await?;
        } else {
            upload::store_metadata(&mut tx, uid, &file, upload::Origin::Avatar).await?;
            blob::commit_files(tx, || pending.commit()).await?;
        }
        Ok(())
    }

    async fn same_directory_avatar(&self, file: &File, data: &[u8], mime: &str) -> Result<bool> {
        if file.size != data.len() as i64 || file.mime != mime {
            return Ok(false);
        }
        let opened = blob::open(&self.0.drive, file).await?;
        let mut previous = Vec::with_capacity(data.len());
        tokio::fs::File::from_std(opened.file)
            .take(data.len() as u64 + 1)
            .read_to_end(&mut previous)
            .await
            .map_err(|_| STORAGE)?;
        Ok(previous == data)
    }
}

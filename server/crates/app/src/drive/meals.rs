//! One durable original per saved journal photo. Never publish an unconfirmed
//! camera upload or give a journal viewer access to its owner's Drive.
use super::*;
use chrono::NaiveDate;
use rustix::{
    fd::OwnedFd,
    fs::{self, AtFlags},
};
use std::io::Read;

const LIMIT: i64 = 30 * MIB as i64;

#[derive(sqlx::FromRow)]
pub(crate) struct Original {
    file_id: i64,
    size: i64,
    content_sha256: Vec<u8>,
}

impl Original {
    /// Resolve within the same transaction as the caller's journal permission
    /// check. Only accept the original bound by the server, never a Drive ID
    /// supplied by a viewer. The owner can rename an image without breaking it.
    pub(crate) async fn lookup(
        db: &mut PgConnection,
        owner: i64,
        entry: i64,
        photo: Option<&str>,
        position: i32,
    ) -> Result<Self> {
        sqlx::query_as::<_, Self>(
            "SELECT p.file_id, f.size, p.content_sha256 FROM astering_wellness_photos p
             JOIN drive_files d ON d.file_id=p.file_id AND d.owner_id=$2 AND d.origin_kind='wellness'
             JOIN files f ON f.id=p.file_id AND f.created_by_id=$2
             WHERE p.entry_id=$1 AND NOT d.purging
               AND (d.trashed_at IS NULL OR d.trashed_at<TIMESTAMP '1971-01-01')
               AND (($3::text IS NULL AND p.position=$4) OR p.photo_id=$3::text::uuid)",
        )
        .bind(entry)
        .bind(owner)
        .bind(photo)
        .bind(position)
        .fetch_optional(db)
        .await?
        .ok_or(MISSING)
    }

    pub(crate) async fn read(self, store: &Store) -> Result<Vec<u8>> {
        if !(1..=LIMIT).contains(&self.size) {
            return Err(STORAGE);
        }
        let bytes = if let Some(remote) = &store.remote {
            remote.read_bounded(self.file_id, self.size).await?
        } else {
            let path = store.root.clone();
            let id = self.file_id;
            let size = self.size;
            tokio::task::spawn_blocking(move || {
                let (file, _) = blob::original(&path, id, size)?;
                let mut bytes = Vec::with_capacity(size as usize + 1);
                file.take(size as u64 + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|_| STORAGE)?;
                Ok::<_, Problem>(bytes)
            })
            .await
            .map_err(|_| STORAGE)??
        };
        let expected = self.content_sha256;
        if bytes.len() as i64 != self.size {
            return Err(STORAGE);
        }
        tokio::task::spawn_blocking(move || {
            if Sha256::digest(&bytes)[..] != expected {
                return Err(STORAGE);
            }
            Ok(bytes)
        })
        .await
        .map_err(|_| STORAGE)?
    }
}

struct Photo {
    original: Original,
    uuid: String,
    position: i32,
    mime: &'static str,
    ext: &'static str,
}

impl Photo {
    async fn save(
        &self,
        db: &mut PgConnection,
        owner: i64,
        entry: i64,
        day: NaiveDate,
        created: NaiveDateTime,
    ) -> Result<()> {
        let file = File {
            id: self.original.file_id,
            size: self.original.size,
            name: format!("wellness-{day}-{entry}-{}.{}", &self.uuid[..8], self.ext),
            mime: self.mime.into(),
            created: Some(created),
        };
        upload::store_metadata(db, owner, &file, upload::Origin::Wellness).await
    }
}

/// Keep only one directory descriptor for an arbitrarily large gallery.
/// A failed edit or a duplicate request must not leave new originals behind.
#[derive(Default)]
pub(crate) struct Batch {
    dir: Option<OwnedFd>,
    uploads: Vec<object::Uploaded>,
    local: Vec<i64>,
    photos: Vec<Photo>,
    linked: bool,
}

impl Drop for Batch {
    fn drop(&mut self) {
        if let Some(dir) = self.dir.as_ref() {
            for id in &self.local {
                let _ = fs::unlinkat(dir, id.to_string(), AtFlags::empty());
            }
        }
    }
}

impl Batch {
    pub(crate) async fn push(
        &mut self,
        store: &Store,
        id: i64,
        uuid: String,
        position: i32,
        bytes: Vec<u8>,
    ) -> Result<()> {
        let size = bytes.len() as i64;
        if !(1..=LIMIT).contains(&size)
            || position < 0
            || !uuid::Uuid::try_parse(&uuid).is_ok_and(|v| v.hyphenated().to_string() == uuid)
        {
            return Err(STORAGE);
        }
        let (mime, ext) = match image::guess_format(&bytes) {
            Ok(image::ImageFormat::Jpeg) => ("image/jpeg", "jpg"),
            Ok(image::ImageFormat::Gif) => ("image/gif", "gif"),
            Ok(image::ImageFormat::Png) => ("image/png", "png"),
            Ok(image::ImageFormat::WebP) => ("image/webp", "webp"),
            _ => return Err(STORAGE),
        };
        let mut pending = blob::Pending::create(store, id).await?;
        pending.write(&bytes).await?;
        let hash = tokio::task::spawn_blocking(move || Sha256::digest(bytes).to_vec());
        pending.sync().await?;
        let digest = hash.await.map_err(|_| STORAGE)?;
        pending.publish(store).await?;
        if store.remote.is_none() {
            if self.dir.is_none() {
                self.dir = Some(pending.directory()?);
            }
            self.local.push(id);
        }
        pending.transfer(&mut self.uploads);
        self.photos.push(Photo {
            original: Original {
                file_id: id,
                size,
                content_sha256: digest,
            },
            uuid,
            position,
            mime,
            ext,
        });
        Ok(())
    }

    pub(crate) fn len(&self) -> usize {
        self.photos.len()
    }

    pub(crate) fn digests(&self) -> Vec<&[u8]> {
        self.photos
            .iter()
            .map(|p| p.original.content_sha256.as_slice())
            .collect()
    }

    pub(crate) fn ids(&self) -> Vec<&str> {
        self.photos.iter().map(|p| p.uuid.as_str()).collect()
    }

    pub(crate) async fn attach(
        &mut self,
        db: &mut PgConnection,
        owner: i64,
        entry: i64,
        day: NaiveDate,
    ) -> Result<()> {
        if self.linked {
            return Err(Problem::conflict());
        }
        let created = Utc::now().naive_utc();
        for p in &self.photos {
            p.save(db, owner, entry, day, created).await?;
            sqlx::query(
                "INSERT INTO astering_wellness_photos(entry_id,photo_id,position,file_id,content_sha256)
                 VALUES($1,$2::text::uuid,$3,$4,$5)",
            )
            .bind(entry).bind(&p.uuid).bind(p.position)
            .bind(p.original.file_id).bind(&p.original.content_sha256)
            .execute(&mut *db).await?;
        }
        self.linked = true;
        Ok(())
    }

    pub(crate) fn keep(&mut self) {
        if self.linked {
            self.dir.take();
            for upload in &mut self.uploads {
                upload.keep();
            }
        }
    }

    pub(crate) async fn commit(mut self, tx: crate::access::Tx) -> Result<()> {
        if self.linked {
            blob::commit_files(tx, || self.keep()).await
        } else {
            tx.commit().await?;
            Ok(())
        }
    }
}

#[derive(sqlx::FromRow)]
struct Stored {
    entry_id: i64,
    position: i32,
    photo_id: String,
    owner_id: i64,
    local_day: NaiveDate,
    created: NaiveDateTime,
    content: Vec<u8>,
    file_id: i64,
}

/// Called only by the explicit 0019 upgrade while writes are stopped. Copy a
/// single bytea at a time in index order, then read the published bytes back
/// through the same file store as the live service. The migration cannot seal
/// the table or release the old bytes unless every reference was verified.
pub(crate) async fn migrate(
    cfg: &crate::Config,
    db: &mut PgConnection,
    batch: &mut Batch,
) -> Result<()> {
    let mut store = None;
    let mut cursor = (0_i64, -1_i32);
    while let Some(old) = sqlx::query_as::<_, Stored>(
        "SELECT p.entry_id,p.position,p.photo_id::text,e.owner_id,e.local_day,
           e.created_at AT TIME ZONE 'UTC' AS created,p.content,
           nextval(pg_get_serial_sequence('files','id')) AS file_id
         FROM astering_wellness_photos p JOIN astering_wellness_entries e ON e.id=p.entry_id
         WHERE (p.entry_id,p.position)>($1,$2) AND e.kind<>'water' AND e.owner_id>0
         ORDER BY p.entry_id,p.position LIMIT 1",
    )
    .bind(cursor.0)
    .bind(cursor.1)
    .fetch_optional(&mut *db)
    .await?
    {
        cursor = (old.entry_id, old.position);
        if store.is_none() {
            store = Some(
                Store::new(
                    cfg.files.clone(),
                    &cfg.public_url,
                    &cfg.secret,
                    crate::Providers::default(),
                )
                .map_err(|_| STORAGE)?,
            );
        }
        let store = store.as_ref().ok_or(STORAGE)?;
        batch
            .push(store, old.file_id, old.photo_id, old.position, old.content)
            .await?;
        let photo = batch.photos.pop().ok_or(STORAGE)?;
        photo
            .save(db, old.owner_id, old.entry_id, old.local_day, old.created)
            .await?;
        let rows = sqlx::query(
            "UPDATE astering_wellness_photos SET file_id=$1,content_sha256=$2,content=NULL
                 WHERE photo_id=$3::text::uuid AND entry_id=$4 AND position=$5
                   AND file_id IS NULL AND sha256(content)=$2",
        )
        .bind(photo.original.file_id)
        .bind(&photo.original.content_sha256)
        .bind(&photo.uuid)
        .bind(old.entry_id)
        .bind(old.position)
        .execute(&mut *db)
        .await?;
        if rows.rows_affected() != 1 {
            return Err(STORAGE);
        }
        photo.original.read(store).await?;
    }
    batch.linked = true;
    Ok(())
}

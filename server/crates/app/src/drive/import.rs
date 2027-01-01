//! Store imported originals with the normal exclusive-create uploader.
//! Keep one directory descriptor per job, not two descriptors per file.
use super::*;
use crate::imports::sources::{Attachment, Project};
use rustix::{
    fd::OwnedFd,
    fs::{self, AtFlags, Mode},
};
use std::collections::{BTreeMap, HashMap};

mod editor;
pub(crate) use editor::prepare_images;

struct Item {
    file: File,
    source: Option<i64>,
    cover: bool,
    hash: String,
}
#[derive(Default)]
pub(crate) struct Batch {
    dir: Option<OwnedFd>,
    uploads: Vec<object::Uploaded>,
    files: Vec<i64>,
    media: HashMap<(i64, i64), Vec<Item>>,
    backgrounds: HashMap<i64, Item>,
}

impl Drop for Batch {
    fn drop(&mut self) {
        if let Some(dir) = self.dir.as_ref() {
            for id in &self.files {
                let _ = fs::unlinkat(dir, id.to_string(), AtFlags::empty());
            }
        }
    }
}

impl Batch {
    pub(crate) fn contains(&self, key: (i64, i64)) -> bool {
        self.media.contains_key(&key)
    }
    pub(crate) async fn stage(app: &Application, projects: &mut [Project]) -> Result<Self> {
        let mut batch = Self::default();
        let count = projects
            .iter()
            .map(|p| {
                usize::from(p.background.is_some())
                    + p.tasks.iter().map(|t| t.attachments.len()).sum::<usize>()
            })
            .sum::<usize>();
        if count == 0 {
            return Ok(batch);
        }
        let _slot = app.0.drive.upload_slots.try_acquire().map_err(|_| BUSY)?;
        let ids=sqlx::query_scalar::<_,i64>("SELECT nextval(pg_get_serial_sequence('files','id')) FROM generate_series(1,$1::bigint)").bind(count as i64).fetch_all(&app.0.pool).await?;
        let root = app.0.drive.root.clone();
        let dir = tokio::task::spawn_blocking(move || fs::open(root, blob::DIR, Mode::empty()))
            .await
            .map_err(|_| STORAGE)?
            .map_err(|_| STORAGE)?;
        batch.dir = Some(dir);
        let mut ids = ids.into_iter();
        for p in projects {
            if let Some(source) = p.background.take() {
                let item = batch
                    .stage_one(app, ids.next().ok_or(STORAGE)?, source, true)
                    .await?;
                batch.backgrounds.insert(p.id, item);
            }
            for t in &mut p.tasks {
                for source in std::mem::take(&mut t.attachments) {
                    let item = batch
                        .stage_one(app, ids.next().ok_or(STORAGE)?, source, false)
                        .await?;
                    batch.media.entry((p.id, t.id)).or_default().push(item);
                }
            }
        }
        Ok(batch)
    }
    async fn stage_one(
        &mut self,
        app: &Application,
        id: i64,
        source: Attachment,
        is_background: bool,
    ) -> Result<Item> {
        if source.data.len() > app.0.drive.limit {
            return Err(LARGE);
        }
        if source.mime.len() > 1024 || !blob::valid_name(&source.name) {
            return Err(Problem::invalid());
        }
        let mut pending = blob::Pending::create(&app.0.drive, id).await?;
        pending.write(&source.data).await?;
        pending.sync().await?;
        // Never trust a MIME type or numeric ID from an export.
        let file = File {
            id,
            name: source.name,
            size: source.data.len() as i64,
            mime: blob::mime(&source.data[..source.data.len().min(8192)]).into(),
            created: Some(source.created.unwrap_or_else(Utc::now).naive_utc()),
        };
        let hash = if is_background {
            images::prepare(&app.0.drive, &file, true, images::Use::Background)
                .await?
                .1
        } else {
            if source.cover {
                images::validate_pending(&app.0.drive, &file).await?;
            }
            String::new()
        };
        self.files.push(id);
        pending.publish(&app.0.drive).await?;
        pending.transfer(&mut self.uploads);
        Ok(Item {
            file,
            source: source.id,
            cover: source.cover,
            hash,
        })
    }
    pub(crate) async fn background(
        &self,
        db: &mut PgConnection,
        uid: i64,
        source: i64,
        target: ProjectId,
    ) -> Result<()> {
        if let Some(item) = self.backgrounds.get(&source) {
            upload::store_metadata(db, uid, &item.file, upload::Origin::Import).await?;
            background::set(db, target, item.file.id, &item.hash).await?;
        }
        Ok(())
    }
    pub(crate) async fn attach(
        &self,
        db: &mut PgConnection,
        uid: i64,
        key: (i64, i64),
        target: TaskId,
    ) -> Result<Links> {
        let mut links = Links::default();
        if let Some(items) = self.media.get(&key) {
            for item in items {
                upload::store_metadata(db, uid, &item.file, upload::Origin::Import).await?;
                let row = attachments::insert(db, uid, target, item.file.id).await?;
                let id = row["id"].as_i64().ok_or(STORAGE)?;
                if let Some(old) = item.source
                    && links.map.insert(old, id).is_some()
                {
                    return Err(Problem::invalid());
                }
                if item.cover && links.cover.replace(id).is_some() {
                    return Err(Problem::invalid());
                }
            }
        }
        Ok(links)
    }
    pub(crate) async fn commit(mut self, tx: crate::access::Tx) -> Result<()> {
        if self.files.is_empty() {
            tx.commit().await?;
            return Ok(());
        }
        blob::commit_files(tx, || {
            for guard in &mut self.uploads {
                guard.keep();
            }
            self.dir.take();
        })
        .await
    }
}
#[derive(Default)]
pub(crate) struct Links {
    pub(crate) cover: Option<i64>,
    map: BTreeMap<i64, i64>,
}
impl Links {
    pub(crate) fn rewrite(
        &self,
        app: &Application,
        body: &str,
        old: i64,
        new: i64,
    ) -> Result<String> {
        // An imported URL must not accidentally reference an existing file
        // with the same numeric id in this installation.
        replica::rewrite_matching(&app.0.drive.roots, body, |task, id| {
            Some(
                self.map
                    .get(&id)
                    .filter(|_| task == old)
                    .map(|dest| (new, *dest)),
            )
        })
    }
}

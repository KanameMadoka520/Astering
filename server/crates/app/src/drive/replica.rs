//! Duplicate an immutable set of task files using the same numeric directory
//! and create-exclusive semantics as uploads. No SQL locks are held during I/O.
pub(crate) mod project;
use super::*;
use crate::{
    access::{SharedActor, Subject},
    mutations::begin_task,
};
use lol_html::{Settings, element, rewrite_str};
use rustix::{
    fd::OwnedFd,
    fs::{self, AtFlags, Mode},
};
use std::collections::BTreeMap;
use tokio::io::AsyncReadExt;

#[derive(sqlx::FromRow, PartialEq, Clone)]
struct Original {
    attachment: i64,
    #[sqlx(flatten)]
    file: File,
}

async fn originals(db: &mut PgConnection, source: TaskId) -> Result<Vec<Original>> {
    Ok(sqlx::query_as::<_, Original>(
        "SELECT a.id AS attachment,f.id,f.name,COALESCE(f.mime,'') mime,f.size,f.created
        FROM task_attachments a JOIN files f ON f.id=a.file_id
        LEFT JOIN drive_files d ON d.file_id=f.id WHERE a.task_id=$1
        AND NOT COALESCE(d.purging,false) ORDER BY a.id",
    )
    .bind(source)
    .fetch_all(db)
    .await?)
}

/// Keep one directory descriptor regardless of how many originals are copied.
/// Every named file is ours (O_EXCL); never unlink an existing original.
pub(crate) struct Replicas {
    dir: Option<OwnedFd>,
    uploads: Vec<object::Uploaded>,
    files: Vec<i64>,
    records: Vec<Original>,
    source: TaskId,
    pub(crate) project: ProjectId,
}
impl Drop for Replicas {
    fn drop(&mut self) {
        if let Some(dir) = self.dir.as_ref() {
            for id in &self.files {
                let _ = fs::unlinkat(dir, id.to_string(), AtFlags::empty());
            }
        }
    }
}

impl Replicas {
    pub(crate) async fn stage(
        app: &Application,
        actor: &SharedActor,
        source: TaskId,
    ) -> Result<Self> {
        let (mut tx, project) = begin_task(app, actor, source, None).await?;
        let records = originals(&mut tx, source).await?;
        let ids = Self::allocate(&mut tx, records.len()).await?;
        tx.commit().await?;
        Self::stage_records(app, source, project, records, ids).await
    }
    async fn allocate(db: &mut PgConnection, count: usize) -> Result<Vec<i64>> {
        Ok(sqlx::query_scalar::<_,i64>("SELECT nextval(pg_get_serial_sequence('files','id')) FROM generate_series(1,$1::bigint)")
            .bind(count as i64).fetch_all(db).await?)
    }
    async fn stage_records(
        app: &Application,
        source: TaskId,
        project: ProjectId,
        records: Vec<Original>,
        ids: Vec<i64>,
    ) -> Result<Self> {
        let mut batch = Self {
            dir: None,
            uploads: Vec::new(),
            files: Vec::new(),
            records,
            source,
            project,
        };
        if ids.is_empty() {
            return Ok(batch);
        }
        let store = &app.0.drive;
        if !store.attachments {
            return Err(Problem::denied());
        }
        let _slot = store.upload_slots.try_acquire().map_err(|_| BUSY)?;
        let root = store.root.clone();
        batch.dir = Some(
            tokio::task::spawn_blocking(move || fs::open(root, blob::DIR, Mode::empty()))
                .await
                .map_err(|_| STORAGE)?
                .map_err(|_| STORAGE)?,
        );
        let mut buf = vec![0u8; 128 * 1024];
        for (src, id) in batch.records.iter().zip(ids) {
            src.file.check(app)?;
            if !blob::valid_name(&src.file.name) {
                return Err(Problem::invalid());
            }
            let mut reader = tokio::fs::File::from_std(blob::open(store, &src.file).await?.file);
            let mut copy = blob::Pending::create(store, id).await?;
            let mut written = 0;
            loop {
                let n = reader.read(&mut buf).await.map_err(|_| STORAGE)?;
                if n == 0 {
                    break;
                }
                written += n as i64;
                if written > src.file.size {
                    return Err(STORAGE);
                }
                copy.write(&buf[..n]).await?;
            }
            if written != src.file.size {
                return Err(STORAGE);
            }
            copy.sync().await?;
            batch.files.push(id);
            copy.publish(store).await?;
            copy.transfer(&mut batch.uploads);
        }
        Ok(batch)
    }

    pub(crate) async fn attach(
        &self,
        app: &Application,
        db: &mut PgConnection,
        actor: &SharedActor,
        target: TaskId,
        description: &str,
        cover: i64,
    ) -> Result<()> {
        if self.records != originals(db, self.source).await? {
            return Err(Problem::conflict());
        }
        let mut map = BTreeMap::new();
        for (source, &id) in self.records.iter().zip(&self.files) {
            let mut file = source.file.clone();
            file.id = id;
            file.created = Some(Utc::now().naive_utc());
            upload::store_metadata(db, actor.id(), &file, upload::Origin::Copy).await?;
            let added = attachments::insert(db, actor.id(), target, id).await?;
            map.insert(source.attachment, added["id"].as_i64().ok_or(STORAGE)?);
        }
        let updated = rewrite(
            &app.0.drive.roots,
            description,
            self.source.0,
            target.0,
            &map,
        )?;
        sqlx::query("UPDATE tasks SET description=$2,cover_image_attachment_id=$3 WHERE id=$1")
            .bind(target)
            .bind(updated)
            .bind(map.get(&cover).copied().unwrap_or_default())
            .execute(db)
            .await?;
        Ok(())
    }

    /// Disarm immediately before COMMIT. An ambiguous database commit must
    /// retain originals, even if an orphan check will be needed after a crash.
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

fn rewrite(
    roots: &richtext::Roots,
    body: &str,
    old: i64,
    new: i64,
    map: &BTreeMap<i64, i64>,
) -> Result<String> {
    rewrite_matching(roots, body, |task, id| {
        (task == old).then(|| map.get(&id).map(|attachment| (new, *attachment)))
    })
}
pub(super) fn rewrite_matching(
    roots: &richtext::Roots,
    body: &str,
    replace: impl Fn(i64, i64) -> Option<Option<(i64, i64)>> + Send + Sync,
) -> Result<String> {
    if !body.contains('<') {
        return Ok(body.into());
    }
    rewrite_str(
        body,
        Settings {
            element_content_handlers: vec![element!("img", |el| {
                for attr in ["src", "data-src"] {
                    let Some(src) = el.get_attribute(attr) else {
                        continue;
                    };
                    let Some((task, id)) = roots.attachment(&src) else {
                        continue;
                    };
                    let Some(next) = replace(task, id) else {
                        continue;
                    };
                    if let Some((new, replacement)) = next {
                        el.set_attribute(
                            attr,
                            &format!("/api/v2/tasks/{new}/attachments/{replacement}"),
                        )?;
                    } else {
                        el.remove_attribute(attr)
                    }
                }
                Ok(())
            })],
            ..Settings::default()
        },
    )
    .map_err(|_| Problem::invalid())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_remap_known_local_references() {
        let roots = richtext::Roots::new("https://lab.invalid/", None).unwrap();
        let body = r#"<p>tasks/7/attachments/15</p><img src="/api/v1/tasks/7/attachments/15"><img data-src="/api/v2/tasks/7/attachments/15"><img src="https://else.invalid/tasks/7/attachments/15"><img src="/api/v2/tasks/17/attachments/15">"#;
        let output = rewrite(&roots, body, 7, 9, &BTreeMap::from([(15, 21)])).unwrap();
        assert_eq!(output.matches("/api/v2/tasks/9/attachments/21").count(), 2);
        assert!(
            output.contains("<p>tasks/7/attachments/15</p>")
                && output.contains("else.invalid/tasks/7/attachments/15")
                && output.contains("/api/v2/tasks/17/attachments/15")
        );
    }
}

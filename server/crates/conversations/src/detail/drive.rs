//! Slow, fail-closed sweep for file purge. Call before acquiring SQL locks.
//! Every new durable reference is pinned in the database before publication,
//! so the Drive transaction must still check revision and pins under row lock.
use super::{null_vec, references::References, wire::ChatAttachment};
use crate::{Directory, Error, Files, Inner, Owner, Result, Uuid, record::Record, storage::Stamp};
use astering_identity::{Identity, Principal};
use rustix::fs::{self, Dir, Mode, OFlags};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    os::unix::fs::MetadataExt,
    sync::Arc,
};
use tokio::runtime::Handle;

pub struct DriveUsage {
    pub id: Uuid,
    pub title: String,
    pub draft: bool,
    pub sent: bool,
}
#[derive(Default, Deserialize)]
#[serde(default)]
struct Stored {
    id: Uuid,
    title: String,
    #[serde(deserialize_with = "null_vec")]
    draft_attachments: Vec<ChatAttachment>,
    #[serde(deserialize_with = "null_vec")]
    turns: Vec<Part>,
    #[serde(deserialize_with = "null_vec")]
    contexts: Vec<Option<Vec<Part>>>,
}
#[derive(Deserialize)]
struct Part {
    #[serde(default, deserialize_with = "null_vec")]
    attachments: Vec<ChatAttachment>,
}

fn usage(
    files: &Files<'_>,
    id: Uuid,
    file_id: i64,
    verify_absence: bool,
) -> Result<(Stamp, Option<DriveUsage>)> {
    let (stamp, bytes) = files.load_record(id)?;
    let hidden = References::from_bytes(&bytes)?.drive.contains(&file_id);
    let record: Stored = serde_json::from_slice(&bytes)?;
    if record.id != id {
        return Err(Error::InvalidRecord);
    }
    let matches = |a: &ChatAttachment| a.drive_file_id == file_id;
    let draft = record.draft_attachments.iter().any(matches);
    let sent = record
        .turns
        .iter()
        .chain(record.contexts.iter().flatten().flatten())
        .any(|part| part.attachments.iter().any(matches));
    let row = (hidden || draft || sent).then_some(DriveUsage {
        id,
        title: record.title,
        draft,
        sent,
    });
    if row.is_none() && verify_absence {
        Record::from_bytes(&bytes, id)?;
    }
    Ok((stamp, row))
}

type Pin = (i64, Uuid);
// A per-account hint for browsing. Never use this index for irreversible
// deletion. Only numeric pins are cached, never chat names, text or keys.
pub(crate) type LinkIndex = BTreeMap<Uuid, (Stamp, Arc<[i64]>)>;

fn author(error: astering_identity::AuthError) -> Error {
    if error.status.is_server_error() {
        Error::Storage
    } else {
        Error::Forbidden
    }
}

#[derive(PartialEq, Eq)]
struct Folder {
    device: u64,
    inode: u64,
    modified: (i64, i64),
    changed: (i64, i64),
}

impl Folder {
    fn scan(inner: &Inner, owner: Owner) -> Result<Option<Self>> {
        let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        let mut dir = fs::open(&inner.base, flags, Mode::empty())?;
        for component in [".tcymc-ai", "conversations", &owner.0.to_string()] {
            dir = fs::openat(&dir, component, flags, Mode::empty())?;
        }
        let dir = File::from(dir);
        let snapshot = || -> Result<Self> {
            let stat = dir.metadata()?;
            Ok(Self {
                device: stat.dev(),
                inode: stat.ino(),
                modified: (stat.mtime(), stat.mtime_nsec()),
                changed: (stat.ctime(), stat.ctime_nsec()),
            })
        };
        let before = snapshot()?;
        for (index, entry) in Dir::read_from(&dir)?.enumerate() {
            if index >= 100_000 || entry?.file_name().to_bytes().starts_with(b".conversation-") {
                return Ok(None);
            }
        }
        Ok((before == snapshot()?).then_some(before))
    }
}

impl Directory {
    /// Include legacy files recovered without their SQL pins in the owner's
    /// unused-file filter. Scan once per directory, not once per candidate.
    /// The caller checks live SQL pins in a later snapshot. All current writers
    /// pin in the DB before publishing any change to a conversation.
    pub async fn drive_linked_ids(&self, owner: Owner) -> Result<Vec<i64>> {
        self.job(&self.0.readers, move |inner, cancel| {
            let files = match inner.files(owner) {
                Ok(f) => f,
                Err(Error::Missing) => return Ok(Vec::new()),
                Err(e) => return Err(e),
            };
            let account = inner.account(owner);
            let mut next = LinkIndex::new();
            let mut remaining = 32_768usize;
            let mut ids = BTreeSet::new();
            files.visit(|id, stamp| {
                cancel.check()?;
                let cached = account.drive_links.lock().get(&id).cloned();
                let links = if let Some((_, links)) = cached.filter(|(was, _)| *was == stamp) {
                    links
                } else {
                    let (opened, bytes) = files.load_record(id)?;
                    if opened != stamp || files.stamp(id)? != stamp {
                        return Err(Error::Changed);
                    }
                    let recovered = References::from_bytes(&bytes)?;
                    let record: Stored = serde_json::from_slice(&bytes)?;
                    if record.id != id {
                        return Err(Error::InvalidRecord);
                    }
                    let mut keys = recovered.drive;
                    keys.extend(
                        record
                            .draft_attachments
                            .iter()
                            .chain(
                                record
                                    .turns
                                    .iter()
                                    .chain(record.contexts.iter().flatten().flatten())
                                    .flat_map(|part| part.attachments.iter()),
                            )
                            .map(|a| a.drive_file_id)
                            .filter(|id| *id > 0),
                    );
                    keys.into_iter().collect::<Vec<_>>().into()
                };
                ids.extend(links.iter().copied());
                if ids.len() > 500_000 {
                    return Err(Error::Limit);
                }
                if next.len() < 8192 && links.len() <= remaining {
                    remaining -= links.len();
                    next.insert(id, (stamp, links));
                }
                Ok(())
            })?;
            *account.drive_links.lock() = next;
            Ok(ids.into_iter().collect())
        })
        .await
    }

    /// Resolve only the saved records named by this owner's SQL pins. The
    /// explicit purge sweep can also pass the IDs of recovered live references.
    pub async fn reconcile_drive_pins(
        &self,
        identity: Identity,
        principal: Principal,
        file_id: i64,
        recovered: Vec<Uuid>,
    ) -> Result<Vec<DriveUsage>> {
        let owner = Owner::new(principal.user_id.get())?;
        let mut tx = identity
            .begin_authorized(&principal)
            .await
            .map_err(author)?;
        let pinned = sqlx::query_as::<_, (i64, String)>(
            "SELECT id,conversation_id FROM drive_chat_refs WHERE owner_id=$1 AND file_id=$2 ORDER BY id",
        )
        .bind(owner.0)
        .bind(file_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|_| Error::Storage)?;
        tx.commit().await.map_err(|_| Error::Storage)?;
        let mut candidates: BTreeMap<Uuid, Option<i64>> =
            recovered.into_iter().map(|id| (id, None)).collect();
        for (pin, raw) in pinned {
            // A malformed or noncanonical pin cannot be proven absent.
            if let Ok(id) = Uuid::parse_str(&raw)
                && raw == id.to_string()
            {
                candidates.insert(id, Some(pin));
            }
        }
        if candidates.is_empty() {
            return Ok(vec![]);
        }
        let (rows, stale, missing) = self
            .job(&self.0.readers, move |inner, cancel| {
                let mut rows = Vec::new();
                let mut stale = Vec::new();
                let mut missing = Vec::new();
                if let Ok(files) = inner.files(owner) {
                    for (id, pin) in candidates {
                        cancel.check()?;
                        match usage(&files, id, file_id, false) {
                            Ok((_, Some(row))) => {
                                rows.push(row);
                                if pin.is_none() {
                                    missing.push(id);
                                }
                            }
                            Ok((_, None)) | Err(Error::Missing) => {
                                if let Some(pin) = pin {
                                    stale.push((pin, id));
                                }
                            }
                            Err(_) => (),
                        }
                    }
                }
                Ok((rows, stale, missing))
            })
            .await?;
        if !stale.is_empty() || !missing.is_empty() {
            self.job(&self.0.writers, move |inner, cancel| {
                repair_pins(inner, cancel, identity, principal, file_id, stale, missing)
            })
            .await?;
        }
        Ok(rows)
    }

    /// Resolve only the authenticated owner's personal files. No data should
    /// be surfaced to other viewers, including administrators and project peers.
    pub async fn drive_references(&self, owner: Owner, file_id: i64) -> Result<Vec<DriveUsage>> {
        if file_id <= 0 {
            return Err(Error::InvalidAttachment);
        }
        self.job(&self.0.readers, move |inner, cancel| {
            let files = match inner.files(owner) {
                Ok(f) => f,
                Err(Error::Missing) => return Ok(vec![]),
                Err(e) => return Err(e),
            };
            let mut rows = Vec::new();
            files.visit(|id, stamp| {
                cancel.check()?;
                let (actual, row) = usage(&files, id, file_id, false)?;
                if actual != stamp {
                    return Err(Error::Changed);
                }
                if let Some(row) = row {
                    rows.push(row);
                }
                Ok(())
            })?;
            rows.sort_unstable_by_key(|row| row.id);
            Ok(rows)
        })
        .await
    }
}

fn repair_pins(
    inner: &Inner,
    cancel: &crate::Cancellation,
    identity: Identity,
    principal: Principal,
    file_id: i64,
    stale: Vec<Pin>,
    missing: Vec<Uuid>,
) -> Result<()> {
    let owner = Owner::new(principal.user_id.get())?;
    let account = inner.account(owner);
    let _shared = account.lifecycle.read();
    let _membership = account.membership.lock();
    let Ok(files) = inner.files(owner) else {
        // An unavailable or missing owner folder is not an authoritative empty store.
        return Ok(());
    };
    Handle::current().block_on(async {
        let mut tx = identity
            .begin_authorized(&principal)
            .await
            .map_err(author)?;
        let owned = sqlx::query_scalar::<_, i64>(
            "SELECT file_id FROM drive_files WHERE file_id=$1 AND owner_id=$2 FOR UPDATE",
        )
        .bind(file_id)
        .bind(owner.0)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|_| Error::Storage)?;
        if owned.is_none() {
            return Err(Error::Missing);
        }

        // A different process may have acquired a pin and still be publishing
        // its prepared ciphertext. It staged a .conversation- file before
        // committing the pin. The Drive row lock prevents new pin commits;
        // a stable, unstaged folder fences the ones already committed.
        if !stale.is_empty()
            && let Ok(Some(before)) = Folder::scan(inner, owner)
        {
            let mut removable = Vec::new();
            for (pin, id) in stale {
                cancel.check()?;
                let writer = account.writer(id);
                let Some(_writer) = writer.try_lock() else {
                    continue;
                };
                if inner.live.get(owner, id).is_none()
                    && matches!(
                        usage(&files, id, file_id, true),
                        Ok((_, None)) | Err(Error::Missing)
                    )
                {
                    removable.push(pin);
                }
            }
            if !removable.is_empty()
                && Folder::scan(inner, owner).is_ok_and(|after| after == Some(before))
            {
                sqlx::query(
                    "DELETE FROM drive_chat_refs WHERE owner_id=$1 AND file_id=$2 AND id=ANY($3)",
                )
                .bind(owner.0)
                .bind(file_id)
                .bind(&removable)
                .execute(&mut *tx)
                .await
                .map_err(|_| Error::Storage)?;
            }
        }

        let mut restored = Vec::new();
        for id in missing {
            cancel.check()?;
            let writer = account.writer(id);
            let Some(_writer) = writer.try_lock() else {
                continue;
            };
            if matches!(usage(&files, id, file_id, false), Ok((_, Some(_)))) {
                restored.push(id.to_string());
            }
        }
        if !restored.is_empty() {
            let inserted = sqlx::query(
                "INSERT INTO drive_chat_refs(owner_id,conversation_id,file_id,created)
                 SELECT $1,id,$2,now() FROM unnest($3::text[]) ids(id) ON CONFLICT DO NOTHING",
            )
            .bind(owner.0)
            .bind(file_id)
            .bind(&restored)
            .execute(&mut *tx)
            .await
            .map_err(|_| Error::Storage)?;
            if inserted.rows_affected() != 0 {
                sqlx::query(
                    "UPDATE drive_files SET revision=revision+1 WHERE owner_id=$1 AND file_id=$2",
                )
                .bind(owner.0)
                .bind(file_id)
                .execute(&mut *tx)
                .await
                .map_err(|_| Error::Storage)?;
            }
        }
        cancel.check()?;
        principal.revalidate(&mut tx).await.map_err(author)?;
        tx.commit().await.map_err(|_| Error::Storage)
    })
}

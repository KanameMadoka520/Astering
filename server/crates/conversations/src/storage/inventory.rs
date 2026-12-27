//! Read-only projection for personal storage, scoped to a single Account.
//! Never reuse a row for approval, Drive references or any destructive action.
use super::{Files, Stamp};
use crate::{Error, Result, index::Cancellation};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;
use uuid::Uuid;

// The byte limit always applies, including cache hits. Uncached rows are still
// considered in this request, just not retained for the next page or filter.
const SCAN_LIMIT: u64 = 256 * 1024 * 1024;
const MAX_ROWS: usize = 10_000;
const TITLE_BYTES: usize = 512 * 1024;

#[derive(Default)]
pub(crate) struct Inventory(Mutex<Arc<Pages>>);

type Pages = HashMap<(i64, Uuid), Arc<Entry>>;

pub(crate) struct Scan {
    pub rows: Vec<Arc<Entry>>,
    pub complete: bool,
    pub unreadable: usize,
}

#[derive(Serialize)]
pub(crate) struct Entry {
    #[serde(skip)]
    stamp: Stamp,
    pub id: Uuid,
    pub title: Box<str>,
    pub updated: chrono::DateTime<chrono::FixedOffset>,
    pub pinned: bool,
    pub archived: bool,
    pub revision: String,
    pub bytes: i64,
    pub attachment_count: usize,
    pub shared_attachments: bool,
}

// Deserialize only metadata and visible attachment IDs. Hidden context and
// native state count toward ciphertext bytes, never the number of attachments.
#[derive(Deserialize)]
struct Stored {
    id: Uuid,
    title: String,
    updated: chrono::DateTime<chrono::FixedOffset>,
    #[serde(default)]
    pinned: bool,
    #[serde(default)]
    archived: bool,
    draft_attachments: Option<Vec<Attachment>>,
    turns: Option<Vec<Part>>,
}
#[derive(Deserialize)]
struct Attachment {
    id: String,
}
#[derive(Deserialize)]
struct Part {
    attachments: Option<Vec<Attachment>>,
}

impl Entry {
    pub fn read(files: &Files<'_>, id: Uuid) -> Result<Self> {
        let (stamp, bytes, revision) = files.reviewed(id)?;
        let v: Stored = serde_json::from_slice(&bytes)?;
        if v.id != id || v.title.len() > 4096 {
            return Err(Error::InvalidRecord);
        }
        let attachment_count = v
            .draft_attachments
            .into_iter()
            .flatten()
            .chain(
                v.turns
                    .into_iter()
                    .flatten()
                    .flat_map(|t| t.attachments)
                    .flatten(),
            )
            .map(|a| a.id)
            .collect::<BTreeSet<_>>()
            .len();
        Ok(Self {
            stamp,
            id,
            revision,
            attachment_count,
            shared_attachments: attachment_count > 0,
            title: v.title.into_boxed_str(),
            updated: v.updated,
            pinned: v.pinned,
            archived: v.archived,
            bytes: stamp.size() as i64,
        })
    }
}

impl Inventory {
    // When a scan holds an old generation, replace the whole table. The
    // pointer check in scan() then prevents republishing a deleted entry.
    pub fn discard(&self, owner: crate::Owner, id: Option<Uuid>) {
        let mut current = self.0.lock();
        if let Some(id) = id
            && let Some(map) = Arc::get_mut(&mut current)
        {
            map.remove(&(owner.0, id));
        } else {
            *current = Arc::default();
        }
    }

    pub fn scan(&self, files: &Files<'_>, cancel: &Cancellation) -> Result<Scan> {
        let prior = Arc::clone(&self.0.lock());
        let mut next = HashMap::with_capacity(prior.len());
        let mut rows = Vec::with_capacity(prior.len());
        let mut remaining = SCAN_LIMIT;
        let mut available = TITLE_BYTES;
        let mut unreadable = 0;
        let scan = files.visit_stamps(|id, stamp| {
            cancel.check()?;
            let stamp = match stamp {
                Ok(s) => s,
                Err(Error::Missing) => return Ok(()),
                Err(_) => {
                    unreadable += 1;
                    return Ok(());
                }
            };
            remaining = remaining.checked_sub(stamp.size()).ok_or(Error::Limit)?;
            // visit_stamps opens each real file with NOFOLLOW and checks its
            // type, link count, device, inode, size and both nanosecond clocks.
            let key = (files.owner.0, id);
            let entry = if let Some(item) = prior.get(&key).filter(|v| v.stamp == stamp) {
                Arc::clone(item)
            } else {
                match Entry::read(files, id) {
                    Ok(item)
                        if item.stamp == stamp && files.stamp(id).is_ok_and(|s| s == stamp) =>
                    {
                        Arc::new(item)
                    }
                    Err(Error::Missing) => return Ok(()),
                    _ => {
                        unreadable += 1;
                        return Ok(());
                    }
                }
            };
            if next.len() < MAX_ROWS && entry.title.len() <= available {
                available -= entry.title.len();
                next.insert(key, Arc::clone(&entry));
            }
            rows.push(entry);
            Ok(())
        });
        let complete = match scan {
            Ok(()) => unreadable == 0,
            Err(Error::Limit) => false,
            Err(e) => return Err(e),
        };
        cancel.check()?;
        // Never hold the cache lock while waiting for disk/CPU. A concurrent
        // scan may have published another, equally valid generation.
        let mut cache = self.0.lock();
        if Arc::ptr_eq(&prior, &cache) {
            *cache = Arc::new(next);
        }
        Ok(Scan {
            rows,
            complete,
            unreadable,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Owner, storage::Key};

    #[test]
    fn reuses_only_unchanged_owned_regular_records() {
        let root = tempfile::tempdir().unwrap();
        let key = Key::from_secret("synthetic-astering-test-service-key").unwrap();
        let files = Files::at(root.path(), &key, Owner::new(1).unwrap(), true).unwrap();
        let id = Uuid::new_v4();
        let save = |title: &str| {
            let raw = serde_json::json!({
                "title": title, "id": id, "updated":"2026-12-27T00:00:00Z",
                "draft_attachments": [{"id":"a"}],
                "turns": [{"attachments":[{"id":"a"},{"id":"b"}]}],
                "contexts": [[{"attachments":[{"id":"hidden"}]}]],
            });
            files
                .save_record(id, serde_json::to_vec(&raw).unwrap(), || Ok(()))
                .unwrap();
        };
        let cache = Inventory::default();
        let request = Cancellation(Arc::default());
        let list = || cache.scan(&files, &request).unwrap();
        save("alpha");
        let first = list();
        assert_eq!(first.rows[0].attachment_count, 2);
        let hit = list();
        assert!(Arc::ptr_eq(&first.rows[0], &hit.rows[0]));
        save("bravo");
        let fresh = list();
        assert_ne!(fresh.rows[0].revision, first.rows[0].revision);
        assert_eq!(&*fresh.rows[0].title, "bravo");
        let path = root
            .path()
            .join(".tcymc-ai/conversations/1")
            .join(format!("{id}.enc"));
        let dest = root.path().join("second");
        std::fs::hard_link(&path, &dest).unwrap();
        let invalid = list();
        assert!(!invalid.complete);
        assert!(invalid.rows.is_empty());
        assert_eq!(invalid.unreadable, 1);
        std::fs::remove_file(dest).unwrap();
        assert_eq!(list().rows.len(), 1);
        cache.discard(Owner::new(1).unwrap(), Some(id));
        assert!(cache.0.lock().is_empty());
        assert_eq!(list().rows.len(), 1);
        let held = Arc::clone(&cache.0.lock());
        cache.discard(Owner::new(1).unwrap(), None);
        assert!(cache.0.lock().is_empty());
        assert!(!Arc::ptr_eq(&held, &cache.0.lock()));
        assert_eq!(list().rows.len(), 1);
        std::fs::remove_file(path).unwrap();
        let empty = list();
        assert!(empty.complete);
        assert!(empty.rows.is_empty());
        assert!(cache.0.lock().is_empty());
    }
}

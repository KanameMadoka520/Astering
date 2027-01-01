use crate::{
    Error, ListQuery, Page, Result, Scope, Summary,
    record::{Record, Row, lower},
    storage::Files,
};
use chrono::{DateTime, FixedOffset};
use parking_lot::{Mutex, RwLock};
use serde::Serialize;
use std::{
    cmp::Reverse,
    collections::{BTreeMap, HashMap},
    sync::{
        Arc, Weak,
        atomic::{AtomicBool, Ordering},
    },
};
use uuid::Uuid;

type Position = (Reverse<bool>, Reverse<DateTime<FixedOffset>>, Uuid);

fn position(summary: &Summary) -> Position {
    (
        Reverse(summary.pinned),
        Reverse(summary.updated),
        summary.id,
    )
}

#[derive(Default)]
pub(crate) struct Index {
    rows: BTreeMap<Position, Arc<Row>>,
    by_id: HashMap<Uuid, Position>,
    archived: usize,
    // Invalidates outstanding search snapshots, including title-only matches.
    revision: Arc<()>,
}

impl Index {
    pub fn put(&mut self, row: Row) {
        Arc::make_mut(&mut self.revision);
        let key = position(&row.summary);
        if let Some(old) = self.by_id.insert(row.summary.id, key)
            && let Some(previous) = self.rows.remove(&old)
        {
            self.archived -= usize::from(previous.summary.archived);
        }
        self.archived += usize::from(row.summary.archived);
        self.rows.insert(key, Arc::new(row));
    }

    #[cfg(feature = "http")]
    pub fn remove(&mut self, id: Uuid) {
        if let Some(position) = self.by_id.remove(&id)
            && let Some(row) = self.rows.remove(&position)
        {
            Arc::make_mut(&mut self.revision);
            self.archived -= usize::from(row.summary.archived);
        }
    }

    pub fn len(&self) -> usize {
        self.by_id.len()
    }

    fn items(&self, scope: Scope) -> impl Iterator<Item = &Arc<Row>> {
        self.rows.values().filter(move |r| match scope {
            Scope::All => true,
            Scope::Active => !r.summary.archived,
            Scope::Archived => r.summary.archived,
        })
    }

    fn page(&self, query: &ListQuery) -> Page {
        let count = match query.scope {
            Scope::All => self.len(),
            Scope::Active => self.len() - self.archived,
            Scope::Archived => self.archived,
        };
        let items = self
            .items(query.scope)
            .skip(query.offset())
            .take(query.per_page)
            .map(|r| r.summary.clone())
            .collect();
        Page::new(query, count, items)
    }
}

#[derive(Clone, Copy, Default, Serialize)]
pub struct Metrics {
    /// Source ciphertext bytes actually read, excluding derived metadata.
    pub record_bytes: u64,
    pub records_opened: usize,
    pub cache_bytes: u64,
    pub reused: usize,
    pub cache_write_failed: bool,
}

impl Metrics {
    pub fn read(&mut self, bytes: u64) {
        self.records_opened += 1;
        self.record_bytes += bytes;
    }
}

pub(crate) struct Cancellation(pub Arc<AtomicBool>);

impl Cancellation {
    pub fn check(&self) -> Result<()> {
        if self.0.load(Ordering::Acquire) {
            return Err(Error::Cancelled);
        }
        Ok(())
    }
}

#[derive(Default)]
pub(crate) struct Account {
    // Writers take a shared guard. Only an explicit rebuild (or first load)
    // needs exclusive access, never a search or a per-conversation edit.
    pub lifecycle: RwLock<()>,
    pub index: Mutex<Option<Index>>,
    writers: Mutex<HashMap<Uuid, Weak<Mutex<()>>>>,
    pub cold: tokio::sync::Mutex<()>,
    pub search: Mutex<()>,
    #[cfg(feature = "http")]
    pub membership: Mutex<()>,
    #[cfg(feature = "http")]
    pub settings: Mutex<()>,
    #[cfg(feature = "http")]
    pub inventory: crate::storage::inventory::Inventory,
    pub drive_links: Mutex<crate::detail::drive::LinkIndex>,
}

impl Account {
    // All callers hold this conversation's writer slot and a lifecycle lease.
    pub fn replace<G>(
        &self,
        files: &Files<'_>,
        stamp: crate::storage::Stamp,
        record: &Record,
        patched: Vec<u8>,
        cancel: &Cancellation,
        authorize: impl FnOnce() -> Result<G>,
    ) -> Result<()> {
        let id = record.id;
        let mut row = record.index(stamp)?;
        cancel.check()?;
        let validate = || {
            cancel.check()?;
            if stamp != files.stamp(id)? {
                return Err(Error::Changed);
            }
            let grant = authorize()?;
            if stamp != files.stamp(id)? {
                return Err(Error::Changed);
            }
            cancel.check()?;
            Ok(grant)
        };
        match files.save_record(id, patched, validate) {
            Ok(updated) => {
                row.stamp = updated;
                if let Some(index) = self.index.lock().as_mut() {
                    index.put(row);
                }
            }
            Err(Error::Unknown) => {
                *self.index.lock() = None;
                return Err(Error::Unknown);
            }
            Err(e) => return Err(e),
        }

        Ok(())
    }

    pub fn writer(&self, id: Uuid) -> Arc<Mutex<()>> {
        let mut writers = self.writers.lock();
        writers.retain(|_, slot| slot.strong_count() > 0);
        if let Some(slot) = writers.get(&id).and_then(Weak::upgrade) {
            return slot;
        }
        let slot = Arc::new(Mutex::new(()));
        writers.insert(id, Arc::downgrade(&slot));
        slot
    }

    pub fn load<'a>(
        &self,
        files: impl FnOnce() -> Result<Files<'a>>,
        refresh: bool,
        cancel: &Cancellation,
    ) -> Result<Metrics> {
        let mut stats = Metrics::default();
        if !refresh && self.index.lock().is_some() {
            return Ok(stats);
        }
        let _exclusive = self.lifecycle.write();
        if !refresh && self.index.lock().is_some() {
            return Ok(stats);
        }
        // An unsuccessful refresh must not keep serving deleted or lost data.
        *self.index.lock() = None;
        cancel.check()?;
        let files = match files() {
            Ok(f) => f,
            Err(Error::Missing) => {
                *self.index.lock() = Some(Index::default());
                return Ok(stats);
            }
            Err(other) => return Err(other),
        };
        let mut cached = HashMap::new();
        if let Ok(bytes) = files.cache() {
            stats.cache_bytes = bytes.len() as u64;
            if let Ok(rows) = serde_json::from_slice::<Vec<Row>>(&bytes) {
                for row in rows {
                    cached.insert(row.summary.id, row);
                }
            }
        }
        let mut index = Index::default();
        files.visit(|id, stamp| {
            cancel.check()?;
            if let Some(row) = cached.remove(&id)
                && row.stamp == stamp
            {
                stats.reused += 1;
                index.put(row);
                return Ok(());
            }
            let (version, plain) = files.load_record(id)?;
            if version != stamp {
                return Err(Error::Changed);
            }
            stats.read(stamp.size());
            index.put(Record::from_bytes(&plain, id)?.index(stamp)?);
            Ok(())
        })?;
        cancel.check()?;
        if stats.records_opened > 0 || !cached.is_empty() {
            let rows: Vec<_> = index.rows.values().map(AsRef::as_ref).collect();
            // Always treat the snapshot as disposable. A read-only filesystem
            // can still serve validated histories, but must report repair failure.
            stats.cache_write_failed = files.save_cache(serde_json::to_vec(&rows)?).is_err();
        }
        *self.index.lock() = Some(index);
        Ok(stats)
    }

    pub fn page(&self, query: &ListQuery) -> Option<Page> {
        self.index.lock().as_ref().map(|index| index.page(query))
    }

    pub fn search<'a>(
        &self,
        query: &ListQuery,
        get_files: impl FnOnce() -> Result<Files<'a>>,
        stats: &mut Metrics,
        cancel: &Cancellation,
    ) -> Result<Page> {
        let _single = self.search.try_lock().ok_or(Error::Busy)?;
        let (revision, rows) = {
            let saved = self.index.lock();
            let index = saved.as_ref().ok_or(Error::Changed)?;
            (
                Arc::clone(&index.revision),
                index.items(query.scope).cloned().collect::<Vec<_>>(),
            )
        };
        if rows.is_empty() {
            return Ok(Page::new(query, 0, Vec::new()));
        }
        let files = get_files()?;
        let q = lower(query.q.trim());
        let mut items = Vec::new();
        let mut total = 0;
        for row in rows {
            cancel.check()?;
            if !lower(&row.summary.title).contains(&q) {
                if !row.terms.maybe_contains(&q) {
                    continue;
                }
                let (stamp, bytes) = files.load_record(row.summary.id)?;
                stats.read(stamp.size());
                if stamp != row.stamp {
                    return Err(Error::Changed);
                }
                if !Record::from_bytes(&bytes, row.summary.id)?.matches(&q) {
                    continue;
                }
            }
            if total >= query.offset() && items.len() < query.per_page {
                items.push(row.summary.clone());
            }
            total += 1;
        }
        let current = self.index.lock();
        if !current
            .as_ref()
            .is_some_and(|i| Arc::ptr_eq(&revision, &i.revision))
        {
            return Err(Error::Changed);
        }
        Ok(Page::new(query, total, items))
    }
}

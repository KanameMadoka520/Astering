//! Private conversation storage and per-account, disposable history indexes.
#![forbid(unsafe_code)]

mod admission;
mod index;
mod record;
mod storage;

#[cfg(test)]
mod tests;

#[cfg(feature = "http")]
pub mod animated_image;
#[cfg(feature = "http")]
pub mod camera;
#[cfg(feature = "http")]
mod detail;
#[cfg(feature = "http")]
mod http;
#[cfg(feature = "http")]
mod purge;
#[cfg(feature = "http")]
pub use astering_agent_runtime::{
    Call, Definition, Effect, Module, Options, Plan, ToolError, async_trait,
    speech::{Delta as SpeechDelta, SpeechEvent, SpeechFrame, SpeechMode, Transcript},
};
#[cfg(feature = "http")]
pub use http::settings::service::{
    CalorieRange, MealAnalysis, MealAnalysisInput, MealLanguage, MealPreset, ModelSession,
    SpeechModel, TextModel, TextReply, WellnessModel,
};
#[cfg(feature = "http")]
pub use http::tools::{
    ChatFile, ChatImage, HistoricalResult, MAX_CHAT_ATTACHMENTS, Tools, wellness_attachment_ids,
};
#[cfg(feature = "http")]
pub use storage::media::{DriveStorage, PendingDriveUpload};

use admission::Lane;
use index::{Account, Cancellation};
use parking_lot::Mutex;
use record::Record;
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};
use storage::{Files, Key};

#[cfg(feature = "http")]
pub use detail::drive::DriveUsage;
pub use index::Metrics;
pub use record::{Metadata, Receipt, Summary};
#[cfg(feature = "http")]
pub use storage::audit::{ArchiveAudit, inspect_archive};
pub use uuid::Uuid;

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error, Eq, PartialEq)]
pub enum Error {
    #[error("remote service unavailable")]
    Remote,
    #[error("invalid conversation configuration")]
    Config,
    #[error("invalid conversation owner")]
    Forbidden,
    #[error("no default text model has been selected")]
    NoAssistant,
    #[error("no new turns are available to summarize")]
    NoNewTurns,
    #[error("model not shared for scheduled use")]
    AutomationDenied,
    #[error("invalid pagination")]
    InvalidPage,
    #[error("invalid attachment")]
    InvalidAttachment,
    #[error("attachment in recycle bin")]
    Trashed,
    #[error("unavailable shared connection")]
    UnavailableChoice,
    #[error("shared connection destination is in use")]
    SharedDestinationChanged,
    #[error("invalid conversation metadata")]
    InvalidMetadata,
    #[error("conversation not found")]
    Missing,
    #[error("conversation reply changed")]
    ReplyChanged,
    #[error("conversation changed")]
    Changed,
    #[error("conversation record is unreadable")]
    InvalidRecord,
    #[error("conversation storage unavailable")]
    Storage,
    #[error("conversation write outcome unknown")]
    Unknown,
    #[error("unsafe conversation storage")]
    UnsafePath,
    #[error("conversation limit exceeded")]
    Limit,
    #[error("conversation store is busy")]
    Busy,
    #[error("conversation request cancelled")]
    Cancelled,
}

impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self::InvalidRecord
    }
}

/// Account identity for trusted adapters. Construct from an authenticated human
/// session, never deserialize it or grant access from an administrator role.
#[derive(Clone, Copy, Eq, PartialEq)]
pub struct Owner(i64);

impl Owner {
    pub fn new(id: i64) -> Result<Self> {
        (id > 0).then_some(Self(id)).ok_or(Error::Forbidden)
    }
}

#[derive(Default, Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    #[default]
    All,
    Active,
    Archived,
}

#[derive(Deserialize, Clone)]
#[serde(default)]
pub struct ListQuery {
    pub page: usize,
    pub per_page: usize,
    pub q: String,
    pub scope: Scope,
}

impl Default for ListQuery {
    fn default() -> Self {
        Self {
            page: 1,
            per_page: 0,
            q: String::new(),
            scope: Scope::All,
        }
    }
}

impl ListQuery {
    fn offset(&self) -> usize {
        (self.page - 1).saturating_mul(self.per_page)
    }
}

#[derive(Serialize)]
pub struct Page {
    pub items: Vec<Summary>,
    pub total: usize,
    pub page: usize,
    pub per_page: usize,
    pub total_pages: usize,
}

impl Page {
    fn new(query: &ListQuery, total: usize, items: Vec<Summary>) -> Self {
        Self {
            items,
            total,
            page: query.page,
            per_page: query.per_page,
            total_pages: total.div_ceil(query.per_page),
        }
    }
}

#[derive(Clone)]
pub struct Directory(Arc<Inner>);

struct Inner {
    #[cfg(feature = "http")]
    drive: Option<Box<dyn DriveStorage>>,
    #[cfg(feature = "http")]
    active: tokio_util::task::TaskTracker,
    #[cfg(feature = "http")]
    private_mcp: Option<astering_agent_runtime::mcp::PrivateRoute>,
    #[cfg(feature = "http")]
    private_models: astering_agent_runtime::trusted_models::ModelRoutes,
    #[cfg(feature = "http")]
    live: http::runs::Live,
    #[cfg(feature = "http")]
    jobs: http::automations::Jobs,
    base: PathBuf,
    key: Key,
    #[cfg(feature = "http")]
    model_binding_key: ring::hmac::Key,
    #[cfg(feature = "http")]
    push_key: Key,
    max_page: usize,
    accounts: Mutex<VecDeque<(Owner, Arc<Account>)>>,
    readers: Lane,
    writers: Lane,
    #[cfg(feature = "http")]
    uploads: Lane,
}

impl Inner {
    fn files(&self, user: Owner) -> Result<Files<'_>> {
        Files::at(&self.base, &self.key, user, false)
    }

    fn account(&self, user: Owner) -> Arc<Account> {
        // Operations hold a strong reference until the blocking job has really
        // stopped. Evict only idle accounts, never create two writer lock sets.
        let mut accounts = self.accounts.lock();
        let entry = accounts
            .iter()
            .position(|(id, _)| *id == user)
            .and_then(|i| accounts.remove(i))
            .unwrap_or_else(|| (user, Arc::default()));
        let account = Arc::clone(&entry.1);
        accounts.push_back(entry);
        while accounts.len() > 16 {
            if let Some(i) = accounts.iter().position(|(_, a)| Arc::strong_count(a) == 1) {
                accounts.remove(i);
            } else {
                break;
            }
        }
        account
    }
}

struct StopOnDrop(Arc<AtomicBool>);

impl Drop for StopOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

impl Directory {
    /// The caller has stopped admitting HTTP work and joined the scheduler.
    /// A tracked automation can still start a nested turn before it finishes.
    #[cfg(feature = "http")]
    pub async fn drain(&self) {
        self.0.active.close();
        self.0.active.wait().await;
    }

    /// Share a single instance across the process. The base is the same trusted
    /// directory as the legacy files.basepath, not its .tcymc-ai subdirectory.
    pub fn new(
        files_base_path: impl AsRef<Path>,
        service_secret: &str,
        max_items_per_page: usize,
    ) -> Result<Self> {
        let base = files_base_path.as_ref();
        if base.as_os_str().is_empty() || max_items_per_page == 0 {
            return Err(Error::Config);
        }
        Ok(Self(Arc::new(Inner {
            #[cfg(feature = "http")]
            drive: None,
            #[cfg(feature = "http")]
            active: Default::default(),
            #[cfg(feature = "http")]
            private_mcp: None,
            #[cfg(feature = "http")]
            private_models: Default::default(),
            #[cfg(feature = "http")]
            live: Default::default(),
            #[cfg(feature = "http")]
            jobs: Default::default(),
            base: base.to_owned(),
            key: Key::from_secret(service_secret)?,
            #[cfg(feature = "http")]
            model_binding_key: ring::hmac::Key::new(
                ring::hmac::HMAC_SHA256,
                service_secret.as_bytes(),
            ),
            #[cfg(feature = "http")]
            push_key: Key::domain(b"tcymc-bark-v1:", service_secret)?,
            max_page: max_items_per_page,
            accounts: Mutex::default(),
            readers: Lane::new(3, 12),
            writers: Lane::new(3, 12),
            #[cfg(feature = "http")]
            uploads: Lane::new(2, 0),
        })))
    }

    async fn job<T: Send + 'static>(
        &self,
        slots: &Lane,
        action: impl FnOnce(&Inner, &Cancellation) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let permit = slots.enter().await?;
        self.dispatch(permit, action).await
    }

    async fn dispatch<T: Send + 'static>(
        &self,
        permit: tokio::sync::OwnedSemaphorePermit,
        action: impl FnOnce(&Inner, &Cancellation) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let inner = self.0.clone();
        let signal = StopOnDrop(Arc::new(AtomicBool::new(false)));
        let cancellation = Cancellation(Arc::clone(&signal.0));
        tokio::task::spawn_blocking(move || {
            let _slot = permit;
            cancellation.check()?;
            action(&inner, &cancellation)
        })
        .await
        .map_err(|_| Error::Unknown)?
    }

    /// Reconcile after migrations or an offline restore. Missing, stale or
    /// unreadable derived data is rebuilt using only authenticated records.
    pub async fn reconcile(&self, user: Owner) -> Result<Metrics> {
        self.job(&self.0.readers, move |inner, cancel| {
            inner.account(user).load(|| inner.files(user), true, cancel)
        })
        .await
    }

    pub async fn list(&self, user: Owner, query: ListQuery) -> Result<Page> {
        Ok(self.measured_list(user, query).await?.0)
    }

    pub async fn measured_list(
        &self,
        user: Owner,
        mut query: ListQuery,
    ) -> Result<(Page, Metrics)> {
        if query.page == 0 || query.page > i64::MAX as usize || query.per_page > i64::MAX as usize {
            return Err(Error::InvalidPage);
        }
        if query.per_page == 0 || query.per_page > self.0.max_page {
            query.per_page = self.0.max_page;
        }
        let account = self.0.account(user);
        let ordinary = query.q.trim().is_empty();
        if ordinary && let Some(page) = account.page(&query) {
            return Ok((page, Metrics::default()));
        }
        // Coalesce a user's concurrent cold loads before allocating a scarce
        // blocking worker. Hot page reads do not touch the runtime or disk.
        let mut stats = if account.index.lock().is_none() {
            let _load = account.cold.lock().await;
            let load = Arc::clone(&account);
            self.job(&self.0.readers, move |inner, cancel| {
                load.load(|| inner.files(user), false, cancel)
            })
            .await?
        } else {
            Metrics::default()
        };
        if ordinary {
            return Ok((account.page(&query).ok_or(Error::Changed)?, stats));
        }
        self.job(&self.0.readers, move |inner, cancel| {
            let page = account.search(&query, || inner.files(user), &mut stats, cancel)?;
            Ok((page, stats))
        })
        .await
    }

    /// Metadata-only changes preserve all opaque contexts and durable receipts.
    pub async fn organize(&self, user: Owner, id: Uuid, change: Metadata) -> Result<Summary> {
        self.edit(
            user,
            id,
            move |r| r.organize(change),
            || Ok(()),
            |record, _| record.summary(),
        )
        .await
    }

    pub async fn mark_read(
        &self,
        user: Owner,
        id: Uuid,
        through_reply_id: String,
    ) -> Result<Receipt> {
        self.edit(
            user,
            id,
            move |r| r.mark_read(through_reply_id),
            || Ok(()),
            |record, _| record.receipt(),
        )
        .await
    }

    async fn edit<G, T: Send + 'static>(
        &self,
        user: Owner,
        id: Uuid,
        apply: impl FnOnce(&mut Record) -> Result<bool> + Send + 'static,
        authorize: impl FnOnce() -> Result<G> + Send + 'static,
        output: impl FnOnce(&Record, &[u8]) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        self.job(&self.0.writers, move |inner, cancel| {
            let account = inner.account(user);
            let _shared = account.lifecycle.read();
            let slot = account.writer(id);
            let _write = slot.lock();
            cancel.check()?;
            let files = inner.files(user)?;
            let (stamp, bytes) = files.load_record(id)?;
            #[cfg(feature = "http")]
            let mut record = Record::parse(&bytes, id, inner.live.get(user, id).is_some())?;
            #[cfg(not(feature = "http"))]
            let mut record = Record::from_bytes(&bytes, id)?;
            let changed = apply(&mut record)?;
            let response = output(&record, &bytes)?;
            if !changed {
                return Ok(response);
            }
            let patched = record.patch(&bytes)?;
            drop(bytes);
            account.replace(&files, stamp, &record, patched, cancel, authorize)?;
            Ok(response)
        })
        .await
    }
}

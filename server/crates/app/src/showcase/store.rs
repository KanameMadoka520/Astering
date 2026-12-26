//! File-compatible with pkg/modules/tcyshowcase. Keep the .pages.lock inode,
//! use no-follow descriptors and replace only a complete, synced snapshot.
use super::{Change, Document, OCCUPIED, Result, UNAVAILABLE};
use chrono::Utc;
use rustix::{
    fd::OwnedFd,
    fs::{self, AtFlags, FlockOperation, Mode, OFlags},
    io::Errno,
};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{Read, Write},
    os::unix::fs::MetadataExt,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

const SAFE: OFlags = OFlags::CLOEXEC
    .union(OFlags::NOFOLLOW)
    .union(OFlags::NONBLOCK);
const DIR: OFlags = SAFE.union(OFlags::DIRECTORY).union(OFlags::RDONLY);
const PRIVATE: Mode = Mode::RUSR.union(Mode::WUSR);
const PAGES: &str = "pages.json";
const FOLDER: &str = ".tcymc-public";
const MAX_BYTES: u64 = 64 * 1024 * 1024;
type Documents = BTreeMap<i64, Document>;

#[derive(Clone, Copy, PartialEq, Eq)]
struct Version(u64, u64, i64, i64, u64);
struct Cached {
    version: Version,
    data: Arc<Documents>,
}

pub(crate) struct Store {
    root: PathBuf,
    cache: Arc<Mutex<Option<Cached>>>,
    writers: Arc<Semaphore>,
    readers: Arc<Semaphore>,
}

impl Store {
    pub(crate) fn new(root: PathBuf) -> Self {
        Self {
            root,
            cache: Arc::default(),
            writers: Arc::new(Semaphore::new(1)),
            readers: Arc::new(Semaphore::new(8)),
        }
    }

    pub(super) async fn load(&self) -> Result<Arc<Documents>> {
        let permit = gate(&self.readers).await?;
        let root = self.root.clone();
        let cache = self.cache.clone();
        tokio::task::spawn_blocking(move || {
            let _slot = permit;
            let root = fs::open(root, DIR, Mode::empty()).map_err(|_| UNAVAILABLE)?;
            let dir = match fs::openat(root, FOLDER, DIR, Mode::empty()) {
                Ok(dir) => dir,
                Err(Errno::NOENT) => return Ok(Arc::default()),
                Err(_) => return Err(UNAVAILABLE),
            };
            let Some((file, version)) = open(&dir)? else {
                return Ok(Arc::default());
            };
            // Reopen on every read so .81 CLI changes are visible without a TTL.
            let mut slot = cache.lock().map_err(|_| UNAVAILABLE)?;
            if let Some(record) = slot.as_ref().filter(|c| c.version == version) {
                return Ok(record.data.clone());
            }
            let data = Arc::new(decode(file)?);
            *slot = Some(Cached {
                version,
                data: data.clone(),
            });
            Ok(data)
        })
        .await
        .map_err(|_| UNAVAILABLE)?
    }

    /// Called only from the post-commit, account-bound cleanup queue.
    pub(crate) async fn forget_retired(&self, id: i64) -> Result<()> {
        if id <= 0 {
            return Err(UNAVAILABLE);
        }
        if !self.load().await?.contains_key(&id) {
            return Ok(());
        }
        let mut writer = self.lease().await?;
        let cache = self.cache.clone();
        tokio::task::spawn_blocking(move || {
            if writer.data.remove(&id).is_some() {
                writer.flush()?;
                *cache.lock().map_err(|_| UNAVAILABLE)? = None;
            }
            Ok(())
        })
        .await
        .map_err(|_| UNAVAILABLE)?
    }

    pub(super) async fn lease(&self) -> Result<Lease> {
        let permit = gate(&self.writers).await?;
        let root = self.root.clone();
        tokio::task::spawn_blocking(move || {
            let parent = fs::open(root, DIR, Mode::empty()).map_err(|_| UNAVAILABLE)?;
            match fs::mkdirat(&parent, FOLDER, PRIVATE | Mode::XUSR) {
                Ok(()) => fs::fsync(&parent).map_err(|_| UNAVAILABLE)?,
                Err(Errno::EXIST) => (),
                Err(_) => return Err(UNAVAILABLE),
            }
            let dir = fs::openat(parent, FOLDER, DIR, Mode::empty()).map_err(|_| UNAVAILABLE)?;
            let lock = fs::openat(
                &dir,
                ".pages.lock",
                SAFE | OFlags::RDWR | OFlags::CREATE,
                PRIVATE,
            )
            .map_err(|_| UNAVAILABLE)?;
            let lock = File::from(lock);
            if !lock.metadata().is_ok_and(|m| m.is_file() && m.nlink() == 1) {
                return Err(UNAVAILABLE);
            }
            let deadline = Instant::now() + Duration::from_secs(3);
            loop {
                match fs::flock(&lock, FlockOperation::NonBlockingLockExclusive) {
                    Ok(()) => break,
                    Err(Errno::AGAIN | Errno::INTR) if Instant::now() < deadline => {
                        std::thread::sleep(Duration::from_millis(12))
                    }
                    Err(_) => return Err(UNAVAILABLE),
                }
            }
            let data = match open(&dir)? {
                Some((file, _)) => decode(file)?,
                None => Documents::new(),
            };
            Ok(Lease {
                dir,
                _lock: lock,
                _slot: permit,
                data,
            })
        })
        .await
        .map_err(|_| UNAVAILABLE)?
    }
}

async fn gate(s: &Arc<Semaphore>) -> Result<OwnedSemaphorePermit> {
    tokio::time::timeout(Duration::from_secs(3), s.clone().acquire_owned())
        .await
        .map_err(|_| UNAVAILABLE)?
        .map_err(|_| UNAVAILABLE)
}

fn open(dir: &OwnedFd) -> Result<Option<(File, Version)>> {
    let fd = match fs::openat(dir, PAGES, SAFE | OFlags::RDONLY, Mode::empty()) {
        Ok(fd) => fd,
        Err(Errno::NOENT) => return Ok(None),
        Err(_) => return Err(UNAVAILABLE),
    };
    let file = File::from(fd);
    let meta = file.metadata().map_err(|_| UNAVAILABLE)?;
    if !meta.is_file() || meta.nlink() != 1 || meta.len() > MAX_BYTES {
        return Err(UNAVAILABLE);
    }
    Ok(Some((
        file,
        Version(
            meta.dev(),
            meta.ino(),
            meta.ctime(),
            meta.ctime_nsec(),
            meta.len(),
        ),
    )))
}

fn decode(file: File) -> Result<Documents> {
    let mut data = Vec::new();
    if file
        .take(MAX_BYTES + 1)
        .read_to_end(&mut data)
        .map_err(|_| UNAVAILABLE)? as u64
        > MAX_BYTES
    {
        return Err(UNAVAILABLE);
    }
    serde_json::from_slice(&data).map_err(|_| UNAVAILABLE)
}

pub(super) struct Lease {
    dir: OwnedFd,
    _lock: File,
    _slot: OwnedSemaphorePermit,
    data: Documents,
}

impl Lease {
    pub(super) fn apply(mut self, id: i64, action: Change) -> Result<Document> {
        let mut state = self.data.remove(&id).unwrap_or_default();
        match action {
            Change::Save(draft) => state.draft = draft,
            Change::Publish(draft) => {
                if self
                    .data
                    .values()
                    .any(|d| d.published.as_ref().is_some_and(|p| p.slug == draft.slug))
                {
                    return Err(OCCUPIED);
                }
                state.published = Some(draft.clone());
                state.draft = draft;
                state.published_at =
                    Utc::now().to_rfc3339_opts(chrono::SecondsFormat::AutoSi, true);
            }
            Change::Unpublish => state.published = None,
        }
        self.data.insert(id, state.clone());
        self.flush()?;
        Ok(state)
    }

    fn flush(&self) -> Result<()> {
        let bytes = serde_json::to_vec(&self.data).map_err(|_| UNAVAILABLE)?;
        if bytes.len() as u64 > MAX_BYTES {
            return Err(UNAVAILABLE);
        }
        let temp = format!(".pages-{}", uuid::Uuid::new_v4());
        let fd = fs::openat(
            &self.dir,
            &temp,
            SAFE | OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL,
            PRIVATE,
        )
        .map_err(|_| UNAVAILABLE)?;
        let mut file = File::from(fd);
        if file.write_all(&bytes).is_err()
            || file.sync_all().is_err()
            || fs::renameat(&self.dir, &temp, &self.dir, PAGES).is_err()
        {
            let _ = fs::unlinkat(&self.dir, &temp, AtFlags::empty());
            return Err(UNAVAILABLE);
        }
        fs::fsync(&self.dir).map_err(|_| UNAVAILABLE)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink};

    #[tokio::test]
    async fn malformed_or_unsafe_files_are_never_overwritten() {
        let root = tempfile::tempdir().unwrap();
        let s = Store::new(root.path().to_owned());
        assert!(s.load().await.unwrap().is_empty());
        s.lease()
            .await
            .unwrap()
            .apply(1, Change::Unpublish)
            .unwrap();
        let dir = root.path().join(FOLDER);
        let file = dir.join(PAGES);
        assert!(s.load().await.unwrap().contains_key(&1));
        assert_eq!(fs::metadata(&file).unwrap().mode() & 0o777, 0o600);
        fs::write(&file, b"{\"1\":").unwrap();
        assert!(s.load().await.is_err());
        assert!(s.lease().await.is_err());
        assert_eq!(fs::read(&file).unwrap(), b"{\"1\":");
        fs::remove_file(&file).unwrap();
        let other = root.path().join("unrelated");
        fs::write(&other, b"{}").unwrap();
        symlink(&other, &file).unwrap();
        assert!(s.load().await.is_err());
        assert!(s.lease().await.is_err());
        assert_eq!(fs::read(other).unwrap(), b"{}");
    }
}

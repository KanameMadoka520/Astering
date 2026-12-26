//! Storage totals are a slower independent sample, never collected inline
//! on a request task. Follow no paths out of the selected data root.
use chrono::{DateTime, Utc};
use rustix::{
    fd::OwnedFd,
    fs::{self, AtFlags, Dir, FileType, Mode, OFlags},
};
use serde::Serialize;
use sqlx::PgPool;
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

const DIR: OFlags = OFlags::CLOEXEC
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::RDONLY);
const MAX_ENTRIES: usize = 1_000_000;
const LIMIT: Duration = Duration::from_secs(5);

#[derive(Default, Serialize, Clone)]
pub(super) struct Snapshot {
    files_bytes: Option<u64>,
    database_bytes: Option<i64>,
    sampled: Option<DateTime<Utc>>,
    refreshing: bool,
    #[serde(skip)]
    started: Option<Instant>,
}

pub(super) fn latest(cache: &Arc<Mutex<Snapshot>>, pool: &PgPool, root: &Path) -> Snapshot {
    let Ok(mut snapshot) = cache.lock() else {
        return Snapshot::default();
    };
    if !snapshot.refreshing
        && snapshot
            .started
            .is_none_or(|t| t.elapsed() >= Duration::from_secs(60))
    {
        let start = Instant::now();
        snapshot.refreshing = true;
        snapshot.started = Some(start);
        let output = cache.clone();
        let db = pool.clone();
        let path = root.to_path_buf();
        tokio::spawn(async move {
            let deadline = start + LIMIT;
            let files_bytes = tokio::task::spawn_blocking(move || scan(path, deadline))
                .await
                .ok()
                .flatten();
            let database_bytes = tokio::time::timeout_at(
                deadline.into(),
                sqlx::query_scalar("SELECT pg_database_size(current_database())::bigint")
                    .fetch_one(&db),
            )
            .await
            .ok()
            .and_then(|r| r.ok());
            if let Ok(mut row) = output.lock() {
                *row = Snapshot {
                    files_bytes,
                    database_bytes,
                    sampled: Some(Utc::now()),
                    refreshing: false,
                    started: Some(start),
                };
            }
        });
    }
    snapshot.clone()
}

struct Scan {
    left: usize,
    deadline: Instant,
    total: u64,
}
impl Scan {
    fn dir(&mut self, dir: OwnedFd, depth: u8) -> Option<()> {
        if depth == 0 {
            return None;
        }
        for entry in Dir::read_from(&dir).ok()? {
            let entry = entry.ok()?;
            let name = entry.file_name();
            if matches!(name.to_bytes(), b"." | b"..") {
                continue;
            }
            self.left = self.left.checked_sub(1)?;
            if self.deadline <= Instant::now() {
                return None;
            }
            let info = fs::statat(&dir, name, AtFlags::SYMLINK_NOFOLLOW).ok()?;
            match FileType::from_raw_mode(info.st_mode) {
                FileType::Directory => {
                    self.dir(fs::openat(&dir, name, DIR, Mode::empty()).ok()?, depth - 1)?
                }
                FileType::RegularFile => {
                    self.total = self.total.checked_add(u64::try_from(info.st_size).ok()?)?
                }
                _ => {}
            }
        }
        Some(())
    }
}
fn scan(root: PathBuf, deadline: Instant) -> Option<u64> {
    let mut scan = Scan {
        left: MAX_ENTRIES,
        deadline,
        total: 0,
    };
    scan.dir(fs::open(root, DIR, Mode::empty()).ok()?, 128)?;
    Some(scan.total)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_and_does_not_follow_links() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("files");
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("a"), b"1234").unwrap();
        std::fs::write(dir.path().join("outside"), b"private").unwrap();
        std::os::unix::fs::symlink(dir.path(), root.join("cycle")).unwrap();
        assert_eq!(scan(root.clone(), Instant::now() + LIMIT), Some(4));
        assert_eq!(scan(root, Instant::now()), None);
    }
}

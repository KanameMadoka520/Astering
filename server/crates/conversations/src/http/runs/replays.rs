//! One low-duty-cycle receipt cleaner per storage root in this application.
//! No request body or credential is retained in the queue.
use super::*;
use crate::{Directory, Inner, storage::commands};
use std::collections::BTreeSet;
use std::sync::Weak;
use tokio_util::sync::DropGuard;

type Queue = Arc<Mutex<BTreeSet<(Instant, i64)>>>;
const MAX_PENDING: usize = 1024;
pub(super) struct Cleaner {
    deadlines: Queue,
    _shutdown: DropGuard,
}
fn schedule(queue: &Queue, owner: Owner, delay: Duration) {
    let mut entries = queue.lock();
    let at = Instant::now() + delay;
    // One deadline per account. The sweep computes the next expiry under
    // the same lease used by admission, including work from another process.
    if let Some(old) = entries.iter().find(|(_, id)| *id == owner.0).copied() {
        if old.0 <= at {
            return;
        }
        entries.remove(&old);
    }
    if entries.len() < MAX_PENDING {
        entries.insert((at, owner.0));
    }
}
pub(super) fn schedule_cleanup(dir: &Directory, owner: Owner, delay: Duration) {
    start(dir);
    if let Some(task) = dir.0.live.cleaner.get() {
        schedule(&task.deadlines, owner, delay + Duration::from_secs(2));
    }
}
pub(in crate::http) fn start(dir: &Directory) {
    let Ok(runtime) = tokio::runtime::Handle::try_current() else {
        return;
    };
    dir.0.live.cleaner.get_or_init(|| {
        let weak = Arc::downgrade(&dir.0);
        let token = CancellationToken::new();
        let deadlines = Queue::default();
        let queue = deadlines.clone();
        let shutdown = token.clone().drop_guard();
        runtime.spawn(async move {
            tokio::select! {
                _ = token.cancelled() => (),
                _ = async {
                    // Let startup login and first requests take the disk slots.
                    tokio::time::sleep(Duration::from_secs(15)).await;
                    maintain(weak, queue).await;
                } => (),
            }
        });
        Cleaner {
            deadlines,
            _shutdown: shutdown,
        }
    });
}
fn due(queue: &Queue) -> Option<Owner> {
    let mut entries = queue.lock();
    if entries.first().is_some_and(|(at, _)| *at <= Instant::now()) {
        return entries.pop_first().map(|(_, id)| Owner(id));
    }
    None
}
async fn maintain(weak: Weak<Inner>, queue: Queue) {
    let mut scan = Instant::now();
    let mut cursor = None;
    let mut stale = Vec::new();
    loop {
        if scan <= Instant::now() && stale.is_empty() {
            let Some(inner) = weak.upgrade() else { return };
            let dir = Directory(inner);
            if let Ok(permit) = dir.0.readers.clone().try_acquire_owned() {
                let previous = cursor.take();
                match dir
                    .dispatch(permit, move |inner, cancel| {
                        commands::owners(&inner.base, previous, cancel)
                    })
                    .await
                {
                    Ok((owners, next)) => {
                        stale = owners;
                        cursor = next;
                        if cursor.is_none() {
                            scan = Instant::now() + Duration::from_secs(86400);
                        }
                    }
                    Err(_) => scan = Instant::now() + Duration::from_secs(3600),
                }
            }
        }
        // Keep active accounts responsive during cleanup of a cold root.
        for _ in 0..commands::BATCH {
            let Some(owner) = due(&queue).or_else(|| stale.pop()) else {
                break;
            };
            let Some(inner) = weak.upgrade() else { return };
            let dir = Directory(inner);
            let result = dir
                .job(&dir.0.writers, move |inner, cancel| {
                    cancel.check()?;
                    let files = commands::open(&inner.base, &inner.key, owner, false)?;
                    let account = inner.account(owner);
                    let _shared = account.lifecycle.try_read().ok_or(Error::Busy)?;
                    commands::cleanup(&files, chrono::Utc::now().timestamp())
                })
                .await;
            match result {
                Ok(Some(delay)) => schedule(&queue, owner, delay),
                Err(Error::Busy) => schedule(&queue, owner, Duration::from_secs(30)),
                _ => (),
            }
            drop(dir);
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        tokio::time::sleep(Duration::from_secs(15)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn one_cleaner_across_routers_cancels_with_directory() {
        let folder = tempfile::tempdir().unwrap();
        let dir = Directory::new(folder.path(), "local-fixture", 1).unwrap();
        start(&dir);
        let queue = Arc::downgrade(&dir.0.live.cleaner.get().unwrap().deadlines);
        start(&dir);
        schedule_cleanup(&dir, Owner(7), Duration::ZERO);
        let active = queue.upgrade().unwrap();
        assert_eq!(active.lock().len(), 1);
        assert!(due(&active).is_none());
        schedule(&active, Owner(71), Duration::ZERO);
        assert_eq!(due(&active).map(|v| v.0), Some(71));
        schedule(&active, Owner(7), Duration::from_secs(100));
        assert_eq!(active.lock().len(), 1);
        for id in 1..=MAX_PENDING + 1 {
            schedule(&active, Owner(id as i64), Duration::from_secs(100));
        }
        assert_eq!(active.lock().len(), MAX_PENDING);
        schedule(&active, Owner(7), Duration::ZERO);
        assert_eq!(due(&active).map(|v| v.0), Some(7));
        drop(active);
        drop(dir);
        tokio::time::timeout(Duration::from_secs(2), async {
            while queue.upgrade().is_some() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn restart_sweep_removes_expired_and_reschedules_busy_and_recent() {
        let folder = tempfile::tempdir().unwrap();
        let dir = Directory::new(folder.path(), "local-fixture", 1).unwrap();
        let owner = Owner(7);
        let files = |uid| commands::open(folder.path(), &dir.0.key, uid, true).unwrap();
        let now = chrono::Utc::now().timestamp();
        let reply = br#"{"reply":"confirmed"}"#;
        for (id, time) in [("expired", now - 900), ("live", now)] {
            commands::reserve(files(owner), id, "session".into(), time, Some(reply)).unwrap();
        }
        let busy =
            commands::reserve(files(Owner(71)), "active", "session".into(), now, None).unwrap();
        let receipt = folder
            .path()
            .join(".tcymc-ai/conversations/7/.run-receipts");
        let expired = receipt.join(crate::storage::fingerprint(b"expired"));
        let orphan = receipt.join(format!(".conversation-{}", Uuid::new_v4()));
        std::fs::write(&orphan, b"staged").unwrap();
        std::fs::File::open(&expired)
            .unwrap()
            .set_modified(std::time::SystemTime::now() - Duration::from_secs(900))
            .unwrap();
        let queue = Queue::default();
        let task = tokio::spawn(maintain(Arc::downgrade(&dir.0), queue.clone()));
        tokio::time::timeout(Duration::from_secs(3), async {
            while queue.lock().len() != 2 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        task.abort();
        assert!(!expired.exists() && !orphan.exists());
        let next: Vec<_> = queue.lock().iter().map(|(_, owner)| *owner).collect();
        assert_eq!(next, [71, 7]);
        assert_eq!(
            commands::replay(&files(owner), "live", "session", now)
                .unwrap()
                .map(|(bytes, _)| bytes)
                .as_deref(),
            Some(reply.as_slice())
        );
        drop(busy);
        assert!(matches!(
            commands::replay(&files(Owner(71)), "active", "session", now),
            Err(Error::Unknown)
        ));
    }
}

use super::{Bucket, Change, Denial, Rule};
use std::{
    collections::{BTreeSet, HashMap},
    sync::Mutex,
    time::{Instant, SystemTime, UNIX_EPOCH},
};

const MAX_BUCKETS: usize = 65_536;
struct Window {
    until: u64,
    hits: u32,
}

#[derive(Default)]
struct Index {
    records: HashMap<Bucket, Window>,
    deadlines: BTreeSet<(u64, Bucket)>,
}
pub(super) struct Windows {
    origin: Instant,
    epoch_ms: u64,
    index: Mutex<Index>,
}
impl Default for Windows {
    fn default() -> Self {
        Self {
            origin: Instant::now(),
            epoch_ms: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
            index: Mutex::default(),
        }
    }
}

impl Windows {
    pub(super) fn take(&self, bucket: Bucket, rule: Rule) -> Result<Change, Denial> {
        let mut index = self.index.lock().map_err(|_| Denial::Unavailable)?;
        index.take(
            bucket,
            rule,
            self.epoch_ms + self.origin.elapsed().as_millis() as u64,
        )
    }
    pub(super) fn refund(&self, bucket: Bucket, until: u64) -> Result<(), Denial> {
        let mut index = self.index.lock().map_err(|_| Denial::Unavailable)?;
        if let Some(window) = index.records.get_mut(&bucket)
            && window.until == until
        {
            window.hits = window.hits.saturating_sub(1);
        }
        Ok(())
    }
}

impl Index {
    fn take(&mut self, bucket: Bucket, rule: Rule, now: u64) -> Result<Change, Denial> {
        // Pace eviction even after a quiet period. Each bucket has exactly
        // one deadline, and a hot key never allocates per request.
        for _ in 0..16 {
            let Some(&(end, key)) = self.deadlines.first() else {
                break;
            };
            if end > now {
                break;
            }
            self.deadlines.pop_first();
            self.records.remove(&key);
        }
        if self
            .records
            .get(&bucket)
            .is_none_or(|entry| entry.until <= now)
        {
            if let Some(stale) = self.records.remove(&bucket) {
                self.deadlines.remove(&(stale.until, bucket));
            }
            if self.records.len() >= MAX_BUCKETS {
                return Err(Denial::Unavailable);
            }
            let mut until = now + rule.millis;
            if bucket.aligned() {
                until -= now % rule.millis;
            }
            self.deadlines.insert((until, bucket));
            self.records.insert(bucket, Window { until, hits: 0 });
        }
        let window = self.records.get_mut(&bucket).ok_or(Denial::Unavailable)?;
        let admitted = window.hits < rule.limit;
        if admitted {
            window.hits += 1;
        }
        Ok(Change {
            admitted,
            remaining: rule.limit.saturating_sub(window.hits),
            until: window.until,
            now,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::throttle::{Kind, RateLimits};
    #[test]
    fn credentials_refresh_and_ip_do_not_starve_each_other() {
        let mut index = Index::default();
        let mut take = |kind, ip: &str, now| {
            index
                .take(
                    Bucket::new(kind, ip.parse().unwrap()),
                    RateLimits::default().rule(kind),
                    now,
                )
                .unwrap()
        };
        for left in (0..10).rev() {
            let hit = take(Kind::Credentials, "::ffff:127.0.0.1", 1001);
            assert!(hit.admitted);
            assert_eq!(hit.remaining, left);
        }
        assert!(!take(Kind::Credentials, "127.0.0.1", 61000).admitted);
        assert!(take(Kind::Credentials, "127.0.0.1", 61001).admitted);
        assert_eq!(take(Kind::Refresh, "127.0.0.1", 61002).remaining, 59);
        assert_eq!(take(Kind::Credentials, "127.0.0.2", 61003).remaining, 9);
        assert_eq!(take(Kind::GlobalUser(1), "127.0.0.1", 61004).remaining, 99);
        assert_eq!(take(Kind::GlobalUser(1), "127.0.0.2", 61005).remaining, 98);
        assert_eq!(take(Kind::GlobalUser(-1), "127.0.0.2", 61006).remaining, 99);
        assert_eq!(take(Kind::AccountList, "127.0.0.1", 61005).remaining, 9);
        assert_eq!(take(Kind::PendingSocket, "127.0.0.1", 61005).remaining, 9);
        assert_eq!(take(Kind::PendingSpeech, "127.0.0.1", 61005).remaining, 9);
        for n in 0..60 {
            let from = if n % 2 == 0 { "127.0.0.1" } else { "::1" };
            assert!(take(Kind::ActiveSocket(1), from, 61006 + n).admitted);
        }
        assert!(!take(Kind::ActiveSocket(1), "127.0.0.2", 61067).admitted);
        assert!(take(Kind::ActiveSocket(2), "127.0.0.2", 61068).admitted);
        assert!(take(Kind::ActiveSpeech(1), "127.0.0.2", 61069).admitted);
        assert_eq!(index.deadlines.len(), index.records.len());
    }

    #[test]
    fn reauthentication_is_per_account_and_uses_its_own_fixed_deadline() {
        let mut index = Index::default();
        let mut take = |user, ip: &str, now| {
            let kind = Kind::Reauthentication(user);
            index
                .take(
                    Bucket::new(kind, ip.parse().unwrap()),
                    RateLimits::default().rule(kind),
                    now,
                )
                .unwrap()
        };
        for n in 0..10 {
            let hit = take(17, if n % 2 == 0 { "::1" } else { "192.0.2.7" }, 327 + n);
            assert!(hit.admitted);
            assert_eq!(hit.until, 900_327);
        }
        assert!(!take(17, "192.0.2.8", 900_326).admitted);
        assert!(take(18, "::1", 900_326).admitted);
        assert!(take(17, "::1", 900_327).admitted);
    }

    #[test]
    fn aligned_refund_cannot_decrement_a_later_budget() {
        let windows = Windows::default();
        let key = Bucket::new(Kind::Basic, "::1".parse().unwrap());
        let take = |now| {
            windows
                .index
                .lock()
                .unwrap()
                .take(
                    key,
                    Rule {
                        limit: 1,
                        millis: 60_000,
                    },
                    now,
                )
                .unwrap()
        };
        let receipt = take(58_100);
        assert_eq!(receipt.until, 60_000);
        assert!(!take(59_999).admitted);
        let newer = take(60_000);
        assert!(newer.admitted);
        windows.refund(key, receipt.until).unwrap();
        assert!(!take(60_001).admitted);
        windows.refund(key, newer.until).unwrap();
        assert!(take(60_002).admitted);
    }
}

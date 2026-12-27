//! Account-local, advisory warnings. Separate from admission limits: an
//! unavailable counter can never admit a login or lock an account.
use super::{Backend, Denial};
use crate::Identity;
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

pub(super) const WINDOW: u64 = 24 * 60 * 60;
pub(super) const QUIET: u64 = 15 * 60;
pub(super) const THRESHOLD: u8 = 3;
const CAPACITY: usize = 8192;

#[derive(Default)]
pub(super) struct Local(Mutex<Ledger>);
#[derive(Default)]
struct Ledger {
    entries: HashMap<i64, Attempt>,
    next_cleanup: Option<Instant>,
}
struct Attempt {
    count: u8,
    until: Instant,
}

impl Ledger {
    fn update(&mut self, uid: i64, successful: bool, now: Instant) -> Result<bool, Denial> {
        if successful {
            self.entries.remove(&uid);
            return Ok(false);
        }
        if self.next_cleanup.is_none_or(|t| t <= now) {
            self.entries.retain(|_, a| a.until > now);
            self.next_cleanup = Some(now + Duration::from_secs(60));
        }
        if self.entries.len() >= CAPACITY && !self.entries.contains_key(&uid) {
            return Err(Denial::Unavailable);
        }
        let entry = self.entries.entry(uid).or_insert(Attempt {
            count: 0,
            until: now,
        });
        if entry.until <= now {
            entry.count = 0;
        }
        if entry.count >= THRESHOLD {
            return Ok(false);
        }
        entry.count += 1;
        let alert = entry.count == THRESHOLD;
        entry.until = now + Duration::from_secs(if alert { QUIET } else { WINDOW });
        Ok(alert)
    }
}
impl Identity {
    pub(crate) async fn password_notice(&self, uid: i64, successful: bool) -> bool {
        let update = match &self.throttle.backend {
            Backend::Local(_) => self
                .throttle
                .alerts
                .0
                .lock()
                .map_err(|_| Denial::Unavailable)
                .and_then(|mut ledger| ledger.update(uid, successful, Instant::now())),
            Backend::Shared(store) => store.password_notice(uid, successful).await,
        };
        update.unwrap_or_else(|_| {
            tracing::event!(name:"Password warning counter unavailable",tracing::Level::WARN,{});
            false
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_consecutive_attempts_by_one_user_count() {
        let now = Instant::now();
        let mut counters = Ledger::default();
        for user in [11, 22] {
            for _ in 0..2 {
                assert!(!counters.update(user, false, now).unwrap());
            }
        }
        assert!(!counters.update(11, true, now).unwrap());
        assert!(!counters.update(11, false, now).unwrap());
        assert!(counters.update(22, false, now).unwrap());
        for _ in 0..6 {
            assert!(!counters.update(22, false, now).unwrap());
        }
        let later = now + Duration::from_secs(QUIET);
        for expected in [false, false, true] {
            assert_eq!(counters.update(22, false, later).unwrap(), expected);
        }
        let expired = now + Duration::from_secs(WINDOW + 1);
        assert!(!counters.update(11, false, expired).unwrap());
        assert!(!counters.update(11, false, expired).unwrap());
        assert_eq!(counters.entries.len(), 1);
    }
    #[test]
    fn overflow_cannot_evict_active_users() {
        let now = Instant::now();
        let mut counters = Ledger::default();
        for uid in 1..=CAPACITY as i64 {
            assert!(!counters.update(uid, false, now).unwrap());
        }
        assert!(counters.update(99000, false, now).is_err());
        assert!(!counters.update(1, false, now).unwrap());
        assert!(counters.update(1, false, now).unwrap());
        assert!(!counters.update(1, true, now).unwrap());
        assert!(!counters.update(99000, false, now).unwrap());
    }
}

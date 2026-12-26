//! Maintenance of expiring proofs. Authorization does not depend on these
//! sweeps running on time. Use separate short statements to keep lock ordering
//! independent of the interactive device and account operations.

use crate::{AuthError, Identity};
use chrono::Utc;
use std::time::Duration;

#[derive(Default, Debug, Eq, PartialEq)]
pub struct Expired {
    pub sessions: u64,
    pub devices: u64,
    pub bindings: u64,
    pub proofs: u64,
    pub grants: u64,
}

impl Identity {
    /// At most `batch` rows per table. Rows currently locked by an interactive
    /// operation are retried during a later sweep, never waited on.
    pub async fn cleanup_expired(&self, batch: u16) -> Result<Expired, AuthError> {
        let limit = i64::from(batch);
        let now = Utc::now().naive_utc();
        let (short, long) = self.config.cutoffs();
        let sessions = sqlx::query(
            "DELETE FROM sessions WHERE id IN (
                SELECT id FROM sessions WHERE (NOT is_long_session AND last_active<$1)
                    OR (is_long_session AND last_active<$2)
                ORDER BY id LIMIT $3 FOR UPDATE SKIP LOCKED)",
        )
        .bind(short)
        .bind(long)
        .bind(limit)
        .execute(&self.pool)
        .await?
        .rows_affected();
        let devices = sqlx::query(
            "DELETE FROM aster_account_devices WHERE id IN (
                SELECT id FROM aster_account_devices WHERE expires<$1
                ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED)",
        )
        .bind(now)
        .bind(limit)
        .execute(&self.pool)
        .await?
        .rows_affected();
        let bindings = sqlx::query(
            "DELETE FROM aster_remembered_accounts WHERE id IN (
                SELECT a.id FROM aster_remembered_accounts a
                WHERE NOT EXISTS(SELECT FROM aster_account_devices d WHERE d.id=a.device_id)
                   OR NOT EXISTS(SELECT FROM sessions s WHERE s.id=a.session_id)
                ORDER BY a.id LIMIT $1 FOR UPDATE OF a SKIP LOCKED)",
        )
        .bind(limit)
        .execute(&self.pool)
        .await?
        .rows_affected();
        // Keep initial registration confirmation links indefinitely. Only
        // pending address changes, password reset and account deletion expire.
        let proofs = sqlx::query(
            "DELETE FROM user_tokens WHERE id IN (
                SELECT t.id FROM user_tokens t WHERE t.created<$1 AND
                  (t.kind IN (1,3) OR (t.kind=2 AND EXISTS (
                      SELECT FROM users u WHERE u.id=t.user_id AND u.pending_email<>'')))
                ORDER BY t.id LIMIT $2 FOR UPDATE OF t SKIP LOCKED)",
        )
        .bind(now - chrono::Duration::days(1))
        .bind(limit)
        .execute(&self.pool)
        .await?
        .rows_affected();
        let grants=sqlx::query("DELETE FROM oauth_codes WHERE id IN (
            SELECT id FROM oauth_codes WHERE expires_at<=$1 ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED)")
             .bind(now).bind(limit).execute(&self.pool).await?.rows_affected();
        Ok(Expired {
            grants,
            sessions,
            devices,
            bindings,
            proofs,
        })
    }

    /// Start once in the application, never once per router or request.
    /// The process-level PostgreSQL pool is also the shutdown signal.
    pub fn start_maintenance(&self, immediate: bool) {
        let identity = self.clone();
        tokio::spawn(async move {
            const BATCH: u16 = 1_000;
            let hour = Duration::from_secs(3600);
            let start = tokio::time::Instant::now() + if immediate { Duration::ZERO } else { hour };
            let mut timer = tokio::time::interval_at(start, hour);
            timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                tokio::select! {
                    _=identity.pool.close_event()=>break,
                    _=timer.tick()=>{}
                }
                for _ in 0..10 {
                    match identity.cleanup_expired(BATCH).await {
                        Ok(count) => {
                            let full = [
                                count.sessions,
                                count.devices,
                                count.bindings,
                                count.proofs,
                                count.grants,
                            ]
                            .contains(&u64::from(BATCH));
                            tracing::debug!(?count, "Expired authentication records cleaned");
                            if !full {
                                break;
                            }
                        }
                        Err(_) => {
                            if !identity.pool.is_closed() {
                                tracing::warn!("Authentication cleanup interrupted");
                            }
                            break;
                        }
                    }
                }
            }
        });
    }
}

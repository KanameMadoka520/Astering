//! Optional, server-side Vikunja entitlements. Only a fresh response from a
//! pinned official origin may grant features. The legacy database record is
//! maintained for rollback, never treated as a signed proof at startup.
use crate::{
    Identity, IdentityConfig,
    admin::{Event, LicenseInfo},
};
use chrono::{DateTime, Utc};
use sqlx::PgPool;
use std::{
    sync::{Arc, RwLock},
    time::{Duration, Instant},
};
use uuid::Uuid;
use zeroize::Zeroizing;
mod audit;
pub(crate) use audit::Boundary;
pub use audit::{Activity, AuditActor, TaskEvent};
mod network;

const HOUR: Duration = Duration::from_secs(3600);
const MAX_AGE: Duration = Duration::from_secs(72 * 3600);
const INVALID: &str = "Could not initialize license status";
const ZERO: i64 = -62_135_596_800;

pub struct AuditOptions {
    pub path: std::path::PathBuf,
    pub max_mib: u32,
    pub max_age_days: u32,
}

pub(crate) struct Service {
    pool: PgPool,
    key: Zeroizing<String>,
    instance: String,
    audit: Option<audit::Writer>,
    deadline: Duration,
    state: RwLock<Option<State>>,
}

struct State {
    checked: Instant,
    info: LicenseInfo,
}

impl State {
    fn fresh(&self) -> bool {
        self.checked.elapsed() < MAX_AGE
            && !expired(self.info.expires_at)
            && Utc::now() >= self.info.validated_at
            && Utc::now() - self.info.validated_at < chrono::Duration::hours(72)
    }
}
fn expired(date: DateTime<Utc>) -> bool {
    date.timestamp() != ZERO && date <= Utc::now()
}

impl IdentityConfig {
    pub async fn configure_license(
        &mut self,
        pool: &PgPool,
        key: String,
        audit: Option<AuditOptions>,
        deadline: Duration,
    ) -> Result<(), &'static str> {
        let key = Zeroizing::new(key);
        if key.is_empty() {
            self.verified_features = None;
            return Ok(());
        }
        if key.len() > 8192 || key.trim() != key.as_str() || key.chars().any(char::is_control) {
            return Err("Invalid license key format");
        }
        let service = Arc::new(Service {
            pool: pool.clone(),
            key,
            instance: instance(pool).await?,
            audit: audit.map(audit::Writer::new).transpose()?,
            state: RwLock::new(None),
            deadline: deadline.clamp(Duration::from_secs(1), Duration::from_secs(10)),
        });
        service.refresh().await;
        let weak = Arc::downgrade(&service);
        tokio::spawn(async move {
            while let Some(delay) = weak.upgrade().map(|s| s.interval()) {
                tokio::time::sleep(delay).await;
                let Some(s) = weak.upgrade() else { break };
                if s.pool.is_closed() {
                    break;
                }
                s.refresh().await;
            }
        });
        self.verified_features = Some(service);
        Ok(())
    }
}

impl Identity {
    pub fn enabled_features(&self) -> Vec<String> {
        self.config
            .verified_features
            .as_ref()
            .and_then(|provider| provider.current(|info| info.features.clone()))
            .unwrap_or_default()
    }
    pub(crate) fn record_boundary(&self, actor: i64, event: Boundary) {
        if let Some(writer) = self
            .config
            .verified_features
            .as_deref()
            .and_then(Service::audit_writer)
        {
            writer.record_boundary(actor, event);
        }
    }
    /// Mirror .81 CreatedEvent for a confirmed database insert, including
    /// newly provisioned directory accounts and bots. A pending email
    /// activation does not change the fact an account was created.
    pub fn record_account_created(&self, id: i64) {
        self.record_boundary(id, Boundary::Created { system: false });
    }

    pub fn record_bot_status(&self, actor: &crate::Principal, bot: i64, old: i32, new: i32) {
        if old != new {
            self.record_boundary(actor.user_id.get(), Boundary::BotStatus { bot, old, new });
        }
    }

    pub fn record_export_requested(&self, actor: &crate::Principal) {
        self.record_boundary(actor.user_id.get(), Boundary::ExportRequested);
    }

    /// Shutdown only. No new events are accepted by this method.
    pub async fn drain_audit(&self) {
        if let Some(writer) = self
            .config
            .verified_features
            .as_deref()
            .and_then(|s| s.audit.as_ref())
        {
            writer.drain().await;
        }
    }

    pub fn time_tracking_enabled(&self) -> bool {
        self.config
            .verified_features
            .as_ref()
            .is_some_and(|s| s.has("time_tracking"))
    }
}
impl Service {
    fn current<T>(&self, f: impl FnOnce(&LicenseInfo) -> T) -> Option<T> {
        self.state
            .read()
            .ok()?
            .as_ref()
            .filter(|s| s.fresh())
            .map(|s| f(&s.info))
    }
    fn has(&self, which: &str) -> bool {
        self.current(|i| i.features.iter().any(|f| f == which))
            .unwrap_or(false)
    }
    fn interval(&self) -> Duration {
        self.current(|i| {
            if i.last_check_failed
                || (i.expires_at.timestamp() != ZERO
                    && i.expires_at - Utc::now() < chrono::Duration::hours(72))
            {
                HOUR
            } else {
                HOUR * 24
            }
        })
        .unwrap_or(HOUR)
    }
    pub(crate) fn user_invites(&self) -> bool {
        self.has("user_invites")
    }
    pub(crate) fn admin_panel(&self) -> bool {
        self.has("admin_panel")
    }
    pub(crate) fn license_info(&self) -> Option<LicenseInfo> {
        self.current(Clone::clone)
    }
    fn audit_writer(&self) -> Option<&audit::Writer> {
        self.audit.as_ref().filter(|_| self.has("audit_logs"))
    }

    pub(crate) fn record_admin(&self, actor: i64, event: Event) {
        if let Some(writer) = self.audit_writer() {
            writer.record_admin(actor, event);
        }
    }

    async fn refresh(&self) {
        let Some(mut response) = network::verify(self).await else {
            if let Ok(mut state) = self.state.write()
                && let Some(s) = state.as_mut()
            {
                s.info.last_check_failed = true;
            }
            tracing::warn!("License service unavailable. No new grants.");
            return;
        };
        let now = Utc::now();
        response.features.retain(|f| {
            matches!(
                f.as_str(),
                "user_invites" | "admin_panel" | "time_tracking" | "audit_logs"
            )
        });
        response.features.sort_unstable();
        response.features.dedup();
        let accepted = response.valid && !expired(response.expires_at);
        let persisted = if accepted {
            serde_json::to_string(&response).ok()
        } else {
            None
        };
        let state = accepted.then(|| State {
            checked: Instant::now(),
            info: LicenseInfo {
                licensed: true,
                instance_id: self.instance.clone(),
                features: response.features,
                max_users: response.max_users,
                expires_at: response.expires_at,
                validated_at: now,
                last_check_failed: false,
            },
        });
        if let Ok(mut guard) = self.state.write() {
            *guard = state
        }
        if sqlx::query("UPDATE license_status SET response=COALESCE($2,'{}'), validated_at=$3, updated=$4 WHERE instance_id=$1")
            .bind(&self.instance).bind(&persisted).bind(persisted.as_ref().map(|_|now.naive_utc())).bind(now.naive_utc())
            .execute(&self.pool).await.is_err(){
            tracing::warn!("License rollback cache unavailable");
        }
    }
}

async fn instance(pool: &PgPool) -> Result<String, &'static str> {
    let mut tx = pool.begin().await.map_err(|_| INVALID)?;
    sqlx::query("SELECT pg_advisory_xact_lock(0,hashtext('astering-license-instance'))")
        .execute(&mut *tx)
        .await
        .map_err(|_| INVALID)?;
    let records: Vec<String> =
        sqlx::query_scalar("SELECT instance_id FROM license_status ORDER BY id LIMIT 2 FOR UPDATE")
            .fetch_all(&mut *tx)
            .await
            .map_err(|_| INVALID)?;
    let id = match records.as_slice() {
        [id] if Uuid::parse_str(id).is_ok_and(|v| !v.is_nil()) => id.clone(),
        [] => {
            let id = Uuid::new_v4().to_string();
            sqlx::query("INSERT INTO license_status(instance_id,response,created,updated) VALUES($1,'{}',now(),now())")
                .bind(&id).execute(&mut *tx).await.map_err(|_|INVALID)?;
            id
        }
        _ => return Err(INVALID),
    };
    tx.commit().await.map_err(|_| INVALID)?;
    Ok(id)
}

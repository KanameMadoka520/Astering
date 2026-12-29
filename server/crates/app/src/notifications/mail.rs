//! Durable, commit-ordered notification mail. Explicit reminders and daily
//! digests have separate preferences. Neither mail transport nor tombstone
//! retention is required to read the private .81 inbox.
use super::*;
use crate::{access::ProjectId, config::setting};
use chrono::{DateTime, NaiveDate, Utc};
use chrono_tz::Tz;
use std::time::Duration;
use tokio::task::JoinHandle;

mod daily;
mod delivery;
pub(crate) mod hooks;
mod projection;
mod rules;
mod warnings;

const MIGRATE: &str = "Notification mail capture and overdue scheduling require server/migrations/0005_notification_mail.up.sql";
const PREPARE: &str = "SELECT (SELECT bool_and(has_table_privilege(tbl,action))
        FROM unnest(ARRAY['astering_notification_outbox','astering_overdue_receipts']) tbl
        CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) action)
 AND has_sequence_privilege(pg_get_serial_sequence('astering_notification_outbox','id'),'USAGE')
 AND has_table_privilege('astering_overdue_state','SELECT')
 AND has_table_privilege('astering_overdue_state','UPDATE')
 AND EXISTS(SELECT FROM astering_overdue_state WHERE singleton)
 AND EXISTS(SELECT FROM pg_trigger WHERE tgrelid='notifications'::regclass
    AND tgfoid='astering_notification_mail()'::regprocedure
    AND tgname='astering_mail' AND tgenabled IN ('O','A'))";

#[derive(Clone, Copy)]
pub(crate) struct Options {
    pub(crate) capture: bool,
    pub(crate) reminders: bool,
    warnings: bool,
    deliver: bool,
    overdue: bool,
    default_time: chrono::NaiveTime,
}
fn flag(key: &str, default: &str) -> std::result::Result<bool, &'static str> {
    match setting(key, default).to_ascii_lowercase().as_str() {
        "true" | "1" => Ok(true),
        "false" | "0" => Ok(false),
        _ => Err("Expected 0 or 1 for notification mail flags"),
    }
}
impl Options {
    pub(crate) fn load() -> std::result::Result<Self, &'static str> {
        let deliver = flag("JOBS_NOTIFICATION_MAIL", "0")?;
        let capture = flag("NOTIFICATION_MAIL_CAPTURE", "0")? || deliver;
        let warnings = flag("JOBS_ACCOUNT_WARNINGS", "0")?;
        if warnings && !capture {
            return Err("Account warnings require notification mail capture");
        }
        let overdue = flag("JOBS_OVERDUE", "0")?;
        let reminders = flag("SERVICE_ENABLEEMAILREMINDERS", "1")?;
        if overdue && !(capture && reminders || crate::webhooks::capture()?) {
            return Err("Overdue worker requires notification reminder capture or webhook capture");
        }
        let time = setting("DEFAULTSETTINGS_OVERDUE_TASKS_REMINDERS_TIME", "09:00");
        let default_time = chrono::NaiveTime::parse_from_str(&time, "%H:%M")
            .map_err(|_| "Expected HH:MM for default overdue time")?;
        Ok(Self {
            capture,
            reminders,
            warnings,
            deliver,
            overdue,
            default_time,
        })
    }
}
#[derive(Clone)]
struct Worker {
    app: Application,
    options: Options,
    zone: Tz,
}
impl Application {
    pub async fn start_notification_mail(
        &self,
    ) -> std::result::Result<Option<JoinHandle<()>>, &'static str> {
        let options = Options::load()?;
        if !(options.capture || options.overdue) {
            return Ok(None);
        }
        if !sqlx::query_scalar::<_, bool>(PREPARE)
            .fetch_one(&self.0.pool)
            .await
            .map_err(|_| MIGRATE)?
        {
            return Err(MIGRATE);
        }
        if !(options.deliver || options.overdue || options.warnings) {
            return Ok(None);
        }
        let zone = self
            .0
            .timezone
            .parse()
            .map_err(|_| "Invalid service timezone for reminders")?;
        let worker = Worker {
            app: self.clone(),
            options,
            zone,
        };
        worker.warning_check().await?;
        Ok(Some(tokio::spawn(async move {
            tokio::join!(
                worker.run_mail(),
                worker.run_calendar(),
                worker.run_warnings()
            );
        })))
    }
}
impl Worker {
    fn pool(&self) -> &sqlx::PgPool {
        &self.app.0.pool
    }
    async fn pause(&self, delay: Duration) -> bool {
        tokio::select! {
            _ = self.app.0.stopping.cancelled() => true,
            _ = self.pool().close_event() => true,
            _ = tokio::time::sleep(delay) => false,
        }
    }
    async fn run_warnings(&self) {
        if !self.options.warnings {
            return;
        }
        let mut next = tokio::time::Instant::now();
        while !self.app.0.stopping.is_cancelled() {
            if tokio::time::Instant::now() >= next {
                let delay = if self.warning_scan().await.is_err() {
                    tracing::warn!("Account warning scan deferred");
                    60
                } else {
                    3600
                };
                next = tokio::time::Instant::now() + Duration::from_secs(delay);
            }
            if self.app.0.stopping.is_cancelled() {
                break;
            }
            let delay = if !self.options.deliver {
                next.saturating_duration_since(tokio::time::Instant::now())
            } else {
                match self.send_warning().await {
                    Ok(true) => Duration::from_millis(5),
                    Ok(false) => Duration::from_secs(5),
                    Err(_) => {
                        tracing::warn!("Account warning delivery deferred");
                        Duration::from_secs(15)
                    }
                }
            };
            if self.pause(delay).await {
                break;
            }
        }
    }
    async fn run_mail(&self) {
        if !self.options.deliver {
            return;
        }
        while !self.app.0.stopping.is_cancelled() {
            let delay = match self.dispatch().await {
                Ok(true) => Duration::from_millis(5),
                Ok(false) => Duration::from_secs(2),
                Err(_) => {
                    tracing::warn!(
                        "Mail job deferred; delivery state must be checked before retry"
                    );
                    Duration::from_secs(5)
                }
            };
            if self.pause(delay).await {
                break;
            }
        }
    }
    async fn run_calendar(&self) {
        let mut next = tokio::time::Instant::now();
        while !self.app.0.stopping.is_cancelled() {
            if tokio::time::Instant::now() >= next {
                if self.schedule().await.is_err() {
                    tracing::warn!("Daily summary scan rolled back")
                }
                next = tokio::time::Instant::now() + Duration::from_secs(15);
            }
            if !self.options.overdue {
                if self.pause(Duration::from_secs(3600)).await {
                    break;
                }
                continue;
            }
            let delay = match self.fanout().await {
                Ok(true) => Duration::from_millis(2),
                Ok(false) => Duration::from_secs(5),
                Err(_) => {
                    tracing::warn!("Daily summary planning rolled back");
                    Duration::from_secs(5)
                }
            };
            if self.pause(delay).await {
                break;
            }
        }
    }
}

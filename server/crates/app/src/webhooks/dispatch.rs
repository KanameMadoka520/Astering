//! Per-subscription FIFO with short database leases. A worker restart after
//! delivery can replay a message, so retries keep the identical delivery ID.
use super::{Application, Result, destination, enabled, setting};
use crate::access::{Access, ProjectId};
use astering_agent_runtime::{Failure, webhook_request};
use hmac::{Hmac, Mac};
use sha2::Sha256;
use sqlx::PgPool;
use std::time::Duration;
use tokio::task::JoinHandle;

fn flag(key: &str) -> std::result::Result<bool, &'static str> {
    match setting(key, "0").to_ascii_lowercase().as_str() {
        "1" | "true" => Ok(true),
        "0" | "false" => Ok(false),
        _ => Err("Invalid webhook worker or capture flag"),
    }
}

pub(crate) fn capture() -> std::result::Result<bool, &'static str> {
    let on = flag("WEBHOOKS_CAPTURE")? || flag("JOBS_WEBHOOKS")?;
    if on && !enabled() {
        return Err("Webhook capture requires WEBHOOKS_ENABLED");
    }
    Ok(on)
}
impl Application {
    pub async fn start_webhooks(
        &self,
    ) -> std::result::Result<Option<JoinHandle<()>>, &'static str> {
        if !self.0.capture_hooks {
            return Ok(None);
        }
        let pool = self.0.pool.clone();
        let err = "Webhook capture requires server/migrations/0003_webhooks.up.sql";
        let ok=sqlx::query_scalar::<_,bool>("SELECT (SELECT bool_and(has_table_privilege('astering_webhook_outbox',action))
            FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) action)
            AND has_sequence_privilege(pg_get_serial_sequence('astering_webhook_outbox','id'),'USAGE')
            AND (SELECT count(*)=9 FROM pg_trigger WHERE tgfoid='astering_hook_change()'::regprocedure
            AND tgname='astering_hooks' AND tgenabled IN ('O','A'))").fetch_one(&pool).await.map_err(|_|err)?;
        if !ok {
            return Err(err);
        }
        if !flag("JOBS_WEBHOOKS")? {
            return Ok(None);
        }
        let timeout = setting("WEBHOOKS_TIMEOUTSECONDS", "30")
            .parse::<u64>()
            .ok()
            .filter(|n| (1..=300).contains(n))
            .ok_or("Webhook timeout must be 1..300 seconds")?;
        let worker = Worker {
            pool,
            timeout,
            allow_http: flag("WEBHOOKS_ALLOWHTTP")?,
        };
        Ok(Some(tokio::spawn(async move {
            loop {
                let delay = match worker.tick().await {
                    Ok(true) => Duration::from_millis(5),
                    Ok(false) => Duration::from_secs(2),
                    Err(_) => {
                        tracing::warn!("Webhook worker deferred a delivery");
                        Duration::from_secs(5)
                    }
                };
                tokio::select! {
                    _=tokio::time::sleep(delay)=>{},
                    _=worker.pool.close_event()=>break,
                }
            }
        })))
    }
}

struct Worker {
    pool: PgPool,
    timeout: u64,
    allow_http: bool,
}

#[derive(sqlx::FromRow)]
struct Job {
    id: i64,
    owner_id: i64,
    project_id: i64,
    attempts: i32,
    event_name: String,
    body: String,
    hook_project: i64,
    target_url: String,
    secret: String,
    username: String,
    password: String,
    valid: bool,
    related: Option<i64>,
}
const CLAIM: &str = include_str!("claim.sql");
impl Worker {
    async fn tick(&self) -> Result<bool> {
        let lease = uuid::Uuid::new_v4().to_string();
        let job = sqlx::query_as::<_, Job>(CLAIM)
            .bind(&lease)
            .bind((self.timeout + 30) as f64)
            .fetch_optional(&self.pool)
            .await?;
        let Some(job) = job else { return Ok(false) };
        // A grant, account or subscription can disappear while a message
        // waits. Unavailable data must never be republished on a later retry.
        let retry = if job.valid && job.attempts <= 8 && self.permitted(&job).await? {
            tokio::time::timeout(Duration::from_secs(self.timeout), self.send(&job))
                .await
                .unwrap_or(true)
        } else {
            false
        };
        if retry && job.attempts < 8 {
            let backoff = (5_i32 << job.attempts).min(600);
            sqlx::query(
                "UPDATE astering_webhook_outbox SET lease=NULL,
                available_at=now()+make_interval(secs=>$3) WHERE id=$1 AND lease=$2::text::uuid",
            )
            .bind(job.id)
            .bind(&lease)
            .bind(f64::from(backoff))
            .execute(&self.pool)
            .await?;
        } else {
            sqlx::query("DELETE FROM astering_webhook_outbox WHERE id=$1 AND lease=$2::text::uuid")
                .bind(job.id)
                .bind(&lease)
                .execute(&self.pool)
                .await?;
        }
        Ok(true)
    }
    async fn permitted(&self, job: &Job) -> Result<bool> {
        let mut db = self.pool.acquire().await?;
        let access = Access::for_user(&mut db, job.owner_id).await?;
        if access.permission(ProjectId(job.project_id)).is_err()
            || (job.hook_project > 0
                && access.permission(ProjectId(job.hook_project)).unwrap_or(-1) < 1)
        {
            return Ok(false);
        }
        if matches!(
            job.event_name.as_str(),
            "task.overdue" | "tasks.overdue" | "task.reminder.fired"
        ) {
            return crate::notifications::mail::hooks::permitted(
                &mut db,
                job.owner_id,
                job.hook_project == 0,
                &access,
                &job.body,
            )
            .await;
        }
        if let Some(other) = job.related {
            let pid =
                sqlx::query_scalar::<_, ProjectId>("SELECT project_id FROM tasks WHERE id=$1")
                    .bind(other)
                    .fetch_optional(&mut *db)
                    .await?;
            if !pid.is_some_and(|p| access.permission(p).is_ok()) {
                return Ok(false);
            }
        }
        Ok(true)
    }
    // Return true only for retryable failures. Never log target, credentials,
    // message, redirected URL, untrusted response, or raw HTTP error text.
    async fn send(&self, job: &Job) -> bool {
        let Ok(url) = destination(&job.target_url) else {
            return false;
        };
        let mut request = match webhook_request(url, self.allow_http).await {
            Ok(r) => r,
            Err(e) => return matches!(e, Failure::Transport),
        };
        request = request
            .header("Content-Type", "application/json")
            .header(
                "User-Agent",
                concat!("Astering/", env!("CARGO_PKG_VERSION")),
            )
            .header("X-Astering-Delivery", job.id.to_string());
        if !job.secret.is_empty() {
            request = request.header(
                "X-Vikunja-Signature",
                signature(job.secret.as_bytes(), job.body.as_bytes()),
            )
        }
        if !job.username.is_empty() && !job.password.is_empty() {
            request = request.basic_auth(&job.username, Some(&job.password))
        }
        match request.body(job.body.clone()).send().await {
            Err(_) => true,
            Ok(response) => {
                response.status().is_server_error()
                    || matches!(response.status().as_u16(), 408 | 425 | 429)
            }
        }
    }
}

fn signature(secret: &[u8], bytes: &[u8]) -> String {
    let mut tag = Hmac::<Sha256>::new_from_slice(secret).expect("HMAC accepts any key length");
    tag.update(bytes);
    format!("{:x}", tag.finalize().into_bytes())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn signs_exact_payload_bytes() {
        assert_eq!(
            signature(b"key", b"The quick brown fox jumps over the lazy dog"),
            "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8"
        );
    }
}

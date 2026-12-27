//! Read-only Android scheduling grants. An installation ID is a rotation
//! key within one account, never an identity proof or a device credential.
use crate::object::NamedJson;
pub(crate) mod schedule;
mod unread;

use crate::{
    Actor, Application, Problem, Result,
    access::{SharedActor, Subject},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::StatusCode,
    routing::{get, post},
};
use chrono::{Duration, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

pub(crate) fn routes() -> Router<Application> {
    Router::new()
        .route("/user/client/notifications/token", post(issue))
        .route("/client/notifications/snapshot", get(snapshot))
        .layer(DefaultBodyLimit::max(4096))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Install {
    installation_id: String,
    device_name: String,
}
impl Install {
    fn prefix(&self) -> Result<String> {
        if !self
            .installation_id
            .parse::<Uuid>()
            .is_ok_and(|id| !id.is_nil() && id.to_string() == self.installation_id)
            || !(1..=80).contains(&self.device_name.chars().count())
            || self.device_name.trim() != self.device_name
            || self.device_name.contains(char::is_control)
        {
            return Err(Problem::Request(
                StatusCode::BAD_REQUEST,
                20005,
                "Use a canonical installation UUID and a device name of 1–80 characters without control characters.",
            ));
        }
        Ok(format!(
            "Astering Android notifications [{}] ",
            self.installation_id
        ))
    }
}

async fn issue(
    State(app): State<Application>,
    actor: Actor,
    NamedJson(req): NamedJson<Install>,
) -> Result<(StatusCode, Json<Value>)> {
    let prefix = req.prefix()?;
    let uid = actor.id();
    let mut tx = app.0.pool.begin().await?;
    // Serialize replacements and the ten-installation cap before taking
    // session locks. A failure below rolls back the retired grant as well.
    sqlx::query("SELECT id FROM users WHERE id=$1 FOR UPDATE")
        .bind(uid)
        .execute(&mut *tx)
        .await?;
    actor.0.revalidate(&mut tx).await?;
    let now = Utc::now();
    let expires = now + Duration::days(30);
    let permissions = json!({"client":["notifications_snapshot"]});
    const GRANTS: &str = " FROM api_tokens WHERE owner_id=$1 AND permissions::jsonb=$2::jsonb
        AND starts_with(title,'Astering Android notifications [')";
    let retired: Vec<i64> = sqlx::query_scalar(&format!(
        "DELETE{GRANTS} AND (expires_at<=$3 OR starts_with(title,$4)) RETURNING id"
    ))
    .bind(uid)
    .bind(&permissions)
    .bind(now.naive_utc())
    .bind(&prefix)
    .fetch_all(&mut *tx)
    .await?;
    let count: i64 = sqlx::query_scalar(&format!("SELECT count(*){GRANTS}"))
        .bind(uid)
        .bind(&permissions)
        .fetch_one(&mut *tx)
        .await?;
    if count >= 10 {
        return Err(Problem::Request(
            StatusCode::CONFLICT,
            20005,
            "At most 10 Android notification devices may be authorized. Revoke an unused device in API tokens first.",
        ));
    }
    let (secret, digest) = app.0.auth.new_api_key()?;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO api_tokens(owner_id,title,permissions,created,expires_at,token_sha256)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING id",
    )
    .bind(uid)
    .bind(prefix + &req.device_name)
    .bind(permissions)
    .bind(now.naive_utc())
    .bind(expires.naive_utc())
    .bind(digest)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    app.0.auth.record_token_issued(&actor.0, id, uid);
    for token in retired {
        app.0.auth.record_token_revoked(&actor.0, token);
    }
    Ok((StatusCode::CREATED,app.envelope("ClientNotificationGrantBody",json!({
        "token":secret.as_str(),"token_id":id,"user_id":uid,"scope":"client:notifications_snapshot",
        "server_time":now,"expires_at":expires
    }))))
}

async fn snapshot(State(app): State<Application>, actor: SharedActor) -> Result<Json<Value>> {
    tokio::time::timeout(std::time::Duration::from_secs(10), read(app, actor))
        .await
        .map_err(|_| {
            Problem::Request(
                StatusCode::SERVICE_UNAVAILABLE,
                0,
                "Notification snapshot timed out.",
            )
        })?
}

async fn read(app: Application, actor: SharedActor) -> Result<Json<Value>> {
    let uid = actor.id();
    let expiry = match &actor {
        SharedActor::Key(key) => Some(key.expires_at()),
        SharedActor::Link(_) => return Err(Problem::denied()),
        SharedActor::Human(_) => None,
    };
    let (mut tx, acl) = app.snapshot(&actor).await?;
    let stored: String = sqlx::query_scalar(
        "SELECT coalesce(timezone,'')
        FROM users WHERE id=$1 AND status=0 AND COALESCE(bot_owner_id,0)=0",
    )
    .bind(uid)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(Problem::denied)?;
    let site = app.0.timezone.parse().map_err(|_| Problem::invalid())?;
    let timezone = crate::tasks::account_zone(&stored, site);
    let now = Utc::now();
    let end = now + Duration::days(7);
    let limit = now + Duration::hours(24);
    let valid_until = expiry.map_or(limit, |at| at.min(limit));
    let ids = acl.ids();
    let window = schedule::Window {
        uid,
        projects: &ids,
        now,
        end,
    };
    let (tasks, tasks_complete, mut counts) = window.tasks(&mut tx, timezone).await?;
    let (reminders, reminders_complete) = window.reminders(&mut tx).await?;
    let events = unread::read(&mut tx, uid, &ids).await?;
    tx.commit().await?;
    counts["unread_notifications"] = events.count.into();
    Ok(app.envelope(
        "ClientNotificationSnapshot",
        json!({
            "schema_version":1,"user_id":uid,"generated_at":now,"timezone":timezone.name(),
            "horizon_end":end,"valid_until":valid_until,"counts":counts,
            "tasks":tasks,"tasks_complete":tasks_complete,
            "reminders":reminders,"reminders_complete":reminders_complete,
            "notifications":events.items,"notifications_complete":events.complete,
            "newest_notification_id":events.newest,
        }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn canonical_identifiers_and_device_labels() {
        let mut i = Install {
            installation_id: "17c42506-c9cc-43cd-9a30-91a42ae80a92".into(),
            device_name: "语".repeat(80),
        };
        assert!(i.prefix().is_ok());
        for s in [" abc", "a\n1", "abc ", "", "\u{7f}"] {
            i.device_name = s.to_string();
            assert!(i.prefix().is_err());
        }
        i.device_name = "Phone".into();
        i.installation_id = i.installation_id.to_uppercase();
        assert!(i.prefix().is_err());
        i.installation_id = Uuid::nil().to_string();
        assert!(i.prefix().is_err());
    }
}

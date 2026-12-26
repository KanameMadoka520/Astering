use axum::{extract::State, http::HeaderMap, response::Response};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
pub(super) mod preferences;
use serde_json::{Value, json};

use crate::{Api, AuthError};

#[derive(Default, Deserialize, Serialize, sqlx::FromRow)]
#[serde(default, deny_unknown_fields)]
struct Settings {
    name: String,
    email_reminders_enabled: bool,
    discoverable_by_name: bool,
    discoverable_by_email: bool,
    overdue_tasks_reminders_enabled: bool,
    overdue_tasks_reminders_time: String,
    default_project_id: i64,
    week_start: i32,
    language: String,
    timezone: String,
    frontend_settings: Option<Value>,
    extra_settings_links: Option<Value>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Profile {
    id: i64,
    name: String,
    username: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    email: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pending_email: Option<String>,
    created: DateTime<Utc>,
    updated: DateTime<Utc>,
    #[sqlx(flatten)]
    settings: Settings,
    deletion_scheduled_at: DateTime<Utc>,
    is_local_user: bool,
    auth_provider: String,
    is_admin: bool,
}

impl Api {
    async fn profile(&self, headers: &HeaderMap) -> Result<Profile, AuthError> {
        let principal = self.config.parse_access(headers)?;
        // Explicit projection keeps credential and provider internals off the wire.
        let mut profile:Profile = sqlx::query_as(
            "SELECT u.id, COALESCE(u.name,'') AS name, u.username,
               CASE WHEN $3 THEN NULL ELSE NULLIF(u.email,'') END AS email,
               NULLIF(u.pending_email,'') AS pending_email,
               u.created AT TIME ZONE 'UTC' AS created, u.updated AT TIME ZONE 'UTC' AS updated,
               COALESCE(u.deletion_scheduled_at, TIMESTAMP '0001-01-01') AT TIME ZONE 'UTC' AS deletion_scheduled_at,
               COALESCE(u.issuer='local',false) AS is_local_user,
               coalesce(u.issuer,'') AS auth_provider,
               u.is_admin, COALESCE(u.email_reminders_enabled,false) AS email_reminders_enabled,
               COALESCE(u.discoverable_by_name,false) AS discoverable_by_name,
               COALESCE(u.discoverable_by_email,false) AS discoverable_by_email,
               COALESCE(u.overdue_tasks_reminders_enabled,false) AS overdue_tasks_reminders_enabled,
               u.overdue_tasks_reminders_time, COALESCE(u.default_project_id,0) AS default_project_id,
               COALESCE(u.week_start,0) AS week_start, COALESCE(u.language,'') AS language,
               COALESCE(NULLIF(u.timezone,''),$4) AS timezone, u.frontend_settings, u.extra_settings_links
             FROM users u JOIN sessions s ON s.user_id=u.id
             WHERE u.id=$1 AND s.id=$2 AND u.status=0 AND COALESCE(u.bot_owner_id,0)=0"
        )
        .bind(principal.user_id.get())
        .bind(principal.session_id())
        .bind(self.legacy)
        .bind(&self.config.timezone)
        .fetch_optional(&self.pool).await?
        .ok_or(AuthError::TOKEN)?;
        if principal.expires_at <= Utc::now().timestamp() {
            return Err(AuthError::TOKEN);
        }
        profile.auth_provider = self.config.provider_name(&profile.auth_provider);
        Ok(profile)
    }
}

pub(super) async fn current(
    State(api): State<Api>,
    headers: HeaderMap,
) -> Result<Response, AuthError> {
    match api.profile(&headers).await {
        Ok(user) => Ok(api.response("UserInfoBody", user)),
        Err(AuthError::TOKEN) => api.link_user(&headers).await,
        Err(other) => Err(other),
    }
}

pub(super) async fn general(
    State(api): State<Api>,
    headers: HeaderMap,
) -> Result<Response, AuthError> {
    Ok(api.response("UserGeneralSettings", api.profile(&headers).await?.settings))
}

pub(super) async fn avatar_provider(
    State(api): State<Api>,
    headers: HeaderMap,
) -> Result<Response, AuthError> {
    let principal = api.config.parse_access(&headers)?;
    let provider: String = sqlx::query_scalar(
        "SELECT COALESCE(u.avatar_provider,'') FROM users u JOIN sessions s ON s.user_id=u.id
         WHERE u.id=$1 AND s.id=$2 AND u.status=0 AND COALESCE(u.bot_owner_id,0)=0",
    )
    .bind(principal.user_id.get())
    .bind(principal.session_id())
    .fetch_optional(&api.pool)
    .await?
    .ok_or(AuthError::TOKEN)?;
    Ok(api.response(
        "UserAvatarProviderBody",
        json!({"avatar_provider":provider}),
    ))
}

use axum::{
    extract::State,
    http::{HeaderMap, Method, Uri},
    response::Response,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
pub(super) mod preferences;
use serde_json::{Value, json};

use crate::{Api, AuthError, Identity};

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
    #[serde(skip_serializing_if = "Option::is_none")]
    bot_owner_id: Option<i64>,
}

impl Api {
    async fn profile(&self, headers: &HeaderMap) -> Result<Profile, AuthError> {
        let principal = self.config.parse_access(headers)?;
        let profile = self
            .read_profile(
                &self.pool,
                principal.user_id.get(),
                Some(principal.session_id()),
            )
            .await?;
        if principal.expires_at <= Utc::now().timestamp() {
            return Err(AuthError::TOKEN);
        }
        crate::activity::verified(principal.user_id.get());
        Ok(profile)
    }

    /// The token branch never yields a Principal. A grant exposes this
    /// profile only, not the general settings endpoint or session controls.
    async fn key_profile(&self, headers: &HeaderMap) -> Result<Profile, AuthError> {
        let key = self.api_key(headers).await?;
        if !key.allows("other", "user") {
            return Err(AuthError::TOKEN);
        }
        self.record_token_use(&key);
        let mut tx = self.pool.begin().await?;
        key.revalidate(&mut tx, true).await?;
        let profile = self.read_profile(&mut *tx, key.owner(), None).await?;
        if key.expires_at() <= Utc::now() {
            return Err(AuthError::TOKEN);
        }
        tx.commit().await?;
        Ok(profile)
    }

    async fn read_profile<'a>(
        &self,
        db: impl sqlx::PgExecutor<'a>,
        owner: i64,
        sid: Option<&str>,
    ) -> Result<Profile, AuthError> {
        // Explicit projection keeps credential and provider internals off the wire.
        let mut profile:Profile = sqlx::query_as(
            "SELECT u.id, COALESCE(u.name,'') AS name, u.username,
               CASE WHEN $3 OR $2::text IS NULL THEN NULL ELSE NULLIF(u.email,'') END AS email,
               CASE WHEN $2::text IS NULL THEN NULL ELSE NULLIF(u.pending_email,'') END AS pending_email,
               NULLIF(u.bot_owner_id,0) AS bot_owner_id,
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
             FROM users u WHERE u.id=$1 AND u.status=0
               AND ($2::text IS NULL OR (COALESCE(u.bot_owner_id,0)=0
                   AND EXISTS (SELECT FROM sessions s WHERE s.user_id=u.id AND s.id=$2)))"
        )
        .bind(owner)
        .bind(sid)
        .bind(self.legacy)
        .bind(&self.config.timezone)
        .fetch_optional(db).await?
        .ok_or(AuthError::TOKEN)?;
        profile.auth_provider = self.config.provider_name(&profile.auth_provider);
        Ok(profile)
    }
}

pub(super) async fn current(
    State(api): State<Api>,
    headers: HeaderMap,
    method: Method,
    uri: Uri,
) -> Result<Response, AuthError> {
    if Identity::is_api_key(&headers) {
        if method != Method::GET
            || url::form_urlencoded::parse(uri.query().unwrap_or("").as_bytes())
                .any(|(name, value)| name == "expand" && !value.is_empty())
        {
            return Err(AuthError::TOKEN);
        }
        return Ok(api.response("UserInfoBody", api.key_profile(&headers).await?));
    }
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

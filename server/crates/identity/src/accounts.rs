use std::time::SystemTime;

use astering_partial::object::NamedJson;
use axum::{
    extract::{State, rejection::JsonRejection},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Duration, NaiveDateTime, Utc};
use serde::Deserialize;
use serde_json::json;
use sqlx::PgConnection;
use url::Url;
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::{Api, AuthError, IdentityConfig, token};

const DEVICE: &str = "__Host-aster_device_accounts";
const HTTP_DEVICE: &str = "aster_device_accounts_dev";
const LIMIT: i64 = 5;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Target {
    session_id: String,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
}

impl Target {
    fn sid(self) -> Result<String, AuthError> {
        if self.session_id.len() != 36 || Uuid::try_parse(&self.session_id).is_err() {
            return Err(AuthError::VALIDATION);
        }
        Ok(self.session_id)
    }
}

fn one<'a>(headers: &'a HeaderMap, name: &'static str) -> Result<Option<&'a str>, AuthError> {
    let mut values = headers.get_all(name).iter();
    let value = values
        .next()
        .map(|value| value.to_str().map_err(|_| AuthError::DEVICE))
        .transpose()?;
    if values.next().is_some() {
        return Err(AuthError::DEVICE);
    }
    Ok(value)
}

impl IdentityConfig {
    fn device_cookie_name(&self) -> &'static str {
        if self.secure() { DEVICE } else { HTTP_DEVICE }
    }

    fn device_token<'a>(&self, headers: &'a HeaderMap) -> Result<Option<&'a str>, AuthError> {
        if one(headers, "x-astering-account-intent")? != Some("manage") {
            return Err(AuthError::DEVICE);
        }
        let origin = one(headers, "origin")?;
        let reference = one(headers, "referer")?;
        let site = one(headers, "sec-fetch-site")?;
        if site.is_some_and(|s| s != "same-origin" && s != "none")
            || origin.is_some_and(|v| v != self.public_url.origin().ascii_serialization())
        {
            return Err(AuthError::DEVICE);
        }
        if let Some(value) = reference {
            let url = Url::parse(value).map_err(|_| AuthError::DEVICE)?;
            if !url.username().is_empty()
                || url.password().is_some()
                || !matches!(url.scheme(), "http" | "https")
                || url.origin() != self.public_url.origin()
            {
                return Err(AuthError::DEVICE);
            }
        } else if origin.is_none() && site != Some("same-origin") {
            return Err(AuthError::DEVICE);
        }
        Ok(token::cookie(headers, self.device_cookie_name())?
            .filter(|raw| raw.len() == 64 && raw.bytes().all(|b| b.is_ascii_hexdigit())))
    }

    fn set_device(
        &self,
        out: &mut Response,
        raw: &str,
        expires: Option<NaiveDateTime>,
    ) -> Result<(), AuthError> {
        let name = self.device_cookie_name();
        let (path, secure) = if self.secure() {
            ("/".to_string(), "; Secure")
        } else {
            (
                format!(
                    "{}/api/v2/user/account-sessions",
                    self.public_url.path().trim_end_matches('/')
                ),
                "",
            )
        };
        let (age, expiry) = match expires {
            Some(t) => {
                let left = t - Utc::now().naive_utc();
                if left <= Duration::zero() || t.and_utc().timestamp() > 253_402_300_799 {
                    return Err(AuthError::REFRESH);
                }
                (left.num_seconds().max(1), SystemTime::from(t.and_utc()))
            }
            None => (0, SystemTime::UNIX_EPOCH),
        };
        let expires = httpdate::fmt_http_date(expiry);
        let mut cookie = HeaderValue::try_from(format!(
            "{name}={raw}; Path={path}; Expires={expires}; Max-Age={age}; HttpOnly{secure}; SameSite=Lax"
        )).map_err(|_|AuthError::INTERNAL)?;
        cookie.set_sensitive(true);
        out.headers_mut().append(header::SET_COOKIE, cookie);
        Ok(())
    }

    pub(super) fn cutoffs(&self) -> (NaiveDateTime, NaiveDateTime) {
        let now = Utc::now().naive_utc();
        (
            now - Duration::seconds(self.session_ttl.into()),
            now - Duration::seconds(self.long_ttl.into()),
        )
    }
}

#[derive(sqlx::FromRow, serde::Serialize)]
struct Login {
    session_id: String,
    user_id: i64,
    username: String,
    name: String,
    last_active: DateTime<Utc>,
}

impl Api {
    async fn device_accounts(
        &self,
        conn: &mut PgConnection,
        hash: &str,
    ) -> Result<Response, AuthError> {
        let (short, long) = self.config.cutoffs();
        let accounts: Vec<Login> = sqlx::query_as(
            "SELECT s.id AS session_id, u.id AS user_id, u.username, COALESCE(u.name,'') AS name,
                    s.last_active AT TIME ZONE 'UTC' AS last_active
             FROM aster_account_devices d JOIN aster_remembered_accounts a ON d.id=a.device_id
               JOIN sessions s ON a.session_id=s.id JOIN users u ON u.id=s.user_id
             WHERE d.id=$1 AND d.expires>$2 AND u.status=0 AND COALESCE(u.bot_owner_id,0)=0
               AND s.last_active>=CASE WHEN s.is_long_session THEN $3::timestamp ELSE $4::timestamp END
             ORDER BY a.id LIMIT $5",
        )
        .bind(hash)
        .bind(Utc::now().naive_utc())
        .bind(long)
        .bind(short)
        .bind(LIMIT)
        .fetch_all(conn).await?;
        Ok(self.response(
            "RememberedAccountsBodyBody",
            json!({"accounts":accounts,"limit":LIMIT}),
        ))
    }
}

async fn lock_device(
    conn: &mut PgConnection,
    hash: &str,
) -> Result<Option<NaiveDateTime>, AuthError> {
    Ok(
        sqlx::query_scalar("SELECT expires FROM aster_account_devices WHERE id=$1 FOR UPDATE")
            .bind(hash)
            .fetch_optional(conn)
            .await?,
    )
}

pub(super) async fn list(
    State(api): State<Api>,
    headers: HeaderMap,
) -> Result<Response, AuthError> {
    let Some(raw) = api.config.device_token(&headers)? else {
        return Ok(api.response(
            "RememberedAccountsBodyBody",
            json!({"accounts":[],"limit":LIMIT}),
        ));
    };
    let mut conn = api.pool.acquire().await?;
    api.device_accounts(&mut conn, &token::digest(raw)).await
}

pub(super) async fn remember(
    State(api): State<Api>,
    headers: HeaderMap,
) -> Result<Response, AuthError> {
    let actor = api.config.parse_access(&headers)?;
    let raw = api.config.device_token(&headers)?;
    let mut tx = api.pool.begin().await?;
    // Always lock the device before the account and its sessions.
    let mut known = None;
    if let Some(raw) = raw {
        let hash = token::digest(raw);
        if let Some(expires) = lock_device(&mut tx, &hash).await?
            && expires > Utc::now().naive_utc()
        {
            known = Some((Zeroizing::new(raw.to_owned()), hash, expires));
        }
    }
    let (raw, hash, expires) = match known {
        Some(known) => known,
        None => {
            let raw = Zeroizing::new(token::random::<32>()?);
            let hash = token::digest(&raw);
            let expires = Utc::now().naive_utc() + Duration::seconds(api.config.long_ttl.into());
            sqlx::query("INSERT INTO aster_account_devices (id,expires) VALUES ($1,$2)")
                .bind(&hash)
                .bind(expires)
                .execute(&mut *tx)
                .await?;
            (raw, hash, expires)
        }
    };
    let user = api.lock_user(&mut tx, actor.user_id.get()).await?;
    user.active()?;
    let session = api.lock_session(&mut tx, &user, actor.session_id()).await?;
    if api.expired(&session) || actor.expires_at <= Utc::now().timestamp() {
        return Err(AuthError::TOKEN);
    }

    // Expired bindings don't count toward the limit. Replacing a login only
    // invalidates this device's previous SID for this specific account.
    let (short, long) = api.config.cutoffs();
    sqlx::query(
        "DELETE FROM aster_remembered_accounts a WHERE a.device_id=$1 AND NOT EXISTS
         (SELECT 1 FROM sessions s WHERE s.id=a.session_id
          AND s.last_active>=CASE WHEN s.is_long_session THEN $2::timestamp ELSE $3::timestamp END)",
    )
    .bind(&hash).bind(long).bind(short).execute(&mut *tx).await?;
    let replaced: Vec<String> = sqlx::query_scalar(
        "DELETE FROM sessions s USING aster_remembered_accounts a
         WHERE s.id=a.session_id AND a.device_id=$1 AND s.user_id=$2 AND s.id<>$3 RETURNING s.id",
    )
    .bind(&hash)
    .bind(user.id)
    .bind(&session.id)
    .fetch_all(&mut *tx)
    .await?;
    if !replaced.is_empty() {
        sqlx::query(
            "DELETE FROM aster_remembered_accounts WHERE device_id=$1 AND session_id=ANY($2)",
        )
        .bind(&hash)
        .bind(&replaced)
        .execute(&mut *tx)
        .await?;
    }
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM aster_remembered_accounts WHERE device_id=$1 AND session_id<>$2",
    )
    .bind(&hash)
    .bind(&session.id)
    .fetch_one(&mut *tx)
    .await?;
    if count >= LIMIT {
        return Err(AuthError::DEVICE_FULL);
    }
    sqlx::query(
        "INSERT INTO aster_remembered_accounts (device_id,session_id) VALUES ($1,$2)
         ON CONFLICT (device_id,session_id) DO NOTHING",
    )
    .bind(&hash)
    .bind(&session.id)
    .execute(&mut *tx)
    .await?;
    let mut response = api.device_accounts(&mut tx, &hash).await?;
    api.config.set_device(&mut response, &raw, Some(expires))?;
    tx.commit().await?;
    Ok(response)
}

pub(super) async fn switch(
    State(api): State<Api>,
    headers: HeaderMap,
    input: Result<NamedJson<Target>, JsonRejection>,
) -> Result<Response, AuthError> {
    let sid = input?.0.sid()?;
    let raw = api
        .config
        .device_token(&headers)?
        .ok_or(AuthError::REFRESH)?;
    let hash = token::digest(raw);
    let mut tx = api.pool.begin().await?;
    let expires = lock_device(&mut tx, &hash)
        .await?
        .ok_or(AuthError::REFRESH)?;
    if expires <= Utc::now().naive_utc() {
        return Err(AuthError::REFRESH);
    }
    let uid: i64 = sqlx::query_scalar(
        "SELECT s.user_id FROM aster_remembered_accounts a JOIN sessions s ON s.id=a.session_id
         WHERE a.device_id=$1 AND a.session_id=$2 FOR UPDATE OF a",
    )
    .bind(hash)
    .bind(&sid)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AuthError::REFRESH)?;
    let user = api.lock_user(&mut tx, uid).await?;
    let session = api.lock_session(&mut tx, &user, &sid).await?;
    if expires <= Utc::now().naive_utc() || api.expired(&session) {
        return Err(AuthError::REFRESH);
    }
    api.rotate(tx, user, session, crate::token::Delivery::Cookie)
        .await
}

pub(super) async fn forget(
    State(api): State<Api>,
    headers: HeaderMap,
    input: Result<NamedJson<Target>, JsonRejection>,
) -> Result<Response, AuthError> {
    erase(api, headers, Some(input?.0.sid()?)).await
}

pub(super) async fn clear(
    State(api): State<Api>,
    headers: HeaderMap,
) -> Result<Response, AuthError> {
    erase(api, headers, None).await
}

async fn erase(api: Api, headers: HeaderMap, sid: Option<String>) -> Result<Response, AuthError> {
    if let Some(raw) = api.config.device_token(&headers)? {
        let mut tx = api.pool.begin().await?;
        let hash = token::digest(raw);
        if lock_device(&mut tx, &hash).await?.is_some() {
            let sessions: Vec<String> = sqlx::query_scalar(
                "DELETE FROM aster_remembered_accounts WHERE device_id=$1
                 AND ($2::text IS NULL OR session_id=$2) RETURNING session_id",
            )
            .bind(&hash)
            .bind(sid.as_deref())
            .fetch_all(&mut *tx)
            .await?;
            if !sessions.is_empty() {
                sqlx::query(
                    "DELETE FROM sessions WHERE id IN
                     (SELECT id FROM sessions WHERE id=ANY($1) ORDER BY id FOR UPDATE)",
                )
                .bind(sessions)
                .execute(&mut *tx)
                .await?;
            }
            if sid.is_none() {
                sqlx::query("DELETE FROM aster_account_devices WHERE id=$1")
                    .bind(&hash)
                    .execute(&mut *tx)
                    .await?;
            }
        }
        tx.commit().await?;
    }
    let mut response = StatusCode::NO_CONTENT.into_response();
    if sid.is_none() {
        api.config.set_device(&mut response, "", None)?;
        api.config.set_refresh(&mut response, "", 0)?;
    }
    Ok(response)
}

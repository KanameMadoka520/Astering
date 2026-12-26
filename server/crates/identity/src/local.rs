use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::Mutex,
    time::{Duration, Instant},
};

use axum::{
    Extension, Json,
    extract::{ConnectInfo, State, rejection::JsonRejection},
    http::{HeaderMap, header},
    response::Response,
};
use chrono::Utc;
use serde::Deserialize;
use totp_rs::{Builder, Secret};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::{
    Api, AuthError,
    token::{self, User},
};

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Login {
    username: String,
    password: String,
    long_token: bool,
    totp_passcode: String,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
}

#[derive(sqlx::FromRow)]
struct LocalUser {
    #[sqlx(flatten)]
    user: User,
    issuer: Option<String>,
    password: Option<String>,
    email: Option<String>,
}

#[derive(Default)]
pub(super) struct TotpState {
    entries: Mutex<HashMap<i64, Enrollment>>,
}

#[derive(Default)]
struct Enrollment {
    failures: u8,
    // Keep only matched step numbers rather than individual passcodes.
    used: Vec<(u64, Instant)>,
}

impl TotpState {
    // All operations on one account run under the SQL user lock. Only the
    // short in-memory check needs the mutex. No database or bcrypt work here.
    fn consume(&self, uid: i64, valid_step: Option<u64>) -> Result<bool, AuthError> {
        let now = Instant::now();
        let mut entries = self.entries.lock().map_err(|_| AuthError::INTERNAL)?;
        if entries.len() >= 65_536 && !entries.contains_key(&uid) {
            entries.retain(|_, entry| {
                entry.failures > 0 || entry.used.iter().any(|(_, until)| *until > now)
            });
            if entries.len() >= 65_536 {
                return Err(AuthError::RATE);
            }
        }
        let entry = entries.entry(uid).or_default();
        entry.used.retain(|(_, until)| *until > now);
        let Some(step) = valid_step else {
            entry.failures = entry.failures.saturating_add(1);
            return Ok(entry.failures >= 10);
        };
        if entry.used.iter().any(|(used, _)| *used == step) {
            return Err(AuthError::TOTP_USED);
        }
        entry.used.push((step, now + Duration::from_secs(90)));
        entry.failures = 0;
        Ok(false)
    }

    pub(super) fn reset(&self, uid: i64) -> Result<(), AuthError> {
        self.entries
            .lock()
            .map_err(|_| AuthError::INTERNAL)?
            .remove(&uid);
        Ok(())
    }
}

pub(super) async fn check_password(
    api: &Api,
    password: String,
    expected: Option<String>,
) -> Result<(), AuthError> {
    let permit = api
        .bcrypt_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| AuthError::RATE)?;
    let cost = api.config.bcrypt_cost;
    let valid = tokio::task::spawn_blocking(move || {
        // Keep the permit until the work finishes, even after HTTP cancellation.
        let _permit = permit;
        let password = Zeroizing::new(password);
        if let Some(expected) = expected {
            return bcrypt::verify(password.as_bytes(), expected.as_str()).unwrap_or(false)
                && password.len() <= 72;
        }
        // Unknown usernames still incur the configured bcrypt cost.
        let _ = bcrypt::hash(password.as_bytes(), cost);
        false
    })
    .await
    .map_err(|_| AuthError::INTERNAL)?;
    valid.then_some(()).ok_or(AuthError::PASSWORD)
}

pub(super) async fn login(
    State(api): State<Api>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    input: Result<Json<Login>, JsonRejection>,
) -> Result<Response, AuthError> {
    let Login {
        username,
        password,
        long_token,
        totp_passcode,
        ..
    } = input?.0;
    if username.is_empty() || password.is_empty() {
        return Err(AuthError::REQUIRED);
    }
    let candidates: Vec<LocalUser> = sqlx::query_as(
        "SELECT id, username, is_admin, status, bot_owner_id, issuer, password, email
         FROM users WHERE username=$1 OR email=$1 LIMIT 2",
    )
    .bind(&username)
    .fetch_all(&api.pool)
    .await?;
    let initial = match candidates.as_slice() {
        [one] => Some(one),
        _ => None,
    };
    if let Some(candidate) = initial {
        if candidate.user.bot_owner_id.unwrap_or(0) != 0 {
            return Err(AuthError::BOT);
        }
        if candidate.issuer.as_deref() != Some("local") {
            return Err(AuthError::EXTERNAL);
        }
        if candidate.user.status == 1 {
            return Err(AuthError::PENDING);
        }
    }
    check_password(
        &api,
        password,
        initial.and_then(|candidate| candidate.password.clone()),
    )
    .await?;
    let previous = initial.ok_or(AuthError::PASSWORD)?;

    // Never hold a connection during bcrypt. Recheck the proof, identity and
    // current MFA policy after the same row lock used by account revocation.
    let mut tx = api.pool.begin().await?;
    let current: LocalUser = sqlx::query_as(
        "SELECT id, username, is_admin, status, bot_owner_id, issuer, password, email
         FROM users WHERE id=$1 FOR UPDATE",
    )
    .bind(previous.user.id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AuthError::PASSWORD)?;
    if current.password != previous.password
        || current.issuer != previous.issuer
        || (current.user.username != username && current.email.as_ref() != Some(&username))
    {
        return Err(AuthError::PASSWORD);
    }
    let user = current.user;
    user.active()?;
    let secret: Option<String> = sqlx::query_scalar(
        "SELECT secret FROM totp WHERE user_id=$1 AND enabled=true ORDER BY id LIMIT 1 FOR SHARE",
    )
    .bind(user.id)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(secret) = secret {
        let secret = Zeroizing::new(secret);
        let code = Zeroizing::new(totp_passcode);
        let code = code.trim();
        if code.is_empty() {
            return Err(AuthError::TOTP);
        }
        let verifier = Builder::new()
            .with_secret(Secret::try_from_base32(secret.as_str()).map_err(|_| AuthError::INTERNAL)?)
            .build()
            .map_err(|_| AuthError::INTERNAL)?;
        let step = verifier.check_current(code);
        if api.totp.consume(user.id, step)? {
            sqlx::query("UPDATE users SET status=3, updated=$2 WHERE id=$1 AND status=0")
                .bind(user.id)
                .bind(Utc::now().naive_utc())
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            api.totp.reset(user.id)?;
        } else if step.is_some() {
            return issue(&api, &user, long_token, peer, &headers, tx).await;
        }
        return Err(AuthError::TOTP);
    }
    issue(&api, &user, long_token, peer, &headers, tx).await
}

async fn issue(
    api: &Api,
    user: &User,
    long: bool,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: &HeaderMap,
    mut tx: sqlx::Transaction<'_, sqlx::Postgres>,
) -> Result<Response, AuthError> {
    let sid = Uuid::new_v4().to_string();
    let raw = Zeroizing::new(token::random::<128>()?);
    let response = api.tokens(user, &sid, &raw, long)?;
    let device_info = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let ip = peer.map_or_else(String::new, |Extension(ConnectInfo(peer))| {
        peer.ip().to_string()
    });
    sqlx::query(
        "INSERT INTO sessions
         (id,user_id,token_hash,device_info,ip_address,is_long_session,last_active,created)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7)",
    )
    .bind(&sid)
    .bind(user.id)
    .bind(token::digest(&raw))
    .bind(device_info)
    .bind(ip)
    .bind(long)
    .bind(Utc::now().naive_utc())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(response)
}

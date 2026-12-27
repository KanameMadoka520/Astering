use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::Mutex,
    time::{Duration, Instant},
};

use astering_partial::object::NamedJson;
use axum::{
    Extension,
    extract::{ConnectInfo, State, rejection::JsonRejection},
    http::{HeaderMap, header},
    response::Response,
};
use chrono::Utc;
use serde::Deserialize;
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::{
    Api, AuthError, handshake,
    mfa::Factor,
    token::{self, User},
};

#[derive(Deserialize, Default)]
#[serde(default)]
pub(super) struct Login {
    #[serde(deserialize_with = "handshake::zero")]
    username: String,
    #[serde(deserialize_with = "handshake::zero")]
    password: String,
    #[serde(deserialize_with = "handshake::zero")]
    long_token: bool,
    #[serde(deserialize_with = "handshake::zero")]
    totp_passcode: String,
    #[serde(flatten)]
    extra: handshake::Extra,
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
    pub(super) fn consume(&self, uid: i64, valid_step: Option<u64>) -> Result<u8, AuthError> {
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
            return Ok(entry.failures);
        };
        if entry.used.iter().any(|(used, _)| *used == step) {
            return Err(AuthError::TOTP_USED);
        }
        entry.used.push((step, now + Duration::from_secs(90)));
        entry.failures = 0;
        Ok(0)
    }

    pub(super) fn clear_failures(&self, uid: i64) -> Result<(), AuthError> {
        if let Some(entry) = self
            .entries
            .lock()
            .map_err(|_| AuthError::INTERNAL)?
            .get_mut(&uid)
        {
            entry.failures = 0;
        }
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
    input: Result<NamedJson<Login>, JsonRejection>,
) -> Result<Response, AuthError> {
    let Login {
        username,
        password,
        long_token,
        totp_passcode,
        extra,
    } = handshake::document(input, api.legacy, handshake::BAD_BODY)?;
    handshake::validate(&extra, api.legacy)?;
    if username.is_empty() || password.is_empty() {
        return Err(AuthError::REQUIRED);
    }
    if let Some(directory) = api.config.ldap.as_ref() {
        if let Some(person) = directory.authenticate(&username, &password).await? {
            return directory
                .sign_in(&api, person, totp_passcode, long_token, peer, &headers)
                .await;
        }
        if !api.config.local_enabled {
            return Err(AuthError::PASSWORD);
        }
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
    if let Err(error) = check_password(
        &api,
        password,
        initial.and_then(|candidate| candidate.password.clone()),
    )
    .await
    {
        if error == AuthError::PASSWORD
            && let Some(candidate) = initial
        {
            // One audit event per actual credential failure. Never infer one
            // from a denied login, timeout, TOTP challenge or email alert.
            api.record_boundary(candidate.user.id, crate::licensing::Boundary::WrongPassword);
            if candidate.user.status == 0 {
                warn_failed(&api, candidate).await;
            }
        }
        return Err(error);
    }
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
        tx = api
            .verify_factor(tx, user.id, Factor::Active(secret), totp_passcode)
            .await?;
    }
    let response = issue(
        &api,
        &user,
        long_token,
        peer,
        &headers,
        tx,
        token::Delivery::Cookie,
    )
    .await?;
    api.password_notice(user.id, true).await;
    Ok(response)
}

// Re-read the destination only when an alert is due. A concurrent change
// of address, credentials or account state cancels this stale alert.
async fn warn_failed(api: &Api, account: &LocalUser) {
    let uid = account.user.id;
    if !api.password_notice(uid, false).await {
        return;
    }
    let current = sqlx::query_scalar::<_, String>(
        "SELECT email FROM users WHERE id=$1 AND issuer='local' AND status=0
           AND COALESCE(bot_owner_id,0)=0 AND password=$2 AND email=$3 AND email<>''",
    )
    .bind(uid)
    .bind(account.password.as_deref())
    .bind(account.email.as_deref())
    .fetch_optional(&api.pool)
    .await;
    match current {
        Ok(None) => return,
        Ok(Some(email)) => {
            if let Ok(notification) = api.notice(&email, crate::Notice::InvalidPassword).await {
                notification.send();
                return;
            }
        }
        Err(_) => {}
    }
    tracing::event!(name:"Password warning could not be queued",tracing::Level::WARN,{});
}

pub(super) async fn issue(
    api: &Api,
    user: &User,
    long: bool,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: &HeaderMap,
    tx: sqlx::Transaction<'_, sqlx::Postgres>,
    mode: token::Delivery,
) -> Result<Response, AuthError> {
    issue_session(
        api,
        user,
        peer,
        headers,
        tx,
        LoginMode::Ordinary(long, mode),
        false,
    )
    .await
}

pub(super) enum LoginMode<'a> {
    Ordinary(bool, token::Delivery),
    OpenId(&'a str, &'a str),
}
pub(super) async fn issue_session(
    api: &Api,
    user: &User,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: &HeaderMap,
    mut tx: sqlx::Transaction<'_, sqlx::Postgres>,
    login: LoginMode<'_>,
    created: bool,
) -> Result<Response, AuthError> {
    let (long, mode) = match login {
        LoginMode::Ordinary(long, mode) => (long, mode),
        LoginMode::OpenId(_, _) => (false, token::Delivery::Cookie),
    };
    let sid = Uuid::new_v4().to_string();
    let raw = Zeroizing::new(token::random::<128>()?);
    let response = api.tokens(user, &sid, &raw, long, mode)?;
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
    if let LoginMode::OpenId(provider, hint) = login {
        sqlx::query("UPDATE sessions SET oidc_provider_key=$2,oidcid_token=$3 WHERE id=$1")
            .bind(sid)
            .bind(provider)
            .bind(hint)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    if created {
        api.record_account_created(user.id);
    }
    api.record_boundary(user.id, crate::licensing::Boundary::Login);
    Ok(response)
}

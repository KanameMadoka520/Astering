//! Changes to credentials require a second proof even on an authenticated session.
//! The expensive checks run before opening a transaction. Compare the proof against
//! the locked row before mutating anything, including sessions and pending tokens.
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

use axum::{
    Json,
    extract::{FromRequestParts, State, rejection::JsonRejection},
    http::{StatusCode, request::Parts},
    response::Response,
};
use chrono::Utc;
use serde::Deserialize;
use serde_json::json;
use sqlx::{PgConnection, Postgres, Transaction};
use zeroize::Zeroizing;

use crate::{
    Api, AuthError, Principal, local,
    recovery::{self, Kind, Notice},
};

const PASSWORD_UPDATED: &str = "The password was updated successfully.";
const TOO_MANY: AuthError = AuthError::new(
    StatusCode::TOO_MANY_REQUESTS,
    1041,
    "Too many failed attempts. Please wait a few minutes and try again.",
);
const WINDOW: Duration = Duration::from_secs(900);
const MAX_ENTRIES: usize = 65_536;

#[derive(Default)]
pub(super) struct Attempts(Mutex<HashMap<i64, Bucket>>);

struct Bucket {
    expires: Instant,
    attempts: u8,
}

impl Attempts {
    /// Count in-flight checks as attempts. Never roll back an earlier window
    /// into a later one, and do not give up a slot on HTTP cancellation.
    pub(super) async fn check<T>(
        &self,
        id: i64,
        check: impl Future<Output = Result<T, AuthError>>,
    ) -> Result<T, AuthError> {
        let until = {
            let mut buckets = self.0.lock().map_err(|_| AuthError::INTERNAL)?;
            let now = Instant::now();
            if buckets.len() >= MAX_ENTRIES && !buckets.contains_key(&id) {
                buckets.retain(|_, b| b.expires > now);
                if buckets.len() >= MAX_ENTRIES {
                    return Err(AuthError::RATE);
                }
            }
            let bucket = buckets.entry(id).or_insert(Bucket {
                expires: now + WINDOW,
                attempts: 0,
            });
            if now >= bucket.expires {
                bucket.attempts = 0;
                bucket.expires = now + WINDOW;
            }
            if bucket.attempts >= 10 {
                return Err(TOO_MANY);
            }
            bucket.attempts += 1;
            bucket.expires
        };
        let result = check.await;
        if !matches!(result, Err(AuthError::PASSWORD | AuthError::TOTP)) {
            let mut buckets = self.0.lock().map_err(|_| AuthError::INTERNAL)?;
            if let Some(bucket) = buckets.get_mut(&id)
                && bucket.expires == until
            {
                bucket.attempts -= 1;
                if bucket.attempts == 0 {
                    buckets.remove(&id);
                }
            }
        }
        result
    }
}

// Only the interactive credential router can request this extractor.
// Axum validates it before accepting a sensitive JSON body. The transaction
// rechecks the SID and locked password after the costly bcrypt operation.
impl FromRequestParts<Api> for Principal {
    type Rejection = AuthError;
    async fn from_request_parts(parts: &mut Parts, api: &Api) -> Result<Self, AuthError> {
        api.authenticate(&parts.headers).await
    }
}

pub(super) struct Proof {
    pub actor: Principal,
    password: Zeroizing<String>,
}

impl Api {
    pub(super) fn action(&self, message: &str) -> Response {
        self.response("UserActionMessageBody", json!({"message":message}))
    }
    pub(super) async fn verify(
        &self,
        actor: Principal,
        password: String,
    ) -> Result<Proof, AuthError> {
        let id = actor.user_id.get();
        let password_hash=sqlx::query_scalar::<_,String>(
            "SELECT password FROM users WHERE id=$1 AND issuer='local' AND password IS NOT NULL AND password<>''"
        ).bind(id).fetch_optional(&self.pool).await?.ok_or(AuthError::EXTERNAL)?;
        self.reauth
            .check(
                id,
                local::check_password(self, password, Some(password_hash.clone())),
            )
            .await?;
        Ok(Proof {
            actor,
            password: Zeroizing::new(password_hash),
        })
    }

    pub(super) async fn lock_proof(
        &self,
        proof: &Proof,
    ) -> Result<Transaction<'static, Postgres>, AuthError> {
        let mut tx = self.pool.begin().await?;
        let id = proof.actor.user_id.get();
        let locked = sqlx::query_scalar::<_, i64>(
            "SELECT id FROM users WHERE id=$1 AND issuer='local' AND password=$2 FOR UPDATE",
        )
        .bind(id)
        .bind(proof.password.as_str())
        .fetch_optional(&mut *tx)
        .await?;
        if locked.is_none() {
            return Err(AuthError::TOKEN);
        }
        proof.actor.revalidate(&mut tx).await?;
        Ok(tx)
    }

    pub(super) async fn password_hash(
        &self,
        clear: String,
    ) -> Result<Zeroizing<String>, AuthError> {
        let clear = Zeroizing::new(clear);
        if clear.chars().count() < 8 || clear.len() > 72 {
            return Err(AuthError::VALIDATION);
        }
        self.bcrypt(clear).await
    }
}

impl crate::Identity {
    pub(super) async fn bcrypt(
        &self,
        clear: Zeroizing<String>,
    ) -> Result<Zeroizing<String>, AuthError> {
        let permit = self
            .bcrypt_slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| AuthError::RATE)?;
        let cost = self.config.bcrypt_cost;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            bcrypt::hash(clear.as_bytes(), cost)
                .map(Zeroizing::new)
                .map_err(|_| AuthError::INTERNAL)
        })
        .await
        .map_err(|_| AuthError::INTERNAL)?
    }
}

pub(super) async fn revoke_logins(db: &mut PgConnection, id: i64) -> Result<(), AuthError> {
    // A native sign-in in flight must not survive a local password reset.
    sqlx::query("DELETE FROM oauth_codes WHERE user_id=$1")
        .bind(id)
        .execute(&mut *db)
        .await?;
    // Device links have no independent authority. Removing them while holding
    // user locks would invert the device → user → session order used by switch.
    sqlx::query(
        "DELETE FROM sessions WHERE id IN
        (SELECT id FROM sessions WHERE user_id=$1 ORDER BY id FOR UPDATE)",
    )
    .bind(id)
    .execute(db)
    .await?;
    Ok(())
}

pub(super) async fn replace(db: &mut PgConnection, id: i64, hash: &str) -> Result<(), AuthError> {
    // Locked (3) and registration-pending (1) may only reach this point through
    // the email reset proof. Disabled, external and bot accounts never qualify.
    let result = sqlx::query(
        "UPDATE users SET password=$2,status=0,updated=$3
        WHERE id=$1 AND issuer='local' AND status IN (0,1,3) AND COALESCE(bot_owner_id,0)=0",
    )
    .bind(id)
    .bind(hash)
    .bind(Utc::now().naive_utc())
    .execute(&mut *db)
    .await?;
    if result.rows_affected() != 1 {
        return Err(AuthError::TOKEN);
    }
    recovery::remove(db, id, Kind::Reset).await?;
    revoke_logins(db, id).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Change {
    #[serde(default)]
    old_password: String,
    new_password: String,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
}

pub(super) async fn change(
    State(api): State<Api>,
    actor: Principal,
    input: Result<Json<Change>, JsonRejection>,
) -> Result<Response, AuthError> {
    let body = input?.0;
    if body.old_password.is_empty() {
        return Err(AuthError::new(
            StatusCode::PRECONDITION_FAILED,
            1014,
            "Please specify old password.",
        ));
    }
    let proof = api.verify(actor, body.old_password).await?;
    let hash = api.password_hash(body.new_password).await?;
    let mut tx = api.lock_proof(&proof).await?;
    replace(&mut tx, proof.actor.user_id.get(), hash.as_str()).await?;
    tx.commit().await?;
    Ok(api.action(PASSWORD_UPDATED))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Reset {
    #[serde(default)]
    token: String,
    #[serde(default)]
    new_password: String,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
}

pub(super) async fn reset(
    State(api): State<Api>,
    input: Result<Json<Reset>, JsonRejection>,
) -> Result<Response, AuthError> {
    let body = input?.0;
    if body.new_password.is_empty() {
        return Err(AuthError::REQUIRED);
    }
    if body.token.is_empty() {
        return Err(AuthError::new(
            StatusCode::PRECONDITION_FAILED,
            1008,
            "No token to reset a user's password provided.",
        ));
    }
    let token = api.lookup(&body.token, Kind::Reset).await?;
    let hash = api.password_hash(body.new_password).await?;
    let (mut tx, user) = api.lock_token(&token).await?;
    let notification = api.notice(&user.email, Notice::PasswordChanged).await?;
    replace(&mut tx, user.id, hash.as_str()).await?;
    api.clear_factor_failures(&mut tx, user.id).await?;
    tx.commit().await?;
    notification.send();
    Ok(api.response("MessageBodyBody", json!({"message":PASSWORD_UPDATED})))
}

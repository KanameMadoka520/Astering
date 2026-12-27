//! Changes to credentials require a second proof even on an authenticated session.
//! The expensive checks run before opening a transaction. Compare the proof against
//! the locked row before mutating anything, including sessions and pending tokens.
use std::net::Ipv4Addr;

use astering_partial::object::NamedJson;
use axum::{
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
    throttle::{self, Denial},
};

const PASSWORD_UPDATED: &str = "The password was updated successfully.";
const TOO_MANY: AuthError = AuthError::new(
    StatusCode::TOO_MANY_REQUESTS,
    1041,
    "Too many failed attempts. Please wait a few minutes and try again.",
);
const UNAVAILABLE: AuthError = AuthError::new(
    StatusCode::SERVICE_UNAVAILABLE,
    0,
    "Request accounting is temporarily unavailable.",
);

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

fn valid_password_length(password: &str) -> bool {
    password.len() <= 72 && password.chars().count() >= 8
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
        self.verify_then(actor, password, |proof| std::future::ready(Ok(proof)))
            .await
    }

    /// One reservation covers the current password and, for TOTP changes,
    /// the second proof. Reserve before bcrypt. Finish any database mutation
    /// inside `check` so neither Redis operation holds a row lock.
    pub(super) async fn verify_then<T, F>(
        &self,
        actor: Principal,
        password: String,
        check: impl FnOnce(Proof) -> F,
    ) -> Result<T, AuthError>
    where
        F: Future<Output = Result<T, AuthError>>,
    {
        let id = actor.user_id.get();
        let password_hash = sqlx::query_scalar::<_, String>(
            "SELECT password FROM users WHERE id=$1 AND issuer='local'
             AND password IS NOT NULL AND password<>''",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(AuthError::EXTERNAL)?;
        let proof = Proof {
            actor,
            password: Zeroizing::new(password_hash),
        };
        let receipt = self
            .admit(
                throttle::Kind::Reauthentication(id),
                Ipv4Addr::UNSPECIFIED.into(),
            )
            .await
            .map_err(|reason| match reason {
                Denial::Exhausted(status) => TOO_MANY.with_limit(status),
                Denial::Unavailable => UNAVAILABLE,
            })?;
        let result =
            match local::check_password(self, password, Some(proof.password.to_string())).await {
                Ok(()) => check(proof).await,
                Err(error) => Err(error),
            };
        // A dropped request keeps its reservation. An uncertain refund must
        // never hide a successful commit or lead to another password check.
        if !matches!(result, Err(AuthError::PASSWORD | AuthError::TOTP))
            && receipt.refund().await.is_err()
        {
            tracing::warn!("Reauthentication reservation could not be refunded");
        }
        result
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
        if !valid_password_length(&clear) {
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
    input: Result<NamedJson<Change>, JsonRejection>,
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
pub(super) struct Reset {
    token: Option<String>,
    new_password: Option<String>,
    #[serde(flatten)]
    extra: recovery::ExtraFields,
}

pub(super) async fn reset(
    State(api): State<Api>,
    input: Result<NamedJson<Reset>, JsonRejection>,
) -> Result<Response, AuthError> {
    let body = recovery::document(input, api.legacy)?;
    body.extra.validate(api.legacy)?;
    let password = body.new_password.ok_or(AuthError::REQUIRED)?;
    if api.legacy && password.is_empty() {
        return Err(AuthError::REQUIRED);
    }
    // Validate before token lookup, but keep the expensive hash after it.
    if !valid_password_length(&password) {
        return Err(if api.legacy {
            recovery::invalid_fields(true)
        } else {
            AuthError::VALIDATION
        });
    }
    let raw = body.token.unwrap_or_default();
    if raw.is_empty() {
        return Err(AuthError::new(
            StatusCode::PRECONDITION_FAILED,
            1008,
            "No token to reset a user's password provided.",
        ));
    }
    let token = api.lookup(&raw, Kind::Reset).await?;
    let hash = api.password_hash(password).await?;
    let (mut tx, user) = api.lock_token(&token).await?;
    let notification = api.notice(&user.email, Notice::PasswordChanged).await?;
    replace(&mut tx, user.id, hash.as_str()).await?;
    api.clear_factor_failures(&mut tx, user.id).await?;
    tx.commit().await?;
    notification.send();
    Ok(api.response("MessageBodyBody", json!({"message":PASSWORD_UPDATED})))
}

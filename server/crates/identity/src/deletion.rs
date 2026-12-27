//! Self-service deletion uses an authenticated session plus a one-time email
//! proof. Requests and confirmations never erase data immediately.
use crate::{
    Api, AuthError, Notice, Principal,
    recovery::{self, Pending},
    token,
};
use astering_partial::object::NamedJson;
use axum::{
    extract::{State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use sqlx::{PgConnection, Postgres, Transaction};
use zeroize::Zeroizing;

const INVALID: AuthError = AuthError::new(
    StatusCode::BAD_REQUEST,
    1028,
    "Invalid deletion token provided.",
);
const MISMATCH: AuthError = AuthError::new(
    StatusCode::FORBIDDEN,
    1029,
    "This deletion token does not belong to your account.",
);
pub(super) const LAST: AuthError = AuthError::new(
    StatusCode::BAD_REQUEST,
    1030,
    "The last active instance administrator cannot be removed.",
);

#[derive(Deserialize)]
pub(super) struct Password {
    #[serde(default = "omitted_password")]
    password: Option<String>,
    #[serde(flatten)]
    extra: recovery::ExtraFields,
}

// An external login may omit the password. An explicit null must not be
// treated as a valid external confirmation.
fn omitted_password() -> Option<String> {
    Some(String::new())
}

#[derive(Deserialize)]
pub(super) struct Confirmation {
    token: Option<String>,
    #[serde(flatten)]
    extra: recovery::ExtraFields,
}
type Tx = Transaction<'static, Postgres>;

async fn lock(api: &Api, principal: &Principal) -> Result<Tx, AuthError> {
    let mut tx = api.pool.begin().await?;
    sqlx::query("SELECT id FROM users WHERE id=$1 FOR UPDATE")
        .bind(principal.user_id.get())
        .execute(&mut *tx)
        .await?;
    principal.revalidate(&mut tx).await?;
    Ok(tx)
}

async fn proof(
    api: &Api,
    headers: &HeaderMap,
    password: Result<NamedJson<Password>, JsonRejection>,
) -> Result<(Tx, i64), AuthError> {
    let principal = api.authenticate(headers).await?;
    // External identities need no local password, but a malformed body
    // must not schedule or cancel a deletion.
    let password = recovery::document(password, api.legacy)?;
    password.extra.validate(api.legacy)?;
    let id = principal.user_id.get();
    // Only a positively identified external issuer may use the external
    // session in place of a local password. Recheck after acquiring the lock.
    let external: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT FROM users WHERE id=$1 AND issuer NOT IN ('','local'))",
    )
    .bind(id)
    .fetch_one(&api.pool)
    .await?;
    let tx = if external {
        password.extra.validate(false)?;
        if password.password.is_none() {
            return Err(AuthError::VALIDATION);
        }
        let mut tx = lock(api, &principal).await?;
        if !sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT FROM users WHERE id=$1 AND issuer NOT IN ('','local'))",
        )
        .bind(id)
        .fetch_one(&mut *tx)
        .await?
        {
            return Err(AuthError::TOKEN);
        }
        tx
    } else {
        let password = password.password.unwrap_or_default();
        if api.legacy && password.is_empty() {
            return Err(recovery::invalid_fields(true));
        }
        let proof = api.verify(principal, password).await?;
        api.lock_proof(&proof).await?
    };
    Ok((tx, id))
}

// Serialize eligibility checks across demotion, suspension and scheduling.
// With READ COMMITTED, the separate post-lock SELECT observes a concurrent
// commit even when that transaction had locked a different administrator.
pub(super) async fn guard(db: &mut PgConnection, id: i64) -> Result<(), AuthError> {
    let admin: bool = sqlx::query_scalar("SELECT COALESCE(is_admin,false) FROM users WHERE id=$1")
        .bind(id)
        .fetch_one(&mut *db)
        .await?;
    if admin {
        sqlx::query("SELECT pg_advisory_xact_lock(1163088961, 1030)")
            .execute(&mut *db)
            .await?;
        let other:bool=sqlx::query_scalar("SELECT EXISTS(SELECT FROM users WHERE id<>$1 AND is_admin AND status=0
               AND COALESCE(bot_owner_id,0)=0 AND NULLIF(deletion_scheduled_at,TIMESTAMP '0001-01-01') IS NULL)")
            .bind(id).fetch_one(db).await?;
        if !other {
            return Err(LAST);
        }
    }
    Ok(())
}

/// The account row must already be locked by the caller. Check again at
/// physical removal, after locking owned resources in the same transaction.
pub async fn check_account_removal(db: &mut PgConnection, id: i64) -> Result<(), AuthError> {
    guard(db, id).await?;
    // The second statement sees concurrent schedules even for different
    // users in the same team. Its team lock counterpart is taken by expiry.
    sqlx::query("SELECT pg_advisory_xact_lock(1163088961, 1053)")
        .execute(&mut *db)
        .await?;
    let code: i32 = sqlx::query_scalar(include_str!("deletion_checks.sql"))
        .bind(id)
        .fetch_one(db)
        .await?;
    let message = match code {
        0 => return Ok(()),
        1050 => "Remove the administrator role from your bot before deleting this account.",
        1051 => {
            "Transfer shared projects or remove their user, team and link shares before deleting this account."
        }
        1052 => {
            "Separate projects owned by other accounts from this account's project tree before deletion."
        }
        1053 => {
            "Assign another active human administrator to each team before deleting this account."
        }
        _ => return Err(AuthError::INTERNAL),
    };
    Err(AuthError::new(StatusCode::CONFLICT, code as u32, message))
}

pub(super) async fn schedule_request(
    api: &Api,
    db: &mut PgConnection,
    id: i64,
) -> Result<Pending, AuthError> {
    check_account_removal(db, id).await?;
    let email: String = sqlx::query_scalar(
        "SELECT email FROM users WHERE id=$1 AND status=0 AND COALESCE(bot_owner_id,0)=0",
    )
    .bind(id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or(AuthError::DISABLED)?;
    recovery::validate_email(&email)?;
    let raw = Zeroizing::new(token::random::<32>()?);
    let link = Zeroizing::new(format!(
        "{}#accountDeletionConfirm={}",
        api.config.public_url,
        raw.as_str()
    ));
    let pending = api
        .notice(&email, Notice::Deletion { link })
        .await?
        .required()?;
    // Only the newest request is valid. Nothing is sent if the commit fails.
    revoke(db, id).await?;
    sqlx::query("INSERT INTO user_tokens(user_id,token,kind,created) VALUES($1,$2,3,clock_timestamp() AT TIME ZONE 'UTC')")
        .bind(id).bind(token::digest(&raw)).execute(db).await?;
    Ok(pending)
}

async fn revoke(db: &mut PgConnection, id: i64) -> Result<(), AuthError> {
    sqlx::query("DELETE FROM user_tokens WHERE user_id=$1 AND kind=3")
        .bind(id)
        .execute(db)
        .await?;
    Ok(())
}

pub(super) async fn request(
    State(api): State<Api>,
    headers: HeaderMap,
    password: Result<NamedJson<Password>, JsonRejection>,
) -> Result<Response, AuthError> {
    let (mut tx, id) = proof(&api, &headers, password).await?;
    let mail = schedule_request(&api, &mut tx, id).await?;
    tx.commit().await?;
    mail.send();
    if api.legacy {
        Ok(api.action("Successfully requested deletion."))
    } else {
        Ok(StatusCode::NO_CONTENT.into_response())
    }
}

pub(super) async fn confirm(
    State(api): State<Api>,
    headers: HeaderMap,
    input: Result<NamedJson<Confirmation>, JsonRejection>,
) -> Result<StatusCode, AuthError> {
    let principal = api.authenticate(&headers).await?;
    let body = recovery::document(input, api.legacy)?;
    body.extra.validate(api.legacy)?;
    let raw = Zeroizing::new(body.token.unwrap_or_default());
    if raw.is_empty() {
        return Err(if api.legacy {
            recovery::invalid_fields(true)
        } else {
            AuthError::VALIDATION
        });
    }
    let id = principal.user_id.get();
    let mut tx = lock(&api, &principal).await?;
    let uid: Option<i64> = sqlx::query_scalar(
        "SELECT user_id FROM user_tokens WHERE kind=3 AND token=$1
        AND created >= (clock_timestamp() AT TIME ZONE 'UTC') - INTERVAL '24 hours' FOR UPDATE",
    )
    .bind(token::digest(&raw))
    .fetch_optional(&mut *tx)
    .await?;
    if uid.ok_or(INVALID)? != id {
        return Err(MISMATCH);
    }
    check_account_removal(&mut tx, id).await?;
    revoke(&mut tx, id).await?;
    // A canceled account request must not revive an unattended execution
    // that started before confirmation. Keep human sessions for cancellation.
    sqlx::query(
        "DELETE FROM sessions WHERE user_id=$1 AND ip_address='internal'
                 AND device_info LIKE 'Astering automation/%'",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE users SET deletion_scheduled_at=(clock_timestamp() AT TIME ZONE 'UTC')+INTERVAL '72 hours',
                 deletion_last_reminder_sent=NULL WHERE id=$1")
        .bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn cancel(
    State(api): State<Api>,
    headers: HeaderMap,
    password: Result<NamedJson<Password>, JsonRejection>,
) -> Result<StatusCode, AuthError> {
    let (mut tx, id) = proof(&api, &headers, password).await?;
    revoke(&mut tx, id).await?;
    sqlx::query(
        "UPDATE users SET deletion_scheduled_at=NULL,deletion_last_reminder_sent=NULL WHERE id=$1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

impl crate::Identity {
    /// Use the same rate-limited password proof and locked session recheck
    /// as sensitive account changes. Never accept a missing local issuer as SSO.
    pub async fn verify_export(
        &self,
        headers: &HeaderMap,
        password: String,
    ) -> Result<(Transaction<'static, Postgres>, i64), AuthError> {
        let api = Api {
            identity: self.clone(),
            legacy: false,
        };
        proof(
            &api,
            headers,
            Ok(NamedJson(Password {
                password: Some(password),
                extra: recovery::ExtraFields::default(),
            })),
        )
        .await
    }
}

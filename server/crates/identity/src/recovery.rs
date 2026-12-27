//! .81 stores only SHA-256 digests of the emailed tokens. A password reset or
//! pending address link is valid for at most a day, even if cleanup has not run.
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

use crate::{Api, AuthError, IdentityConfig, token};
use astering_partial::object::NamedJson;
use axum::{
    extract::{State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use chrono::{NaiveDateTime, Utc};
use email_address::{EmailAddress, Options};
use serde::Deserialize;
use serde_json::json;
use sqlx::{PgConnection, Postgres, Transaction};
use tokio::sync::mpsc::{OwnedPermit, Sender};
use zeroize::Zeroizing;

const NO_PENDING: AuthError = AuthError::new(
    StatusCode::PRECONDITION_FAILED,
    1035,
    "There is no pending email change to confirm.",
);
const COOLDOWN: AuthError = AuthError::new(
    StatusCode::TOO_MANY_REQUESTS,
    1036,
    "Please wait a minute before requesting another confirmation email.",
);
const MAIL_UNAVAILABLE: AuthError = AuthError::new(
    StatusCode::SERVICE_UNAVAILABLE,
    0,
    "Email delivery is unavailable. Please try again later.",
);
pub(super) const EMAIL_EXISTS: AuthError = AuthError::new(
    StatusCode::BAD_REQUEST,
    1002,
    "A user with this email address already exists.",
);

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Kind {
    Reset = 1,
    Confirm = 2,
}

impl Kind {
    fn invalid(self) -> AuthError {
        match self {
            Self::Reset => AuthError::new(
                StatusCode::PRECONDITION_FAILED,
                1009,
                "Invalid token to reset a user's password.",
            ),
            Self::Confirm => AuthError::new(
                StatusCode::PRECONDITION_FAILED,
                1010,
                "Invalid email confirm token.",
            ),
        }
    }
}

/// Delivered only to a trusted server-side worker, never serialized or logged.
pub struct AccountMail {
    pub recipient: String,
    pub notice: Notice,
}

pub enum Notice {
    ExportReady {
        link: String,
    },
    Deletion {
        link: Zeroizing<String>,
    },
    Confirmation {
        link: Zeroizing<String>,
        registration: bool,
    },
    Reset {
        link: Zeroizing<String>,
    },
    PasswordChanged,
    InvalidPassword,
    InvalidTotp,
    AccountLocked,
    ChangeRequested {
        new_email: String,
    },
}

impl crate::Identity {
    /// Called only after publishing the archive. Re-read the current owner and
    /// export pointer. The link opens a form and grants no download authority.
    pub async fn notify_export_ready(&self, user: i64, file: i64) -> Result<(), AuthError> {
        let api = Api {
            identity: self.clone(),
            legacy: false,
        };
        if !api.mailer_enabled().await? {
            return Ok(());
        }
        let address: Option<String> = sqlx::query_scalar(
            "SELECT u.email FROM users u JOIN files f ON f.id=u.export_file_id
             WHERE u.id=$1 AND f.id=$2 AND f.created_by_id=u.id AND f.mime='application/zip'
             AND u.status=0 AND COALESCE(u.bot_owner_id,0)=0
             AND f.created>now()-interval '7 days'",
        )
        .bind(user)
        .bind(file)
        .fetch_optional(&self.pool)
        .await?;
        if let Some(to) = address {
            validate_email(&to)?;
            let link = format!("{}user/export/download", self.config.public_url);
            api.notice(&to, Notice::ExportReady { link }).await?.send();
        }
        Ok(())
    }
}

impl IdentityConfig {
    /// Called on a blocking worker before each mail-sensitive action. A
    /// missing result must fail closed, never become disabled activation.
    pub fn set_mailer_policy(&mut self, policy: impl Fn() -> Option<bool> + Send + Sync + 'static) {
        self.mailer_policy = Some(std::sync::Arc::new(policy));
    }

    pub fn enable_account_mail(&mut self, queue: Sender<AccountMail>) {
        self.mailer_enabled = true;
        self.mail_queue = Some(queue);
    }
}

/// Do not send before the SQL commit. Reserve a queue slot first to fail
/// closed, instead of treating notification failures as "mailer disabled".
pub(super) struct Pending(Option<(OwnedPermit<AccountMail>, AccountMail)>);

impl Pending {
    pub(super) fn required(self) -> Result<Self, AuthError> {
        if self.0.is_none() {
            Err(MAIL_UNAVAILABLE)
        } else {
            Ok(self)
        }
    }

    pub fn send(self) {
        if let Some((permit, mail)) = self.0 {
            permit.send(mail);
        }
    }
}

pub(super) struct Token {
    id: i64,
    uid: i64,
    digest: String,
    kind: Kind,
}
#[derive(sqlx::FromRow)]
pub(super) struct User {
    pub id: i64,
    pub email: String,
    pending: String,
    status: i32,
}

impl Api {
    pub(super) async fn mailer_enabled(&self) -> Result<bool, AuthError> {
        let Some(policy) = self.config.mailer_policy.clone() else {
            return Ok(self.config.mailer_enabled);
        };
        tokio::task::spawn_blocking(move || policy())
            .await
            .ok()
            .flatten()
            .ok_or(MAIL_UNAVAILABLE)
    }

    pub(super) async fn notice(&self, to: &str, notice: Notice) -> Result<Pending, AuthError> {
        if !self.mailer_enabled().await? {
            return Ok(Pending(None));
        }
        let permit = self
            .config
            .mail_queue
            .clone()
            .ok_or(MAIL_UNAVAILABLE)?
            .try_reserve_owned()
            .map_err(|_| MAIL_UNAVAILABLE)?;
        Ok(Pending(Some((
            permit,
            AccountMail {
                recipient: to.into(),
                notice,
            },
        ))))
    }

    pub(super) async fn email_token(
        &self,
        db: &mut PgConnection,
        id: i64,
        addr: &str,
        kind: Kind,
        registration: bool,
    ) -> Result<Pending, AuthError> {
        let raw = Zeroizing::new(token::random::<32>()?);
        let fragment = match kind {
            Kind::Reset => "userPasswordReset",
            Kind::Confirm => "userEmailConfirm",
        };
        let link = Zeroizing::new(format!(
            "{}#{fragment}={}",
            self.config.public_url,
            raw.as_str()
        ));
        let mail = self
            .notice(
                addr,
                match kind {
                    Kind::Reset => Notice::Reset { link },
                    Kind::Confirm => Notice::Confirmation { link, registration },
                },
            )
            .await?;
        if kind == Kind::Confirm {
            if mail.0.is_none() {
                return Err(MAIL_UNAVAILABLE);
            }
            // Both the address-change and resend paths hold this user's
            // row lock. A recent confirmation issued by another process
            // (or before restart) must not be rotated and mailed again.
            // Check the previous pending address. After activation by a
            // password reset, .81 can leave an unused registration token.
            if !registration
                && sqlx::query_scalar::<_, bool>(
                    "SELECT EXISTS(SELECT FROM user_tokens t JOIN users u ON u.id=t.user_id
                     WHERE t.user_id=$1 AND t.kind=$2 AND u.pending_email<>''
                     AND t.created > (clock_timestamp() AT TIME ZONE 'UTC') - interval '60 seconds')",
                )
                .bind(id)
                .bind(kind as i32)
                .fetch_one(&mut *db)
                .await?
            {
                return Err(COOLDOWN);
            }
            remove(db, id, kind).await?;
        }
        sqlx::query("INSERT INTO user_tokens(user_id,token,kind,created) VALUES($1,$2,$3,$4)")
            .bind(id)
            .bind(token::digest(&raw))
            .bind(kind as i32)
            .bind(Utc::now().naive_utc())
            .execute(db)
            .await?;
        Ok(mail)
    }

    pub(super) async fn lookup(&self, raw: &str, kind: Kind) -> Result<Token, AuthError> {
        if raw.is_empty() {
            return Err(kind.invalid());
        }
        let digest = token::digest(raw);
        let (id, uid): (i64, i64) = sqlx::query_as(
            "SELECT id,user_id FROM user_tokens WHERE token=$1 AND kind=$2 AND user_id>0",
        )
        .bind(&digest)
        .bind(kind as i32)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(kind.invalid())?;
        Ok(Token {
            id,
            uid,
            digest,
            kind,
        })
    }

    pub(super) async fn lock_token(
        &self,
        token: &Token,
    ) -> Result<(Transaction<'static, Postgres>, User), AuthError> {
        let mut tx = self.pool.begin().await?;
        let kind = token.kind;
        let user: User = sqlx::query_as(
            "SELECT id,email,COALESCE(pending_email,'') AS pending,status FROM users
             WHERE id=$1 AND issuer='local' AND COALESCE(bot_owner_id,0)=0 FOR UPDATE",
        )
        .bind(token.uid)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(kind.invalid())?;
        let created:NaiveDateTime=sqlx::query_scalar(
            "SELECT created FROM user_tokens WHERE id=$1 AND user_id=$2 AND kind=$3 AND token=$4 FOR UPDATE")
            .bind(token.id).bind(token.uid).bind(kind as i32).bind(&token.digest)
            .fetch_optional(&mut *tx).await?.ok_or(kind.invalid())?;
        if user.status == 3 && kind == Kind::Confirm {
            return Err(AuthError::LOCKED);
        }
        if !matches!(user.status, 0 | 1 | 3) {
            return Err(AuthError::DISABLED);
        }
        if (kind == Kind::Reset || !user.pending.is_empty())
            && Utc::now().naive_utc() - created > chrono::Duration::days(1)
        {
            return Err(kind.invalid());
        }
        Ok((tx, user))
    }
}

#[derive(Default)]
pub(super) struct Cooldown(Mutex<HashMap<i64, Instant>>);
impl Cooldown {
    // Keep the process-local guard across a successful change followed by
    // cancellation. A rolled-back commit must leave the account retryable.
    async fn commit(&self, id: i64, tx: Transaction<'_, Postgres>) -> Result<(), AuthError> {
        let until = self.reserve(id)?;
        if let Err(error) = tx.commit().await {
            if let Ok(mut state) = self.0.lock()
                && state.get(&id) == Some(&until)
            {
                state.remove(&id);
            }
            return Err(error.into());
        }
        Ok(())
    }

    fn reserve(&self, id: i64) -> Result<Instant, AuthError> {
        let now = Instant::now();
        let mut state = self.0.lock().map_err(|_| AuthError::INTERNAL)?;
        if state.get(&id).is_some_and(|until| *until > now) {
            return Err(COOLDOWN);
        }
        if state.len() >= 65_536 {
            state.retain(|_, until| *until > now);
            if state.len() >= 65_536 {
                return Err(AuthError::RATE);
            }
        }
        let until = now + Duration::from_secs(60);
        state.insert(id, until);
        Ok(until)
    }
}

pub(super) fn validate_email(address: &str) -> Result<(), AuthError> {
    if address.chars().count() > 250
        || address.contains(char::is_control)
        || EmailAddress::parse_with_options(
            address,
            Options {
                minimum_sub_domains: 2,
                allow_display_text: false,
                allow_domain_literal: false,
                allow_long_local_parts: false,
            },
        )
        .is_err()
    {
        return Err(AuthError::VALIDATION);
    }
    Ok(())
}

pub(super) async fn reserve_email(db: &mut PgConnection, email: &str) -> Result<(), AuthError> {
    // .81 has no unique constraint on email (external identities may share it).
    sqlx::query("SELECT pg_advisory_xact_lock(34715,hashtext($1))")
        .bind(email)
        .execute(&mut *db)
        .await?;
    let used: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT FROM users WHERE email=$1 OR username=$1)")
            .bind(email)
            .fetch_one(db)
            .await?;
    if used {
        return Err(EMAIL_EXISTS);
    }
    Ok(())
}

pub(super) async fn remove(db: &mut PgConnection, id: i64, kind: Kind) -> Result<(), AuthError> {
    sqlx::query("DELETE FROM user_tokens WHERE user_id=$1 AND kind=$2")
        .bind(id)
        .bind(kind as i32)
        .execute(db)
        .await?;
    Ok(())
}

// Echo accepted additional properties in v1. Keep the known fields typed
// and reject unrecognized ones on v2 before processing any proof.
#[derive(Default, Deserialize)]
pub(super) struct ExtraFields {
    #[serde(rename = "$schema")]
    _schema: Option<String>,
    #[serde(flatten)]
    other: HashMap<String, serde::de::IgnoredAny>,
}

impl ExtraFields {
    pub(super) fn validate(&self, legacy: bool) -> Result<(), AuthError> {
        if !legacy && !self.other.is_empty() {
            return Err(AuthError::VALIDATION);
        }
        Ok(())
    }
}

pub(super) fn document<T>(
    input: Result<NamedJson<T>, JsonRejection>,
    legacy: bool,
) -> Result<T, AuthError> {
    input.map(|v| v.0).map_err(|error| {
        if legacy && error.status() == StatusCode::UNPROCESSABLE_ENTITY {
            AuthError::new(StatusCode::BAD_REQUEST, 2004, "Invalid model provided.")
        } else {
            error.into()
        }
    })
}

pub(super) fn invalid_fields(legacy: bool) -> AuthError {
    let status = if legacy {
        StatusCode::PRECONDITION_FAILED
    } else {
        StatusCode::UNPROCESSABLE_ENTITY
    };
    AuthError::new(status, 2002, "Struct is invalid. Invalid Data")
}

#[derive(Deserialize)]
pub(super) struct Email {
    email: Option<String>,
    #[serde(flatten)]
    extra: ExtraFields,
}

pub(super) async fn request(
    State(api): State<Api>,
    input: Result<NamedJson<Email>, JsonRejection>,
) -> Result<Response, AuthError> {
    let body = document(input, api.legacy)?;
    body.extra.validate(api.legacy)?;
    let address = body.email.unwrap_or_default();
    if address.is_empty() {
        return Err(AuthError::REQUIRED);
    }
    validate_email(&address).map_err(|_| invalid_fields(api.legacy))?;
    let mut tx = api.pool.begin().await?;
    let users:Vec<(i64,i32)>=sqlx::query_as(
        "SELECT id,status FROM users WHERE email=$1 AND issuer='local' AND COALESCE(bot_owner_id,0)=0
         ORDER BY id LIMIT 2 FOR UPDATE")
        .bind(&address).fetch_all(&mut *tx).await?;
    let [(id, status)] = users.as_slice() else {
        return Err(AuthError::new(
            StatusCode::NOT_FOUND,
            1005,
            "The user does not exist.",
        ));
    };
    if !matches!(*status, 0 | 1 | 3) {
        return Err(AuthError::DISABLED);
    }
    let mail = api
        .email_token(&mut tx, *id, &address, Kind::Reset, false)
        .await?;
    tx.commit().await?;
    mail.send();
    Ok(api.response("MessageBodyBody", json!({"message":"Token was sent."})))
}

#[derive(Deserialize)]
pub(super) struct Confirmation {
    token: Option<String>,
    #[serde(flatten)]
    extra: ExtraFields,
}
pub(super) async fn confirm(
    State(api): State<Api>,
    input: Result<NamedJson<Confirmation>, JsonRejection>,
) -> Result<Response, AuthError> {
    let body = document(input, api.legacy)?;
    body.extra.validate(api.legacy)?;
    let token = api
        .lookup(&body.token.unwrap_or_default(), Kind::Confirm)
        .await?;
    let (mut tx, u) = api.lock_token(&token).await?;
    if !u.pending.is_empty() {
        reserve_email(&mut tx, &u.pending).await?;
        apply_email(&mut tx, u.id, &u.pending).await?;
    } else if u.status == 1 {
        sqlx::query("UPDATE users SET status=0,updated=$2 WHERE id=$1")
            .bind(u.id)
            .bind(Utc::now().naive_utc())
            .execute(&mut *tx)
            .await?;
        remove(&mut tx, u.id, Kind::Confirm).await?;
    } else {
        return Err(Kind::Confirm.invalid());
    }
    tx.commit().await?;
    Ok(api.response(
        "MessageBodyBody",
        json!({"message":"The email was confirmed successfully."}),
    ))
}

// Reset links sent to the old address must not remain usable after a change.
async fn apply_email(db: &mut PgConnection, uid: i64, email: &str) -> Result<(), AuthError> {
    sqlx::query("UPDATE users SET email=$2,pending_email='',status=0,updated=$3 WHERE id=$1 AND status IN (0,1)")
        .bind(uid).bind(email).bind(Utc::now().naive_utc()).execute(&mut *db).await?;
    remove(db, uid, Kind::Confirm).await?;
    remove(db, uid, Kind::Reset).await
}

#[derive(Deserialize)]
pub(super) struct ChangeEmail {
    password: Option<String>,
    new_email: Option<String>,
    #[serde(flatten)]
    extra: ExtraFields,
}

pub(super) async fn update(
    State(api): State<Api>,
    actor: crate::Principal,
    input: Result<NamedJson<ChangeEmail>, JsonRejection>,
) -> Result<Response, AuthError> {
    let body = document(input, api.legacy)?;
    body.extra.validate(api.legacy)?;
    let new_email = body.new_email.unwrap_or_default();
    validate_email(&new_email).map_err(|_| invalid_fields(api.legacy))?;
    let password = body
        .password
        .filter(|p| !p.is_empty())
        .ok_or(AuthError::REQUIRED)?;
    let proof = api.verify(actor, password).await?;
    let mut tx = api.lock_proof(&proof).await?;
    let uid = proof.actor.user_id.get();
    reserve_email(&mut tx, &new_email).await?;
    if !api.mailer_enabled().await? {
        apply_email(&mut tx, uid, &new_email).await?;
        tx.commit().await?;
        return Ok(api.action("Your email address was updated."));
    }
    let confirmation = api
        .email_token(&mut tx, uid, &new_email, Kind::Confirm, false)
        .await?;
    let old: String = sqlx::query_scalar(
        "UPDATE users SET pending_email=$2,updated=$3 WHERE id=$1 RETURNING email",
    )
    .bind(uid)
    .bind(&new_email)
    .bind(Utc::now().naive_utc())
    .fetch_one(&mut *tx)
    .await?;
    let notice = api
        .notice(
            &old,
            Notice::ChangeRequested {
                new_email: new_email.clone(),
            },
        )
        .await?
        .required()?;
    api.cooldown.commit(uid, tx).await?;
    confirmation.send();
    notice.send();
    Ok(api.action("We sent you an email with a link to confirm your new email address. Your current address stays active until you confirm."))
}

async fn pending(
    api: &Api,
    headers: &HeaderMap,
) -> Result<(Transaction<'static, Postgres>, i64, String), AuthError> {
    let actor = api.config.parse_access(headers)?;
    let uid = actor.user_id.get();
    let mut tx = api.pool.begin().await?;
    api.lock_user(&mut tx, uid).await?;
    actor.revalidate(&mut tx).await?;
    let email: String = sqlx::query_scalar(
        "SELECT pending_email FROM users WHERE id=$1 AND issuer='local' AND pending_email<>''",
    )
    .bind(uid)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(NO_PENDING)?;
    Ok((tx, uid, email))
}

pub(super) async fn cancel(
    State(api): State<Api>,
    headers: HeaderMap,
) -> Result<Response, AuthError> {
    let (mut tx, uid, _) = pending(&api, &headers).await?;
    remove(&mut tx, uid, Kind::Confirm).await?;
    sqlx::query("UPDATE users SET pending_email='',updated=$2 WHERE id=$1")
        .bind(uid)
        .bind(Utc::now().naive_utc())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(api.action("The pending email change was cancelled."))
}

pub(super) async fn resend(
    State(api): State<Api>,
    headers: HeaderMap,
) -> Result<Response, AuthError> {
    let (mut tx, uid, email) = pending(&api, &headers).await?;
    if !api.mailer_enabled().await? {
        return Err(MAIL_UNAVAILABLE);
    }
    let notice = api
        .email_token(&mut tx, uid, &email, Kind::Confirm, false)
        .await?;
    api.cooldown.commit(uid, tx).await?;
    notice.send();
    Ok(api.action("We sent you email with a link to confirm your email address."))
}

use super::*;
use crate::{
    credentials, deletion,
    recovery::{self, Kind, Notice},
    registration,
};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Create {
    username: String,
    password: String,
    email: String,
    #[serde(default)]
    language: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    is_admin: bool,
    #[serde(default)]
    skip_email_confirm: bool,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
}

pub enum UserChange {
    Administrator(bool),
    Status(i32),
    Password(String),
    ResetMail,
    RequestDeletion,
}

const NO_CHANNEL: AuthError = AuthError::new(
    StatusCode::PRECONDITION_FAILED,
    0,
    "No mailer is configured on this instance, so no password-reset email can be sent.",
);

impl Administrator {
    /// Local account provisioning does not pass admin-only flags through the
    /// public signup decoder. Password hashing precedes the transaction.
    pub async fn create(self, form: Create) -> Result<(Operation, i64), AuthError> {
        if form.name.chars().count() > 250 || form.name.chars().any(char::is_control) {
            return Err(AuthError::VALIDATION);
        }
        let account = registration::Local::prepare(
            &self.api,
            &form.username,
            form.password,
            &form.email,
            &form.language,
        )
        .await?;
        let creator = self.id();
        let mut op = self.begin(&[creator]).await?;
        op.check_capacity().await?;
        let (id, _, notice) = account
            .insert(&op.admin.api, &mut op.tx, form.skip_email_confirm)
            .await?;
        sqlx::query("UPDATE users SET name=$2,is_admin=$3 WHERE id=$1")
            .bind(id)
            .bind(form.name)
            .bind(form.is_admin)
            .execute(&mut *op.tx)
            .await?;
        op.pending = notice;
        op.event = Some(Event::UserCreated(id));
        Ok((op, id))
    }

    pub async fn change(self, user: i64, mut change: UserChange) -> Result<Operation, AuthError> {
        let hash = match &mut change {
            UserChange::Password(value) => {
                Some(self.api.password_hash(std::mem::take(value)).await?)
            }
            UserChange::ResetMail if !self.api.mailer_enabled().await? => return Err(NO_CHANNEL),
            _ => None,
        };
        let mut op = self.begin(&[user]).await?;
        let (local,bot,previous,email):(bool,bool,i32,String)=sqlx::query_as(
          "SELECT COALESCE(issuer='local',false),COALESCE(bot_owner_id,0)>0,status,COALESCE(email,'') FROM users WHERE id=$1")
          .bind(user).fetch_optional(&mut *op.tx).await?.ok_or(MISSING)?;
        let api = &op.admin.api;
        let event = match change {
            UserChange::Administrator(granted) => {
                if granted && bot {
                    return Err(AuthError::BOT);
                }
                if !granted {
                    deletion::guard(&mut op.tx, user).await?;
                }
                sqlx::query("UPDATE users SET is_admin=$2,updated=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=$1")
                  .bind(user).bind(granted).execute(&mut *op.tx).await?;
                Event::Role { user, granted }
            }
            UserChange::Status(next) => {
                if !(0..=3).contains(&next) {
                    return Err(AuthError::VALIDATION);
                }
                if next != 0 {
                    deletion::guard(&mut op.tx, user).await?;
                }
                if next == 0 && previous != 0 {
                    op.check_capacity().await?;
                }
                sqlx::query("UPDATE users SET status=$2,updated=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=$1")
                    .bind(user).bind(next).execute(&mut *op.tx).await?;
                if next != 0 {
                    credentials::revoke_logins(&mut op.tx, user).await?;
                    // A suspended account must not replay a password reset
                    // or exchange an authorization code after reactivation.
                    recovery::remove(&mut op.tx, user, Kind::Reset).await?;
                    sqlx::query("DELETE FROM oauth_codes WHERE user_id=$1")
                        .bind(user)
                        .execute(&mut *op.tx)
                        .await?;
                }
                Event::Status {
                    user,
                    previous,
                    next,
                }
            }
            UserChange::Password(_) => {
                if bot {
                    return Err(AuthError::BOT);
                }
                if !local {
                    return Err(AuthError::EXTERNAL);
                }
                // Unlike proof-based recovery, this must not implicitly
                // reactivate a suspended or externally managed account.
                sqlx::query("UPDATE users SET password=$2,updated=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=$1")
                  .bind(user).bind(hash.ok_or(AuthError::INTERNAL)?.as_str()).execute(&mut *op.tx).await?;
                recovery::remove(&mut op.tx, user, Kind::Reset).await?;
                credentials::revoke_logins(&mut op.tx, user).await?;
                if previous == 0 {
                    op.pending = Some(api.notice(&email, Notice::PasswordChanged).await?);
                }
                Event::PasswordChanged(user)
            }
            UserChange::ResetMail => {
                if bot {
                    return Err(AuthError::BOT);
                }
                if !local {
                    return Err(AuthError::EXTERNAL);
                }
                if previous == 2 {
                    return Err(AuthError::DISABLED);
                }
                if previous == 3 {
                    return Err(AuthError::LOCKED);
                }
                recovery::validate_email(&email)?;
                op.pending = Some(
                    api.email_token(&mut op.tx, user, &email, Kind::Reset, false)
                        .await?
                        .required()?,
                );
                Event::PasswordResetSent(user)
            }
            UserChange::RequestDeletion => {
                op.pending = Some(deletion::schedule_request(api, &mut op.tx, user).await?);
                Event::Delete {
                    user,
                    immediate: false,
                }
            }
        };
        op.event = Some(event);
        Ok(op)
    }
}

impl Operation {
    async fn check_capacity(&mut self) -> Result<(), AuthError> {
        let limit = self.license()?.max_users;
        if limit > 0 {
            sqlx::query("SELECT pg_advisory_xact_lock(1163088961, 1800)")
                .execute(&mut *self.tx)
                .await?;
            let active: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE status=0")
                .fetch_one(&mut *self.tx)
                .await?;
            if active >= limit {
                return Err(AuthError::new(
                    StatusCode::CONFLICT,
                    0,
                    "The active user limit has been reached.",
                ));
            }
        }
        Ok(())
    }
}

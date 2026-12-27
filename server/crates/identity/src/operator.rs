//! Local CLI only. Never expose these operations through a web extractor.
//! Reuse registration, password policy and all session-revocation checks.
use crate::{
    Api, AuthError, Identity, credentials, deletion,
    recovery::{self, Kind, Notice},
    registration,
};
use serde_json::Value;
use sqlx::PgConnection;

pub enum AccountCommand {
    Create {
        username: String,
        email: String,
        password: String,
        language: String,
        avatar: Option<String>,
    },
    Edit {
        username: Option<String>,
        email: Option<String>,
        avatar: Option<String>,
    },
    SetPassword(String),
    ResetMail,
    Enabled(Option<bool>),
    Administrator(bool),
    RequestDeletion,
}
const MISSING: AuthError =
    AuthError::new(axum::http::StatusCode::NOT_FOUND, 1005, "User not found");
fn avatar(raw: &str) -> Result<&str, AuthError> {
    match raw {
        "default" | "initials" => Ok("initials"),
        "gravatar" | "upload" | "marble" => Ok(raw),
        _ => Err(AuthError::VALIDATION),
    }
}

async fn selected(
    db: &mut PgConnection,
    value: &str,
) -> Result<(i64, i32, String, bool), AuthError> {
    let id = value.parse::<i64>().ok().filter(|v| *v > 0);
    sqlx::query_as("SELECT id,status,coalesce(email,''),coalesce(issuer='local',false) FROM users
  WHERE COALESCE(bot_owner_id,0)=0 AND CASE WHEN $1::bigint IS NULL THEN username=$2 ELSE id=$1 END FOR UPDATE")
 .bind(id).bind(value).fetch_optional(db).await?.ok_or(MISSING)
}
impl Identity {
    async fn ensure_operator_capacity(&self, db: &mut PgConnection) -> Result<(), AuthError> {
        let Some(max) = self
            .config
            .verified_features
            .as_ref()
            .and_then(|v| v.license_info().map(|info| info.max_users))
            .filter(|n| *n > 0)
        else {
            return Ok(());
        };
        sqlx::query("SELECT pg_advisory_xact_lock(1163088961,1800)")
            .execute(&mut *db)
            .await?;
        if sqlx::query_scalar::<_, i64>("SELECT count(*) FROM users WHERE status=0")
            .fetch_one(db)
            .await?
            >= max
        {
            return Err(AuthError::VALIDATION);
        }
        Ok(())
    }
    /// CLI only. Resolve the legacy username-or-id selector while holding
    /// the row lock until the destructive operation commits or rolls back.
    pub async fn operator_lock_target(
        &self,
        db: &mut PgConnection,
        selector: &str,
    ) -> Result<i64, AuthError> {
        selected(db, selector).await.map(|row| row.0)
    }
    pub async fn operator_users(
        &self,
        email: Option<&str>,
        after: i64,
    ) -> Result<Vec<Value>, AuthError> {
        Ok(sqlx::query_scalar("SELECT jsonb_build_object('id',id,'username',username,'name',name,'email',email,'status',status,
 'is_admin',is_admin,'created',created,'updated',updated,'is_bot',coalesce(bot_owner_id,0)>0)
 FROM users WHERE id>$1 AND ($2::text IS NULL OR email=$2) ORDER BY id LIMIT 256")
 .bind(after).bind(email).fetch_all(&self.pool).await?)
    }
    pub async fn operator_account(
        &self,
        selector: &str,
        mut command: AccountCommand,
    ) -> Result<i64, AuthError> {
        let api = Api {
            identity: self.clone(),
            legacy: false,
        };
        if let AccountCommand::Create {
            username,
            email,
            password,
            language,
            avatar: provider,
        } = command
        {
            let local =
                registration::Local::prepare(&api, &username, password, &email, &language).await?;
            let mut tx = self.pool.begin().await?;
            self.ensure_operator_capacity(&mut tx).await?;
            let (id, _, _) = local.insert(&api, &mut tx, true).await?;
            if let Some(name) = provider {
                sqlx::query("UPDATE users SET avatar_provider=$2 WHERE id=$1")
                    .bind(id)
                    .bind(avatar(&name)?)
                    .execute(&mut *tx)
                    .await?;
            }
            tx.commit().await?;
            self.record_boundary(id, crate::licensing::Boundary::Created { system: true });
            return Ok(id);
        }
        let hash = if let AccountCommand::SetPassword(password) = &mut command {
            Some(api.password_hash(std::mem::take(password)).await?)
        } else {
            None
        };
        let mut tx = self.pool.begin().await?;
        let (id, previous, address, local) = selected(&mut tx, selector).await?;
        let mut notice = None;
        match command {
            AccountCommand::Create { .. } => return Err(AuthError::VALIDATION),
            AccountCommand::Edit {
                username,
                email,
                avatar: provider,
            } => {
                if (username.is_some() || email.is_some()) && !local {
                    return Err(AuthError::EXTERNAL);
                }
                if let Some(name) = &username {
                    registration::validate_name(name)?;
                    if sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT FROM users WHERE id<>$1 AND (username=$2 OR email=$2))").bind(id).bind(name).fetch_one(&mut *tx).await?{return Err(AuthError::VALIDATION)}
                }
                let changed = email.as_ref().is_some_and(|s| *s != address);
                if let Some(next) = email.as_ref().filter(|_| changed) {
                    recovery::validate_email(next)?;
                    recovery::reserve_email(&mut tx, next).await?;
                    recovery::remove(&mut tx, id, Kind::Confirm).await?;
                    recovery::remove(&mut tx, id, Kind::Reset).await?;
                }
                sqlx::query("UPDATE users SET username=coalesce($2,username),email=coalesce($3,email),avatar_provider=coalesce($4,avatar_provider),pending_email=CASE WHEN $5 THEN '' ELSE pending_email END, updated=now() WHERE id=$1")
 .bind(id).bind(&username).bind(&email).bind(provider.as_deref().map(avatar).transpose()?).bind(changed).execute(&mut *tx).await?;
                if changed || username.is_some() {
                    credentials::revoke_logins(&mut tx, id).await?
                }
            }
            AccountCommand::SetPassword(_) => {
                if !local {
                    return Err(AuthError::EXTERNAL);
                }
                sqlx::query("UPDATE users SET password=$2,updated=now() WHERE id=$1")
                    .bind(id)
                    .bind(hash.ok_or(AuthError::INTERNAL)?.as_str())
                    .execute(&mut *tx)
                    .await?;
                recovery::remove(&mut tx, id, Kind::Reset).await?;
                credentials::revoke_logins(&mut tx, id).await?;
                if previous == 0 {
                    notice = Some(api.notice(&address, Notice::PasswordChanged).await?)
                }
            }
            AccountCommand::ResetMail => {
                if !local {
                    return Err(AuthError::EXTERNAL);
                }
                if previous != 0 {
                    return Err(AuthError::DISABLED);
                }
                recovery::validate_email(&address)?;
                notice = Some(
                    api.email_token(&mut tx, id, &address, Kind::Reset, false)
                        .await?
                        .required()?,
                );
            }
            AccountCommand::Enabled(flag) => {
                if !matches!(previous, 0 | 2) {
                    return Err(AuthError::VALIDATION);
                }
                let next = if flag.unwrap_or(previous != 0) { 0 } else { 2 };
                if next == 0 && previous != 0 {
                    self.ensure_operator_capacity(&mut tx).await?;
                }
                if next != 0 {
                    deletion::guard(&mut tx, id).await?;
                    credentials::revoke_logins(&mut tx, id).await?;
                    recovery::remove(&mut tx, id, Kind::Reset).await?;
                }
                sqlx::query("UPDATE users SET status=$2,updated=now() WHERE id=$1")
                    .bind(id)
                    .bind(next)
                    .execute(&mut *tx)
                    .await?;
            }
            AccountCommand::Administrator(grant) => {
                if !self.enabled_features().iter().any(|f| f == "admin_panel") {
                    return Err(AuthError::VALIDATION);
                }
                if !grant {
                    deletion::guard(&mut tx, id).await?
                }
                sqlx::query("UPDATE users SET is_admin=$2,updated=now() WHERE id=$1")
                    .bind(id)
                    .bind(grant)
                    .execute(&mut *tx)
                    .await?;
            }
            AccountCommand::RequestDeletion => {
                notice = Some(deletion::schedule_request(&api, &mut tx, id).await?)
            }
        }
        tx.commit().await?;
        if let Some(pending) = notice {
            pending.send()
        }
        Ok(id)
    }
}

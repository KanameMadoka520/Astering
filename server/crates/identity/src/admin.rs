//! Astering instance administration is independent of the deployment's
//! account operators. Require an authenticated human and the current database
//! role. Neither a feature switch nor a client claim supplies that role.
use crate::{Api, AuthError, Identity, Principal, recovery::Pending};
use axum::http::{HeaderMap, StatusCode};
use chrono::Utc;
use sqlx::{PgConnection, Postgres, Transaction};

mod users;
pub use users::{Create, UserChange};

const HIDDEN: AuthError = AuthError::UNLISTED;
const MISSING: AuthError = AuthError::new(StatusCode::NOT_FOUND, 1005, "The user does not exist.");

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Event {
    UsersListed,
    InviteCreated(i64),
    InviteDeleted(i64),
    UserCreated(i64),
    Role {
        user: i64,
        granted: bool,
    },
    Status {
        user: i64,
        previous: i32,
        next: i32,
    },
    PasswordChanged(i64),
    PasswordResetSent(i64),
    Delete {
        user: i64,
        immediate: bool,
    },
    Owner {
        project: i64,
        previous: i64,
        next: i64,
    },
    AccessDenied,
}

pub struct Administrator {
    api: Api,
    principal: Principal,
}

pub struct Operation {
    admin: Administrator,
    tx: Transaction<'static, Postgres>,
    pending: Option<Pending>,
    event: Option<Event>,
}

impl Identity {
    /// Called by the head extractor, before route-specific deserialization.
    pub async fn administrator(&self, headers: &HeaderMap) -> Result<Administrator, AuthError> {
        let principal = self.authenticate(headers).await?;
        let admin = Administrator {
            api: Api {
                identity: self.clone(),
                legacy: false,
            },
            principal,
        };
        admin.check()?;
        if !allowed(&mut *self.pool.acquire().await?, admin.id()).await? {
            admin.audit(Event::AccessDenied);
            return Err(HIDDEN);
        }
        Ok(admin)
    }
}

pub(crate) async fn allowed(db: &mut PgConnection, id: i64) -> Result<bool, AuthError> {
    Ok(sqlx::query_scalar("SELECT EXISTS(SELECT FROM users WHERE id=$1 AND is_admin AND status=0
        AND COALESCE(bot_owner_id,0)=0 AND NULLIF(deletion_scheduled_at,TIMESTAMP '0001-01-01') IS NULL)")
        .bind(id).fetch_one(db).await?)
}

impl Administrator {
    pub fn id(&self) -> i64 {
        self.principal.user_id.get()
    }

    fn check(&self) -> Result<(), AuthError> {
        if self.principal.is_automation() || self.principal.expires_at() <= Utc::now().timestamp() {
            return Err(AuthError::TOKEN);
        }
        self.api
            .config
            .modules
            .administration
            .then_some(())
            .ok_or(HIDDEN)
    }

    fn audit(&self, event: Event) {
        self.api.record_admin(self.id(), event);
    }

    /// The actor and addressed users are always acquired in primary-key order,
    /// followed by the acting session. No password hashing occurs under lock.
    pub async fn begin(self, targets: &[i64]) -> Result<Operation, AuthError> {
        let mut tx = self.api.pool.begin().await?;
        if targets.is_empty() {
            sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
                .execute(&mut *tx)
                .await?;
        } else {
            if targets.iter().any(|id| *id <= 0) {
                return Err(MISSING);
            }
            let locked: Vec<i64> = sqlx::query_scalar(
                "SELECT id FROM users WHERE id=$1 OR id=ANY($2) ORDER BY id FOR UPDATE",
            )
            .bind(self.id())
            .bind(targets)
            .fetch_all(&mut *tx)
            .await?;
            if targets.iter().any(|id| locked.binary_search(id).is_err()) {
                return Err(MISSING);
            }
        }
        self.principal.revalidate(&mut tx).await?;
        self.check()?;
        if !allowed(&mut tx, self.id()).await? {
            self.audit(Event::AccessDenied);
            return Err(HIDDEN);
        }
        Ok(Operation {
            admin: self,
            tx,
            pending: None,
            event: None,
        })
    }
}
impl Operation {
    /// Name only, from the operator's provider configuration. Do not fetch
    /// discovery data or return configuration internals from a directory read.
    pub fn openid_name(&self, issuer: &str) -> Option<String> {
        if matches!(issuer, "" | "local" | "ldap") {
            return None;
        }
        let name = self.admin.api.config.provider_name(issuer);
        (!name.is_empty()).then_some(name)
    }

    pub fn connection(&mut self) -> &mut PgConnection {
        &mut self.tx
    }

    pub async fn finish(self, event: Option<Event>) -> Result<(), AuthError> {
        // Do not commit the action or release pending mail after session expiry.
        self.admin.check()?;
        self.tx.commit().await?;
        if let Some(Event::UserCreated(id)) = self.event {
            self.admin.api.record_account_created(id);
        }
        if let Some(event) = self.event.or(event) {
            self.admin.audit(event);
        }
        if let Some(mail) = self.pending {
            mail.send()
        }
        Ok(())
    }
}

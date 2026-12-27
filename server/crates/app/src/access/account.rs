//! Personal domain operations for an interactive session or a scoped API
//! credential. A link, calendar credential or MCP grant is not an account.
//! Do not use this extractor on login, grant issuance or admin endpoints.
use super::*;

pub(crate) enum AccountActor {
    Human(Actor),
    Key(ApiKey),
}
impl SharedActor {
    /// Project links are authenticated visitors, never personal creators.
    /// Use only for project-adjacent actions returning .81's permission denial.
    pub(crate) fn require_account(self) -> Result<AccountActor> {
        match self {
            Self::Human(actor) => Ok(AccountActor::Human(actor)),
            Self::Key(key) => Ok(AccountActor::Key(key)),
            Self::Link(_) => Err(Problem::denied()),
        }
    }
}

impl From<&Actor> for AccountActor {
    fn from(actor: &Actor) -> Self {
        Self::Human(Actor(actor.0.clone()))
    }
}
impl Subject for AccountActor {
    fn subject(&self) -> SubjectRef<'_> {
        match self {
            Self::Human(user) => SubjectRef::Human(user),
            Self::Key(key) => SubjectRef::Key(key),
        }
    }
}
impl FromRequestParts<Application> for AccountActor {
    type Rejection = Problem;
    async fn from_request_parts(parts: &mut Parts, app: &Application) -> Result<Self> {
        if Identity::is_api_key(&parts.headers) {
            return Ok(Self::Key(crate::tokens::authorize(app, parts).await?));
        }
        Ok(Self::Human(Actor::from_request_parts(parts, app).await?))
    }
}
impl AccountActor {
    /// Lock and revalidate the caller first. Domain ACLs and resource locks
    /// are still required in this transaction before changing any data.
    pub(crate) async fn begin(&self, app: &Application) -> Result<Tx> {
        match self {
            Self::Human(user) => Ok(app.0.auth.begin_authorized(&user.0).await?),
            Self::Key(key) => {
                let mut tx = app.0.pool.begin().await?;
                key.revalidate(&mut tx, true).await?;
                if app.0.capture_hooks {
                    sqlx::query("SELECT set_config('astering.actor_id',$1,true)")
                        .bind(key.owner().to_string())
                        .execute(&mut *tx)
                        .await?;
                }
                Ok(tx)
            }
        }
    }
    /// Recheck expiry after waiting for domain locks acquired after begin.
    pub(crate) async fn revalidate(&self, db: &mut PgConnection) -> Result<()> {
        match self {
            Self::Human(user) => user.0.revalidate(db).await?,
            Self::Key(key) => key.revalidate(db, false).await?,
        }
        Ok(())
    }
}

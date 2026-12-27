mod account;
use crate::{Actor, Application, Problem, Result};
pub(crate) use account::AccountActor;
use astering_identity::{ApiKey, AuthError, CalendarUser, Identity, Link};
use astering_project_core::GRANTS;
use axum::{
    extract::FromRequestParts,
    http::{StatusCode, request::Parts},
};
use serde::Deserialize;
use sqlx::{PgConnection, Postgres, Transaction};
use std::collections::BTreeMap;

macro_rules! id {
    ($name:ident) => {
        #[derive(
            sqlx::Type,
            Clone,
            Copy,
            Debug,
            Deserialize,
            serde::Serialize,
            PartialEq,
            Eq,
            PartialOrd,
            Ord,
        )]
        #[sqlx(transparent)]
        #[serde(transparent)]
        pub struct $name(pub i64);
    };
}
id!(ProjectId);
id!(ViewId);
id!(TaskId);
id!(BucketId);
pub(crate) use astering_identity::{Activity, TaskEvent};
impl Application {
    /// The caller has already checked, revalidated and committed the change.
    /// No actor ID, label or event name is accepted from the request body.
    pub(crate) fn audit(&self, actor: &dyn Subject, event: impl Into<Activity>) {
        use astering_identity::AuditActor;
        let source = match actor.subject() {
            SubjectRef::Human(person) => AuditActor::Session(&person.0),
            SubjectRef::Link(share) => AuditActor::Share(share),
            SubjectRef::Calendar(person) => AuditActor::Calendar(person),
            SubjectRef::Key(key) => AuditActor::Key(key),
        };
        self.0.auth.record_activity(source, event.into())
    }
}
pub type Tx = Transaction<'static, Postgres>;

/// Only explicitly selected project endpoints accept a share. Actor remains
/// strictly tied to a human SID for all personal and administrative actions.
pub(crate) enum SharedActor {
    Human(Actor),
    Link(Link),
    Key(ApiKey),
}

pub(crate) enum SubjectRef<'a> {
    Human(&'a Actor),
    Link(&'a Link),
    Key(&'a ApiKey),
    Calendar(&'a CalendarUser),
}

pub(crate) trait Subject: Send + Sync {
    fn subject(&self) -> SubjectRef<'_>;

    fn id(&self) -> i64 {
        match self.subject() {
            SubjectRef::Human(user) => user.id(),
            SubjectRef::Link(link) => link.actor_id(),
            SubjectRef::Key(key) => key.owner(),
            SubjectRef::Calendar(user) => user.id(),
        }
    }

    fn human(&self) -> Option<&Actor> {
        match self.subject() {
            SubjectRef::Human(user) => Some(user),
            SubjectRef::Link(_) | SubjectRef::Key(_) | SubjectRef::Calendar(_) => None,
        }
    }
}

// A calendar credential can only be obtained by the DAV transport. Do not
// expose it through SharedActor or convert it to an interactive SID.
impl Subject for CalendarUser {
    fn subject(&self) -> SubjectRef<'_> {
        SubjectRef::Calendar(self)
    }
}
impl Subject for Actor {
    fn subject(&self) -> SubjectRef<'_> {
        SubjectRef::Human(self)
    }
}
impl Subject for SharedActor {
    fn subject(&self) -> SubjectRef<'_> {
        match self {
            Self::Human(user) => SubjectRef::Human(user),
            Self::Link(link) => SubjectRef::Link(link),
            Self::Key(key) => SubjectRef::Key(key),
        }
    }
}

impl FromRequestParts<Application> for SharedActor {
    type Rejection = Problem;
    async fn from_request_parts(parts: &mut Parts, app: &Application) -> Result<Self> {
        if Identity::is_api_key(&parts.headers) {
            return Ok(Self::Key(crate::tokens::authorize(app, parts).await?));
        }
        match app.0.auth.authenticate(&parts.headers).await {
            Ok(user) => {
                crate::markup::human(parts, user.user_id.get());
                Ok(Self::Human(Actor(user)))
            }
            Err(AuthError::TOKEN) => {
                let link = app.0.auth.parse_link(&parts.headers)?;
                let mut db = app.0.pool.acquire().await?;
                link.current(&mut db, false).await?;
                Ok(Self::Link(link))
            }
            Err(other) => Err(other.into()),
        }
    }
}

pub struct Access(BTreeMap<ProjectId, i64>);
impl Access {
    pub(crate) async fn load(conn: &mut PgConnection, actor: &dyn Subject) -> Result<Self> {
        if let SubjectRef::Link(link) = actor.subject() {
            // A link covers exactly one project, never its parents, children,
            // or even a user's grants with the same unsigned numeric ID.
            let (project, permission) = link.current(conn, false).await?;
            return Ok(Self(BTreeMap::from([(ProjectId(project), permission)])));
        }
        Self::for_user(conn, actor.id()).await
    }

    /// The caller checks account eligibility or the live credential first.
    /// This projection contains grants only; links never reach it.
    pub(crate) async fn for_user(conn: &mut PgConnection, uid: i64) -> Result<Self> {
        if uid <= 0 {
            return Err(Problem::denied());
        }
        let rows = sqlx::query_as::<_, (ProjectId, i64)>(GRANTS)
            .bind(uid)
            .fetch_all(conn)
            .await?;
        Ok(Self(
            rows.into_iter()
                .filter(|(_, r)| (0..=2).contains(r))
                .collect(),
        ))
    }
    fn writable(&self, projects: &[i64]) -> Result<()> {
        if projects.is_empty()
            || projects
                .iter()
                .any(|id| self.0.get(&ProjectId(*id)).copied().unwrap_or_default() < 1)
        {
            Err(Problem::denied())
        } else {
            Ok(())
        }
    }
    pub fn ids(&self) -> Vec<i64> {
        self.0.keys().map(|p| p.0).collect()
    }
    pub fn read_one(&self, p: ProjectId) -> Result<i64> {
        self.permission(p).map_err(Problem::on_read)
    }
    pub fn read_tasks(&self, p: ProjectId) -> Result<()> {
        self.permission(p).map(|_| ()).map_err(|_| {
            Problem::Request(
                axum::http::StatusCode::FORBIDDEN,
                7003,
                "This user does not have access to the project.",
            )
        })
    }
    pub fn permission(&self, p: ProjectId) -> Result<i64> {
        self.0.get(&p).copied().ok_or_else(Problem::denied)
    }
}

impl Application {
    pub(crate) async fn snapshot(&self, actor: &dyn Subject) -> Result<(Tx, Access)> {
        let mut tx = self.0.pool.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            .execute(&mut *tx)
            .await?;
        if let SubjectRef::Key(key) = actor.subject() {
            key.revalidate(&mut tx, false).await?;
        }
        if let SubjectRef::Calendar(user) = actor.subject() {
            user.revalidate(&mut tx, false).await?;
        }
        let access = Access::load(&mut tx, actor).await?;
        Ok((tx, access))
    }
    pub(crate) async fn write(&self, actor: &dyn Subject, p: ProjectId) -> Result<Tx> {
        self.write_many(actor, &[p.0]).await
    }
    pub(crate) async fn write_many(&self, actor: &dyn Subject, projects: &[i64]) -> Result<Tx> {
        let mut tx = match actor.subject() {
            SubjectRef::Human(user) => self.0.auth.begin_authorized(&user.0).await?,
            SubjectRef::Link(_) => self.0.pool.begin().await?,
            SubjectRef::Calendar(user) => {
                let mut tx = self.0.pool.begin().await?;
                user.revalidate(&mut tx, true).await?;
                tx
            }
            SubjectRef::Key(key) => {
                let mut tx = self.0.pool.begin().await?;
                key.revalidate(&mut tx, true).await?;
                tx
            }
        };
        Access::load(&mut tx, actor).await?.writable(projects)?;
        // Human writes have the same transaction-local attribution from
        // Principal::revalidate. Link IDs never resolve to human accounts.
        if actor.human().is_none() && self.0.capture_hooks {
            sqlx::query("SELECT set_config('astering.actor_id',$1,true)")
                .bind(actor.id().to_string())
                .execute(&mut *tx)
                .await?;
        }
        // Project/ancestor gates precede ordered view and task locks. READ COMMITTED
        // gives the subsequent ACL query a fresh snapshot after any lock wait.
        let rows = sqlx::query_as::<_, (ProjectId, bool)>(
            "SELECT id,is_archived FROM projects
        WHERE id IN (SELECT ancestor_id FROM project_ancestors WHERE project_id=ANY($1))
        ORDER BY id FOR UPDATE",
        )
        .bind(projects)
        .fetch_all(&mut *tx)
        .await?;
        if projects
            .iter()
            .any(|p| rows.binary_search_by_key(p, |(id, _)| id.0).is_err())
        {
            return Err(Problem::denied());
        }
        if rows.iter().any(|(_, a)| *a) {
            return Err(Problem::Request(
                StatusCode::PRECONDITION_FAILED,
                3008,
                "This project is archived. Editing or creating new tasks is not possible.",
            ));
        }
        sqlx::query("SELECT id FROM project_views WHERE project_id=ANY($1) ORDER BY id FOR UPDATE")
            .bind(projects)
            .execute(&mut *tx)
            .await?;
        match actor.subject() {
            SubjectRef::Human(user) => user.0.revalidate(&mut tx).await?,
            SubjectRef::Key(key) => key.revalidate(&mut tx, false).await?,
            SubjectRef::Calendar(user) => user.revalidate(&mut tx, false).await?,
            SubjectRef::Link(link) => {
                let (project, role) = link.current(&mut tx, true).await?;
                if role < 1 || projects.iter().any(|id| *id != project) {
                    return Err(Problem::denied());
                }
                return Ok(tx);
            }
        };
        Access::load(&mut tx, actor).await?.writable(projects)?;
        Ok(tx)
    }
}

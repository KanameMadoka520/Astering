use crate::{Actor, Application, Problem, Result};
use astering_identity::{ApiKey, AuthError, Identity, Link};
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
}

pub(crate) trait Subject: Send + Sync {
    fn subject(&self) -> SubjectRef<'_>;

    fn id(&self) -> i64 {
        match self.subject() {
            SubjectRef::Human(user) => user.id(),
            SubjectRef::Link(link) => link.actor_id(),
            SubjectRef::Key(key) => key.owner(),
        }
    }

    fn human(&self) -> Option<&Actor> {
        match self.subject() {
            SubjectRef::Human(user) => Some(user),
            SubjectRef::Link(_) | SubjectRef::Key(_) => None,
        }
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
            Ok(user) => Ok(Self::Human(Actor(user))),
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
        let rows = sqlx::query_as::<_, (ProjectId, i64)>(GRANTS)
            .bind(actor.id())
            .fetch_all(conn)
            .await?;
        Ok(Self(
            rows.into_iter()
                .filter(|(_, r)| (0..=2).contains(r))
                .collect(),
        ))
    }
    pub fn ids(&self) -> Vec<i64> {
        self.0.keys().map(|p| p.0).collect()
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
        let access = Access::load(&mut tx, actor).await?;
        Ok((tx, access))
    }
    pub(crate) async fn write(&self, actor: &dyn Subject, p: ProjectId) -> Result<Tx> {
        let mut tx = match actor.subject() {
            SubjectRef::Human(user) => self.0.auth.begin_authorized(&user.0).await?,
            SubjectRef::Link(_) => self.0.pool.begin().await?,
            SubjectRef::Key(key) => {
                let mut tx = self.0.pool.begin().await?;
                key.revalidate(&mut tx, true).await?;
                tx
            }
        };
        if Access::load(&mut tx, actor).await?.permission(p)? < 1 {
            return Err(Problem::denied());
        }
        // Project/ancestor gates precede ordered view and task locks. READ COMMITTED
        // gives the subsequent ACL query a fresh snapshot after any lock wait.
        let rows = sqlx::query_as::<_, (ProjectId, bool)>(
            "SELECT id,is_archived FROM projects
        WHERE id IN (SELECT ancestor_id FROM project_ancestors WHERE project_id=$1)
        ORDER BY id FOR UPDATE",
        )
        .bind(p)
        .fetch_all(&mut *tx)
        .await?;
        if !rows.iter().any(|(id, _)| *id == p) {
            return Err(Problem::denied());
        }
        if rows.iter().any(|(_, a)| *a) {
            return Err(Problem::Request(
                StatusCode::PRECONDITION_FAILED,
                3008,
                "This project is archived. Editing or creating new tasks is not possible.",
            ));
        }
        sqlx::query("SELECT id FROM project_views WHERE project_id=$1 ORDER BY id FOR UPDATE")
            .bind(p)
            .execute(&mut *tx)
            .await?;
        let permission = match actor.subject() {
            SubjectRef::Human(user) => {
                user.0.revalidate(&mut tx).await?;
                Access::load(&mut tx, actor).await?.permission(p)?
            }
            SubjectRef::Key(key) => {
                key.revalidate(&mut tx, false).await?;
                Access::load(&mut tx, actor).await?.permission(p)?
            }
            SubjectRef::Link(link) => {
                let (project, role) = link.current(&mut tx, true).await?;
                if project != p.0 {
                    return Err(Problem::denied());
                }
                role
            }
        };
        if permission < 1 {
            return Err(Problem::denied());
        }
        Ok(tx)
    }
}

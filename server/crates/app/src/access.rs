use crate::{Actor, Application, Problem, Result};
use axum::http::StatusCode;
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

// Match .81 project_access.go. A closer grant wins except that inherited
// administration is sticky. A malformed grant must never confer access.
const GRANTS: &str = r#"
WITH direct_grants AS (
 SELECT project_id, MAX(permission) AS permission FROM (
    SELECT id AS project_id,2::bigint AS permission FROM projects WHERE owner_id=$1
    UNION ALL SELECT project_id,permission FROM users_projects WHERE user_id=$1
    UNION ALL SELECT tp.project_id,tp.permission FROM team_members tm
        JOIN team_projects tp USING(team_id) WHERE tm.user_id=$1
 ) all_grants GROUP BY project_id
), ranked AS (
 SELECT pa.project_id,g.permission,
        ROW_NUMBER() OVER (PARTITION BY pa.project_id ORDER BY pa.depth) AS nearest
 FROM direct_grants g JOIN project_ancestors pa ON pa.ancestor_id=g.project_id
)
SELECT project_id,
 CASE WHEN MAX(permission)=2 THEN 2 ELSE MAX(CASE WHEN nearest=1 THEN permission END) END
FROM ranked GROUP BY project_id"#;
pub struct Access(BTreeMap<ProjectId, i64>);
impl Access {
    pub(crate) async fn load(conn: &mut PgConnection, actor: &Actor) -> Result<Self> {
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
    pub(crate) async fn snapshot(&self, actor: &Actor) -> Result<(Tx, Access)> {
        let mut tx = self.0.pool.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            .execute(&mut *tx)
            .await?;
        let access = Access::load(&mut tx, actor).await?;
        Ok((tx, access))
    }
    pub(crate) async fn write(&self, actor: &Actor, p: ProjectId) -> Result<Tx> {
        let mut tx = self.0.auth.begin_authorized(&actor.0).await?;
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
        actor.0.revalidate(&mut tx).await?;
        if Access::load(&mut tx, actor).await?.permission(p)? < 1 {
            return Err(Problem::denied());
        }
        Ok(tx)
    }
}

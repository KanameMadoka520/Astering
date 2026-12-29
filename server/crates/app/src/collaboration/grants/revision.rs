//! An expanded roster describes a direct grant, not the public profile of
//! its recipient. An older .81 database may contain several rows per grant.
//! The roster and the locked write use the same ordered set of row versions.
use super::{PgConnection, Problem, ProjectId, Result};
use axum::http::{HeaderMap, StatusCode, header};
use sha2::{Digest, Sha256};

#[derive(Clone, Copy)]
pub(in crate::collaboration) enum Roster {
    Users,
    Teams,
}

const STATE: &str = "string_agg(id::text || ':' || COALESCE(permission::text, '-') || ':' ||
    COALESCE(extract(epoch FROM updated)::text, '-'), ',' ORDER BY id)";

impl Roster {
    pub(super) fn columns(self) -> (&'static str, &'static str) {
        match self {
            Self::Users => ("users_projects", "user_id"),
            Self::Teams => ("team_projects", "team_id"),
        }
    }

    /// The relation is always filtered to one authorized project ($1).
    /// Only static column and table names enter SQL text.
    pub(in crate::collaboration) fn relation(self, expand: bool) -> String {
        let (table, key) = self.columns();
        if !expand {
            return format!(
                "(SELECT {key}, permission, NULL::text AS revision FROM {table} WHERE project_id=$1)"
            );
        }
        format!(
            "(SELECT {key}, MAX(permission) AS permission, {STATE} AS revision
                    FROM {table} WHERE project_id=$1 GROUP BY {key})"
        )
    }

    pub(in crate::collaboration) fn tag(
        self,
        project: ProjectId,
        recipient: i64,
        state: &str,
    ) -> String {
        let (_, kind) = self.columns();
        let data = format!("grant/1/{kind}/{}/{recipient}/{state}", project.0);
        format!("\"{:x}\"", Sha256::digest(data))
    }

    /// Called only after locking the project scope and rechecking the caller.
    /// No precondition on older requests, including callers using .81 SDKs.
    pub(super) async fn check(
        self,
        db: &mut PgConnection,
        project: ProjectId,
        recipient: i64,
        headers: &HeaderMap,
    ) -> Result<()> {
        if !headers.contains_key(header::IF_MATCH) {
            return Ok(());
        }
        let (table, key) = self.columns();
        let state: Option<String> = sqlx::QueryBuilder::<sqlx::Postgres>::new("SELECT ")
            .push(STATE)
            .push(" FROM (SELECT id, permission, updated FROM ")
            .push(table)
            .push(
                "
                WHERE project_id=$1 AND ",
            )
            .push(key)
            .push("=$2 ORDER BY id FOR UPDATE) AS locked")
            .build_query_scalar()
            .bind(project)
            .bind(recipient)
            .fetch_one(db)
            .await?;
        if state.is_some_and(|s| {
            crate::query::matches_etag(
                headers,
                header::IF_MATCH,
                &self.tag(project, recipient, &s),
                false,
            )
        }) {
            return Ok(());
        }
        Err(Problem::Request(
            StatusCode::PRECONDITION_FAILED,
            0,
            "This grant has changed. Check the latest permissions before retrying.",
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn revisions_cover_the_target_and_every_direct_row() {
        let user = Roster::Users;
        let team = Roster::Teams;
        let state = "11:1:100.000000";
        let tag = user.tag(ProjectId(9), 4, state);
        assert_ne!(tag, team.tag(ProjectId(9), 4, state));
        assert_ne!(tag, user.tag(ProjectId(8), 4, state));
        assert_ne!(tag, user.tag(ProjectId(9), 5, state));
        for other in [
            "11:1:100.000001",
            "11:0:100.000000",
            "12:1:100.000000",
            "11:1:100.000000,13:0:-",
        ] {
            assert_ne!(tag, user.tag(ProjectId(9), 4, other));
        }
    }
}

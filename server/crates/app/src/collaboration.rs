//! Resource permissions and deployment-level account operations are independent.
//! Only explicitly scoped /teams, /users and project membership operations
//! may accept account keys. System management requires a human session and
//! checks the independent deployment-level role.

mod accounts;
pub(crate) use accounts::usage::{AiUsage, Usage};
mod grants;
pub(crate) use grants::agent;
pub(crate) use grants::restrict_directory;
mod teams;

use crate::{
    Application, Problem, Result,
    access::{Access, AccountActor, ProjectId, Tx},
};
use axum::{
    Router,
    http::StatusCode,
    routing::{delete, get, post, put},
};
use serde_json::Value;
use sqlx::{PgConnection, Row, postgres::PgRow};

pub fn routes() -> Router<Application> {
    Router::new()
        .route("/system/accounts", get(accounts::usage::managed))
        .route("/system/usage/access", get(accounts::usage::access))
        .route("/system/usage/users", get(accounts::usage::users))
        .route("/system/accounts/access", get(accounts::access))
        .route("/system/accounts/events", get(accounts::events))
        .route("/system/accounts/{id}/status", post(accounts::status))
        .route(
            "/system/accounts/{id}/revoke-access",
            post(accounts::revoke),
        )
        .route("/teams", get(teams::list).post(teams::create))
        .route(
            "/teams/{id}",
            get(teams::read)
                .put(teams::replace)
                .patch(teams::patch)
                .delete(teams::remove),
        )
        .route("/teams/{id}/members", post(teams::add))
        .route("/teams/{id}/members/{username}", delete(teams::leave))
        .route("/teams/{id}/members/{username}/admin", post(teams::toggle))
        .route("/users", get(grants::search))
        .route(
            "/projects/{project}/users/search",
            get(grants::project_search)
                .put(grants::update_search_user)
                .delete(grants::remove_search_user),
        )
        .route(
            "/projects/{project}/users",
            get(grants::users).post(grants::share_user),
        )
        .route(
            "/projects/{project}/users/{username}",
            put(grants::update_user).delete(grants::remove_user),
        )
        .route(
            "/projects/{project}/teams",
            get(teams::for_project).post(grants::share_team),
        )
        .route(
            "/projects/{project}/teams/{team}",
            put(grants::update_team).delete(grants::remove_team),
        )
}

const MISSING_USER: Problem =
    Problem::Request(StatusCode::NOT_FOUND, 1005, "The user does not exist.");
const MISSING_TEAM: Problem =
    Problem::Request(StatusCode::NOT_FOUND, 6002, "This team does not exist.");
const READ_ACCESS: Problem = Problem::Request(
    StatusCode::FORBIDDEN,
    3004,
    "You need to have read access to this project.",
);

pub(crate) fn public_teams() -> bool {
    crate::config::read("SERVICE_ENABLEPUBLICTEAMS")
        .is_some_and(|value| value.eq_ignore_ascii_case("true"))
}

// Keep former collaborators addressable for revocation. Eligibility for
// new access is checked separately, while holding the same account lock.
#[derive(sqlx::FromRow)]
struct RecipientAccount {
    id: i64,
    active: bool,
    bot_owner: i64,
}
impl RecipientAccount {
    fn eligible(&self, actor: i64) -> Result<()> {
        if self.bot_owner != 0 && self.bot_owner != actor {
            return Err(MISSING_USER);
        }
        if !self.active {
            return Err(Problem::denied());
        }
        Ok(())
    }
}

async fn user(db: &mut PgConnection, username: &str) -> Result<RecipientAccount> {
    sqlx::query_as(
        "SELECT id,COALESCE(bot_owner_id,0) bot_owner,
            status=0 AND NULLIF(deletion_scheduled_at,TIMESTAMP '0001-01-01') IS NULL active
         FROM users WHERE username=$1 FOR SHARE",
    )
    .bind(username)
    .fetch_optional(db)
    .await?
    .ok_or(MISSING_USER)
}

async fn member_ids(db: &mut PgConnection, team: i64) -> Result<Vec<i64>> {
    Ok(
        sqlx::query_scalar("SELECT user_id FROM team_members WHERE team_id=$1 ORDER BY user_id")
            .bind(team)
            .fetch_all(db)
            .await?,
    )
}

async fn project_admin(db: &mut PgConnection, actor: &AccountActor, id: ProjectId) -> Result<()> {
    if Access::load(db, actor).await?.permission(id)? != 2 {
        return Err(Problem::denied());
    }
    Ok(())
}

async fn scope(db: &mut PgConnection, roots: &[i64]) -> Result<Vec<i64>> {
    Ok(sqlx::query_scalar(
        "SELECT ancestor_id FROM project_ancestors WHERE project_id=ANY($1)
         UNION SELECT project_id FROM project_ancestors WHERE ancestor_id=ANY($1) ORDER BY 1",
    )
    .bind(roots)
    .fetch_all(db)
    .await?)
}

// Match ordinary writes' ordered ancestor locks. Also lock the descendants
// affected by an inherited share and recheck the scope after any wait.
pub(crate) async fn lock_scope(db: &mut PgConnection, roots: &[i64]) -> Result<()> {
    if roots.is_empty() {
        return Ok(());
    }
    let ids = scope(db, roots).await?;
    if roots.iter().any(|id| ids.binary_search(id).is_err()) {
        return Err(Problem::conflict());
    }
    let locked: Vec<i64> =
        sqlx::query_scalar("SELECT id FROM projects WHERE id=ANY($1) ORDER BY id FOR UPDATE")
            .bind(&ids)
            .fetch_all(&mut *db)
            .await?;
    if locked != ids || scope(db, roots).await? != ids {
        return Err(Problem::conflict());
    }
    Ok(())
}

pub(crate) async fn project_tx(
    app: &Application,
    actor: &AccountActor,
    p: ProjectId,
) -> Result<Tx> {
    let mut tx = actor.begin(app).await?;
    project_admin(&mut tx, actor, p).await?;
    lock_scope(&mut tx, &[p.0]).await?;
    actor.revalidate(&mut tx).await?;
    project_admin(&mut tx, actor, p).await?;
    Ok(tx)
}

fn person(row: &PgRow) -> Result<Value> {
    use crate::query::stamp;
    let mut value = serde_json::json!({"id":row.try_get::<i64,_>("id")?,
      "name":row.try_get::<String,_>("name")?,"username":row.try_get::<String,_>("username")?,
      "created":stamp(row.try_get("created")?), "updated":stamp(row.try_get("updated")?)});
    if let Some(owner) = row
        .try_get::<Option<i64>, _>("bot_owner_id")?
        .filter(|id| *id > 0)
    {
        value["bot_owner_id"] = owner.into()
    }
    Ok(value)
}

/// Only a final loss of read access removes assignments, subscriptions and
/// outbound webhooks. Never erase content or unrelated user preferences.
/// Evaluate surviving direct, team and ownership paths in the same transaction.
pub(crate) async fn cleanup(db: &mut PgConnection, users: &[i64], roots: &[i64]) -> Result<()> {
    if users.is_empty() || roots.is_empty() {
        return Ok(());
    }
    sqlx::query(
        "WITH affected AS (
           SELECT DISTINCT project_id FROM project_ancestors WHERE ancestor_id=ANY($1)
        ), lost AS MATERIALIZED (
           SELECT project_id,uid FROM affected CROSS JOIN unnest($2::bigint[]) AS usr(uid)
           WHERE NOT EXISTS (
             SELECT 1 FROM project_ancestors a JOIN projects p ON p.id=a.ancestor_id
             WHERE a.project_id=affected.project_id AND
             (p.owner_id=uid OR EXISTS(
                 SELECT 1 FROM users_projects up WHERE up.project_id=p.id AND up.user_id=uid AND up.permission BETWEEN 0 AND 2
             ) OR EXISTS(
                 SELECT 1 FROM team_projects tp JOIN team_members tm USING(team_id)
                 WHERE tp.project_id=p.id AND tm.user_id=uid AND tp.permission BETWEEN 0 AND 2
             )))
        ), assignments AS (
           DELETE FROM task_assignees a USING tasks t,lost l
           WHERE a.user_id=l.uid AND a.task_id=t.id AND t.project_id=l.project_id
        ), task_subs AS (
           DELETE FROM subscriptions s USING tasks t,lost l
           WHERE s.user_id=l.uid AND s.entity_type=3 AND s.entity_id=t.id AND t.project_id=l.project_id
        ), project_subs AS (
           DELETE FROM subscriptions s USING lost l
           WHERE s.user_id=l.uid AND s.entity_type=2 AND s.entity_id=l.project_id
        ) DELETE FROM webhooks w USING lost l WHERE w.created_by_id=l.uid AND w.project_id=l.project_id")
        .bind(roots).bind(users).execute(db).await?;
    Ok(())
}

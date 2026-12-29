//! .81 webhook management. Only the authenticated route chooses the owner.
//! Full target URLs may themselves be secrets. Never return them to a reader,
//! link guest or an unrelated user, and never fetch credentials in list queries.
use crate::object::NamedJson;
use crate::{
    Actor, Application, Problem, Result,
    access::{AccountActor, ProjectId, Subject, Tx},
    config::setting,
    query::Page,
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, RawQuery, State},
    http::StatusCode,
    routing::{get, put},
};
use serde::Deserialize;
use serde_json::Value;
use sqlx::PgConnection;
use url::Url;

mod dispatch;
pub(crate) use dispatch::capture;

const DIRECT: &[&str] = &["task.overdue", "task.reminder.fired", "tasks.overdue"];
const EVENTS: &[&str] = &[
    "project.deleted",
    "project.shared.team",
    "project.shared.user",
    "project.updated",
    "task.assignee.created",
    "task.assignee.deleted",
    "task.attachment.created",
    "task.attachment.deleted",
    "task.comment.created",
    "task.comment.deleted",
    "task.comment.edited",
    "task.created",
    "task.deleted",
    "task.overdue",
    "task.relation.created",
    "task.relation.deleted",
    "task.reminder.fired",
    "task.updated",
    "tasks.overdue",
];

pub(crate) fn enabled() -> bool {
    matches!(
        setting("WEBHOOKS_ENABLED", "true")
            .to_ascii_lowercase()
            .as_str(),
        "true" | "1"
    )
}
pub(crate) fn routes() -> Router<Application> {
    if !enabled() {
        return Router::new();
    }
    Router::new()
        .route(
            "/webhooks/events",
            get(|_: AccountActor| async { Json(EVENTS) }),
        )
        .route(
            "/user/settings/webhooks/events",
            get(|_: Actor| async { Json(DIRECT) }),
        )
        .route("/projects/{project}/webhooks", get(list).post(create))
        .route(
            "/projects/{project}/webhooks/{webhook}",
            put(update).delete(remove),
        )
        .route("/user/settings/webhooks", get(list).post(create))
        .route(
            "/user/settings/webhooks/{webhook}",
            put(update).delete(remove),
        )
        .layer(DefaultBodyLimit::max(16 * 1024))
}

#[derive(Deserialize)]
struct Route {
    project: Option<ProjectId>,
    webhook: Option<i64>,
}

struct Owner {
    project: i64,
    user: i64,
}
impl Route {
    async fn scope(
        &self,
        app: &Application,
        actor: &AccountActor,
        write: bool,
    ) -> Result<(Tx, Owner)> {
        if let Some(p) = self.project {
            if p.0 <= 0 {
                return Err(Problem::denied());
            }
            let tx = if write {
                app.write(actor, p).await?
            } else {
                let (tx, access) = app.snapshot(actor).await?;
                if access.permission(p)? < 1 {
                    return Err(Problem::denied());
                }
                tx
            };
            Ok((
                tx,
                Owner {
                    project: p.0,
                    user: 0,
                },
            ))
        } else {
            // The account routes intentionally have no API-key grants.
            let AccountActor::Human(actor) = actor else {
                return Err(Problem::denied());
            };
            Ok((
                app.0.auth.begin_authorized(&actor.0).await?,
                Owner {
                    project: 0,
                    user: actor.id(),
                },
            ))
        }
    }
    fn id(&self) -> Result<i64> {
        self.webhook.filter(|&i| i > 0).ok_or_else(Problem::invalid)
    }
}

#[derive(Deserialize)]
struct Subscription {
    events: Vec<String>,
}
impl Subscription {
    fn validate(&self, personal: bool) -> Result<()> {
        let allowed = if personal { DIRECT } else { EVENTS };
        if self.events.is_empty()
            || self.events.len() > allowed.len()
            || self
                .events
                .iter()
                .enumerate()
                .any(|(i, e)| !allowed.contains(&e.as_str()) || self.events[..i].contains(e))
        {
            return Err(Problem::invalid());
        }
        Ok(())
    }
}
#[derive(Deserialize)]
struct Target {
    #[serde(flatten)]
    subscription: Subscription,
    #[serde(default)]
    target_url: String,
    #[serde(default)]
    secret: String,
    #[serde(default)]
    basic_auth_user: String,
    #[serde(default)]
    basic_auth_password: String,
}
fn destination(input: &str) -> Result<Url> {
    if input.chars().any(|c| c.is_control() || c.is_whitespace()) || input.contains('\\') {
        return Err(Problem::invalid());
    }
    let url = Url::parse(input).map_err(|_| Problem::invalid())?;
    if !matches!(url.scheme(), "https" | "http")
        || !url.has_host()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(Problem::invalid());
    }
    Ok(url)
}
impl Target {
    fn validate(&self, personal: bool) -> Result<()> {
        self.subscription.validate(personal)?;
        destination(&self.target_url)?;
        if [
            &self.target_url,
            &self.secret,
            &self.basic_auth_user,
            &self.basic_auth_password,
        ]
        .iter()
        .any(|v| v.chars().count() > 255 || v.contains('\0'))
        {
            return Err(Problem::invalid());
        }
        Ok(())
    }
}

const SCOPE: &str = "((w.project_id=$1 OR ($1=0 AND w.project_id IS NULL))
    AND (w.user_id=$2 OR ($2=0 AND w.user_id IS NULL)))";
const SELECT: &str =
    "SELECT jsonb_build_object('id',w.id,'target_url',w.target_url,'events',w.events,
    'project_id',coalesce(w.project_id,0),'user_id',coalesce(w.user_id,0),
    'secret','','basic_auth_user','','basic_auth_password','',
    'created',w.created AT TIME ZONE 'UTC','updated',w.updated AT TIME ZONE 'UTC',
    'created_by',CASE WHEN u.id IS NOT NULL THEN jsonb_build_object(
        'id',u.id,'username',u.username,'name',coalesce(u.name,''),
        'created',u.created AT TIME ZONE 'UTC','updated',u.updated AT TIME ZONE 'UTC') END)
    FROM webhooks w LEFT JOIN users u ON u.id=w.created_by_id WHERE ";
impl Owner {
    async fn one(&self, db: &mut PgConnection, id: i64) -> Result<Json<Value>> {
        let row = sqlx::query_scalar(const_str::concat!(SELECT, SCOPE, " AND w.id=$3"))
            .bind(self.project)
            .bind(self.user)
            .bind(id)
            .fetch_one(db)
            .await?;
        Ok(Json(row))
    }
}
async fn list(
    State(app): State<Application>,
    actor: AccountActor,
    Path(route): Path<Route>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let (mut tx, scope) = route.scope(&app, &actor, false).await?;
    let total = sqlx::query_scalar(const_str::concat!(
        "SELECT count(*) FROM webhooks w WHERE ",
        SCOPE
    ))
    .bind(scope.project)
    .bind(scope.user)
    .fetch_one(&mut *tx)
    .await?;
    let rows = sqlx::query_scalar(const_str::concat!(
        SELECT,
        SCOPE,
        " ORDER BY w.id LIMIT $3 OFFSET $4"
    ))
    .bind(scope.project)
    .bind(scope.user)
    .bind(page.size)
    .bind(page.offset)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(page.response(&app, "PaginatedWebhook", rows, total))
}
async fn create(
    State(app): State<Application>,
    actor: AccountActor,
    Path(route): Path<Route>,
    NamedJson(target): NamedJson<Target>,
) -> Result<(StatusCode, Json<Value>)> {
    let (mut tx, scope) = route.scope(&app, &actor, true).await?;
    target.validate(scope.user > 0)?;
    let id=sqlx::query_scalar("INSERT INTO webhooks(project_id,user_id,target_url,events,secret,basic_auth_user,basic_auth_password,
        created_by_id,created,updated) VALUES($1,$2,$3,to_json($4::text[]),$5,$6,$7,$8,now(),now()) RETURNING id")
        .bind(scope.project).bind(scope.user).bind(target.target_url).bind(target.subscription.events)
        .bind(target.secret).bind(target.basic_auth_user).bind(target.basic_auth_password).bind(actor.id())
        .fetch_one(&mut *tx).await?;
    let result = scope.one(&mut tx, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, result))
}
async fn update(
    State(app): State<Application>,
    actor: AccountActor,
    Path(route): Path<Route>,
    NamedJson(changes): NamedJson<Target>,
) -> Result<Json<Value>> {
    // .81 requires a complete target on PUT, but only the event selection
    // is mutable. Never move an existing secret to a caller-supplied URL.
    changes.validate(route.project.is_none())?;
    let (mut tx, scope) = route.scope(&app, &actor, true).await?;
    let id = route.id()?;
    if sqlx::query(const_str::concat!(
        "UPDATE webhooks w SET events=to_json($4::text[]),updated=now() WHERE ",
        SCOPE,
        " AND w.id=$3"
    ))
    .bind(scope.project)
    .bind(scope.user)
    .bind(id)
    .bind(changes.subscription.events)
    .execute(&mut *tx)
    .await?
    .rows_affected()
        != 1
    {
        return Err(Problem::denied());
    }
    let result = scope.one(&mut tx, id).await?;
    tx.commit().await?;
    Ok(result)
}
async fn remove(
    State(app): State<Application>,
    actor: AccountActor,
    Path(route): Path<Route>,
) -> Result<StatusCode> {
    let (mut tx, scope) = route.scope(&app, &actor, true).await?;
    if sqlx::query(const_str::concat!(
        "DELETE FROM webhooks w WHERE ",
        SCOPE,
        " AND w.id=$3"
    ))
    .bind(scope.project)
    .bind(scope.user)
    .bind(route.id()?)
    .execute(&mut *tx)
    .await?
    .rows_affected()
        != 1
    {
        return Err(Problem::denied());
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_user_events() {
        for e in EVENTS {
            let change = Subscription {
                events: vec![e.to_string()],
            };
            assert!(change.validate(false).is_ok());
            assert_eq!(change.validate(true).is_ok(), DIRECT.contains(e));
        }
    }
    #[test]
    fn update_requires_a_valid_target() {
        for target in [None, Some(""), Some("not a URL"), Some("https://a@b")] {
            let mut input = serde_json::json!({"events":["task.created"]});
            if let Some(value) = target {
                input["target_url"] = value.into();
            }
            let change: Target = serde_json::from_value(input).unwrap();
            assert!(change.validate(false).is_err());
        }
    }

    #[test]
    fn constrained_url() {
        for bad in [
            "https://a@b",
            "https://a:pass@b",
            "file:///tmp/x",
            "https://a#b",
            "https://a\n",
        ] {
            assert!(destination(bad).is_err());
        }
    }
}

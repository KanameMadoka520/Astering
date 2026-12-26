//! .81 instance administration. Authorization must precede URL/body validation
//! on every route, including the read-only, empty and invalid body cases.
use crate::{Application, Problem, Result, query::Page};
use astering_identity::admin::{Administrator, Create, Event, Operation, UserChange};
use axum::{
    Json, Router,
    extract::{FromRequestParts, Path, Query, RawQuery, State},
    http::{StatusCode, request::Parts},
    routing::{delete, get, patch, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgConnection;

mod projects;
mod users;

pub fn routes() -> Router<Application> {
    Router::new()
        .route("/admin/overview", get(overview))
        .route("/admin/projects", get(projects::list))
        .route("/admin/projects/{id}/owner", patch(projects::transfer))
        .route("/admin/users", get(users::list).post(users::create))
        .route("/admin/users/{id}", delete(users::remove))
        .route("/admin/users/{id}/admin", patch(users::admin))
        .route("/admin/users/{id}/status", patch(users::status))
        .route("/admin/users/{id}/password", patch(users::password))
        .route(
            "/admin/users/{id}/password-reset-email",
            post(users::reset_mail),
        )
}

struct Panel(Administrator);
impl FromRequestParts<Application> for Panel {
    type Rejection = Problem;
    async fn from_request_parts(parts: &mut Parts, app: &Application) -> Result<Self> {
        Ok(Self(app.0.auth.administrator(&parts.headers).await?))
    }
}

async fn overview(Panel(actor): Panel, State(app): State<Application>) -> Result<Json<Value>> {
    let mut op = actor.begin(&[]).await?;
    let mut counts: Value = sqlx::query_scalar(include_str!("admin/overview.sql"))
        .fetch_one(op.connection())
        .await?;
    counts["license"] = json!(op.license()?);
    op.finish(None).await?;
    Ok(app.envelope("Overview", counts))
}

fn page(q: Option<&str>, app: &Application) -> Result<Page> {
    let page = Page::parse(q, app.0.page_max)?;
    if page.get("q").len() > 4096
        || page.params.iter().any(|(name, values)| {
            values.len() > 1 && !matches!(name.as_str(), "sort_by" | "order_by")
        })
    {
        return Err(Problem::invalid());
    }
    Ok(page)
}

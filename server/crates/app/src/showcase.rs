//! .81 personal showcase. Publication is an explicit, separate copy of the
//! disclosure rules. Only a fresh projection, never the draft, goes public.
mod input;
use input::Form;
mod schedule;
mod store;

use crate::{Actor, Application, Problem, Result};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;
pub(crate) use store::Store;

const MISSING: Problem =
    Problem::Request(StatusCode::NOT_FOUND, 0, "The public page was not found.");
const UNAVAILABLE: Problem = Problem::Request(
    StatusCode::SERVICE_UNAVAILABLE,
    0,
    "The public schedule is temporarily unavailable.",
);
const INVALID: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    0,
    "Check the page address, time window and content length.",
);
const OCCUPIED: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    0,
    "This page address is already in use.",
);
const DENIED: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    0,
    "A selected project no longer exists or is no longer accessible. Review your public page settings.",
);
const TOO_MANY: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    0,
    "Too many scheduled tasks. Reduce the number of projects or days.",
);
const ZERO: &str = "0001-01-01T00:00:00Z";

pub(crate) fn routes() -> Router<Application> {
    Router::new()
        .route("/public/{slug}", get(public))
        .route("/showcase/settings", get(settings).post(save))
        .route("/showcase/preview", post(preview))
        .route("/showcase/publish", post(publish))
        .route("/showcase/unpublish", post(unpublish))
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
}

#[derive(Clone, Copy, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Hidden,
    Busy,
    Titles,
}

#[derive(Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ProjectRule {
    id: i64,
    alias: String,
    mode: Mode,
}

#[derive(Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct TaskRule {
    id: i64,
    alias: String,
    hidden: bool,
}

#[derive(Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    custom_layout: bool,
    slug: String,
    title: String,
    intro: String,
    content: String,
    format: String,
    days: u8,
    start_hour: u8,
    end_hour: u8,
    weekdays: Option<Vec<u8>>,
    #[serde(default, deserialize_with = "crate::object::optional_array")]
    projects: Option<Vec<ProjectRule>>,
    #[serde(default, deserialize_with = "crate::object::optional_array")]
    tasks: Option<Vec<TaskRule>>,
}

fn slug_valid(slug: &str) -> bool {
    (3..=48).contains(&slug.len())
        && !slug.starts_with('-')
        && slug
            .bytes()
            .all(|c| c.is_ascii_digit() || c.is_ascii_lowercase() || c == b'-')
}

impl Draft {
    fn validate(&self) -> Result<()> {
        if !slug_valid(&self.slug)
            || !(1..=31).contains(&self.days)
            || self.end_hour > 24
            || self.start_hour >= self.end_hour
            || self.content.len() > 80_000
            || self.title.chars().count() > 100
            || self.intro.chars().count() > 500
            || !matches!(self.format.as_str(), "markdown" | "html")
            || self.weekdays.as_ref().is_some_and(|items| items.len() > 7)
            || self.weekdays.iter().flatten().any(|d| *d > 6)
            || self.projects.as_ref().is_some_and(|items| items.len() > 20)
            || self.tasks.as_ref().is_some_and(|items| items.len() > 500)
        {
            return Err(INVALID);
        }
        let mut ids = BTreeSet::new();
        if self
            .projects
            .iter()
            .flatten()
            .any(|p| p.id < 1 || !ids.insert(p.id) || p.alias.chars().count() > 100)
            || self
                .tasks
                .iter()
                .flatten()
                .any(|t| t.id < 0 || t.alias.chars().count() > 200)
        {
            return Err(INVALID);
        }
        Ok(())
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Document {
    draft: Draft,
    published: Option<Draft>,
    #[serde(deserialize_with = "publication_time")]
    published_at: String,
}

fn publication_time<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> std::result::Result<String, D::Error> {
    chrono::DateTime::<chrono::FixedOffset>::deserialize(input).map(crate::query::snapshot_instant)
}

impl Default for Document {
    fn default() -> Self {
        Self {
            draft: Draft {
                slug: String::new(),
                title: String::new(),
                intro: String::new(),
                content: String::new(),
                format: "markdown".into(),
                custom_layout: false,
                days: 7,
                start_hour: 9,
                end_hour: 21,
                weekdays: Some(vec![1, 2, 3, 4, 5]),
                projects: Some(vec![]),
                tasks: Some(vec![]),
            },
            published: None,
            published_at: ZERO.into(),
        }
    }
}

fn envelope(app: &Application, name: &str, value: impl Serialize) -> Result<Json<Value>> {
    Ok(app.envelope(name, serde_json::to_value(value).map_err(|_| UNAVAILABLE)?))
}

async fn settings(State(app): State<Application>, actor: Actor) -> Result<Json<Value>> {
    let document = app
        .0
        .showcase
        .load()
        .await?
        .get(&actor.id())
        .cloned()
        .unwrap_or_default();
    envelope(&app, "State", document)
}

async fn preview(
    State(app): State<Application>,
    actor: Actor,
    headers: HeaderMap,
    Form(draft): Form,
) -> Result<Json<Value>> {
    let result = schedule::project(&app, actor.id(), &draft, &headers, true).await?;
    envelope(&app, "Preview", result)
}

enum Change {
    Save(Draft),
    Publish(Draft),
    Unpublish,
}

async fn save(
    State(app): State<Application>,
    actor: Actor,
    Form(draft): Form,
) -> Result<Json<Value>> {
    draft.validate()?;
    change(app, actor, Change::Save(draft)).await
}

async fn publish(
    State(app): State<Application>,
    actor: Actor,
    headers: HeaderMap,
    Form(draft): Form,
) -> Result<Json<Value>> {
    // Match .81 by checking the live projection before publishing. Revoked
    // projects are never served, including when revoked after this check.
    schedule::project(&app, actor.id(), &draft, &headers, false).await?;
    change(app, actor, Change::Publish(draft)).await
}

async fn unpublish(State(app): State<Application>, actor: Actor) -> Result<Json<Value>> {
    change(app, actor, Change::Unpublish).await
}

async fn change(app: Application, actor: Actor, action: Change) -> Result<Json<Value>> {
    // Preserve the Go CLI's lock order. No connection is held waiting for
    // its advisory file lock. A disconnect cannot release the account gate
    // midway through a blocking rename.
    let lease = app.0.showcase.lease().await?;
    let state = app.0.in_flight.clone().spawn(async move {
        let tx = app.0.auth.begin_authorized(&actor.0).await?;
        let state = tokio::task::spawn_blocking(move || lease.apply(actor.id(), action))
            .await
            .map_err(|_| UNAVAILABLE)??;
        tx.commit().await?;
        envelope(&app, "State", state)
    });
    state.await.map_err(|_| UNAVAILABLE)?
}

async fn public(
    State(app): State<Application>,
    Path(slug): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>> {
    if slug.chars().count() > 48 {
        return Err(Problem::invalid());
    }
    if !slug_valid(&slug) {
        return Err(MISSING);
    }
    let states = app.0.showcase.load().await?;
    let mut matching = states.iter().filter_map(|(id, doc)| {
        doc.published
            .as_ref()
            .filter(|p| p.slug == slug)
            .map(|p| (*id, &doc.published_at, p))
    });
    let (owner, published_at, draft) = matching.next().ok_or(MISSING)?;
    if matching.next().is_some() || owner <= 0 {
        return Err(UNAVAILABLE);
    }
    let mut page = schedule::project(&app, owner, draft, &headers, false)
        .await
        .map_err(|_| UNAVAILABLE)?
        .page;
    // A concurrent unpublish or rule change beats this in-flight response.
    let latest = app.0.showcase.load().await?;
    let current = latest.get(&owner).ok_or(MISSING)?;
    if current.published_at != *published_at || current.published.as_ref() != Some(draft) {
        return Err(MISSING);
    }
    page.published_at = published_at.to_owned();
    envelope(&app, "Page", page)
}

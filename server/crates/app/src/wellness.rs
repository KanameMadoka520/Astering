//! Account-only meal and hydration journal. A directional grant is scoped to
//! these entries. Project access, team roles and site administration never
//! give access to a journal or to another person's model settings.
pub(crate) mod agent;
mod comments;
mod entries;
mod follow;
pub(crate) use follow::Runs;
mod gallery;
mod photos;
mod receipts;
pub(crate) mod reviews;
mod settings;
pub(crate) mod sleep;
pub(crate) mod sleep_agent;
mod views;

use crate::{Actor, Application, Problem, Result, object::NamedJson};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::StatusCode,
    routing::{delete, get, post, put},
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction};

const MISSING: Problem = Problem::Request(StatusCode::NOT_FOUND, 0, "wellness_not_found");
const BAD_PHOTO: Problem = Problem::Request(
    StatusCode::UNPROCESSABLE_ENTITY,
    0,
    "wellness_invalid_photo",
);
const ACTIVE: &str = "u.status=0 AND COALESCE(u.bot_owner_id,0)=0
    AND NULLIF(u.deletion_scheduled_at,TIMESTAMP '0001-01-01') IS NULL";

pub(crate) fn routes() -> Router<Application> {
    // Older clients send base64 in JSON. Give only these two legacy writes
    // room for the wire encoding. New clients send the file as binary.
    let image = DefaultBodyLimit::max(41 * 1024 * 1024);
    let binary =
        DefaultBodyLimit::max(astering_conversations::camera::MAX_CAMERA_BYTES + 128 * 1024);
    Router::new()
        .route("/media/convert-photo", post(photos::convert).layer(binary))
        .route(
            "/wellness/photo-uploads",
            post(gallery::upload).layer(binary),
        )
        .route("/wellness/photo-uploads/{id}", delete(gallery::discard))
        .route(
            "/wellness/photo-entries",
            post(entries::create_photo).layer(binary),
        )
        .route(
            "/wellness/photo-entries/{id}",
            put(entries::update_photo).layer(binary),
        )
        .route("/wellness/sleep", get(sleep::page).post(sleep::create))
        .route(
            "/wellness/sleep/{id}",
            put(sleep::update).delete(sleep::remove),
        )
        .route(
            "/wellness/reviews",
            get(reviews::list).post(reviews::generate),
        )
        .route("/wellness/reviews/preview", get(reviews::preview))
        .route(
            "/wellness/reviews/{id}",
            get(reviews::read).delete(reviews::remove),
        )
        .route(
            "/wellness/settings",
            get(settings::read).put(settings::save),
        )
        .route("/wellness/people", post(settings::lookup))
        .route(
            "/wellness/shares/{id}",
            put(settings::grant).delete(settings::revoke),
        )
        .route("/wellness/summary", get(views::summary))
        .route(
            "/wellness/entries",
            get(views::page).post(entries::create).layer(image),
        )
        .route(
            "/wellness/entries/{id}",
            put(entries::update).delete(entries::remove).layer(image),
        )
        .route("/wellness/entries/{id}/photo", get(photos::read))
        .route(
            "/wellness/entries/{id}/comments",
            get(comments::page).post(comments::post_text),
        )
        .route("/wellness/entries/{id}/analyze", post(comments::analyze))
        .route("/wellness/comments", get(comments::mine))
        .route("/wellness/comments/{id}", delete(comments::remove))
}

async fn begin(app: &Application, actor: &Actor) -> Result<Transaction<'static, Postgres>> {
    if actor.0.is_automation() {
        return Err(Problem::denied());
    }
    Ok(app.0.auth.begin_authorized(&actor.0).await?)
}

fn text(input: &str, max: usize) -> Result<&str> {
    let value = input.trim();
    if value.chars().count() > max || value.contains('\0') {
        return Err(Problem::invalid());
    }
    Ok(value)
}

fn client_id(id: &str) -> Result<String> {
    uuid::Uuid::parse_str(id)
        .ok()
        .filter(|v| !v.is_nil())
        .map(|v| v.to_string())
        .ok_or_else(Problem::invalid)
}

fn models(app: &Application, actor: &Actor) -> astering_conversations::ModelSession {
    app.0
        .conversations
        .model_session(app.0.auth.clone(), actor.0.clone())
}

/// Caller must stay in the same short transaction. A grant cannot disappear
/// between a permission check and reading a photo or appending a comment.
async fn access(db: &mut PgConnection, actor: i64, id: i64, analysis: bool) -> Result<(i64, i64)> {
    let (owner, revision) = sqlx::query_as::<_, (i64, i64)>(const_str::concat!(
        "SELECT e.owner_id,e.revision FROM astering_wellness_entries e
          JOIN users u ON u.id=e.owner_id WHERE e.id=$1 AND ",
        ACTIVE,
        " FOR SHARE OF e,u"
    ))
    .bind(id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or(MISSING)?;
    if actor != owner {
        let allowed = sqlx::query_scalar::<_, bool>(
            "SELECT allow_analysis FROM astering_wellness_shares
             WHERE owner_id=$1 AND viewer_id=$2 FOR SHARE",
        )
        .bind(owner)
        .bind(actor)
        .fetch_optional(&mut *db)
        .await?
        .ok_or(MISSING)?;
        if analysis && !allowed {
            return Err(Problem::denied());
        }
    }
    Ok((owner, revision))
}

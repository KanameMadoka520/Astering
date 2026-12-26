//! Personal speech and note organization. No note source, audio, transcript,
//! credential or model response may enter diagnostic or tracing fields.
mod organization;
mod process;
use crate::{Actor, Application, Problem, Result, notes, query::stamp};
use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, Path, State},
    http::StatusCode,
    routing::{get, post},
};
use chrono::NaiveDateTime;
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;

pub(crate) fn routes() -> Router<Application> {
    Router::new()
        .route(
            "/notes/{id}/organization",
            get(organization::read).post(organization::start),
        )
        .route(
            "/notes/{id}/organization/{job_id}/control",
            post(organization::control),
        )
        .route(
            "/notes/{id}/organization/{job_id}/apply",
            post(organization::apply),
        )
        .layer(Extension(organization::Jobs::default()))
        .layer(DefaultBodyLimit::max(16 * 1024))
}

#[cfg(test)]
mod tests;

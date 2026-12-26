//! Personal speech and note organization. No note source, audio, transcript,
//! credential or model response may enter diagnostic or tracing fields.
mod audio;
mod local;
mod navigation;
mod organization;
mod process;
mod socket;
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
        .merge(
            Router::new()
                .route("/notes/live", get(socket::open))
                .route("/ai/speech/live", get(socket::open))
                .layer(Extension(socket::Slots::default()))
                .merge(navigation::routes())
                .layer(Extension(navigation::Capacity::default())),
        )
        .route("/notes/live-connections", get(audio::connections))
        .route(
            "/ai/cleanup",
            post(audio::cleanup).layer(DefaultBodyLimit::max(128 * 1024)),
        )
        .route(
            "/ai/transcribe",
            post(audio::transcribe).layer(DefaultBodyLimit::max(24 * 1024 * 1024)),
        )
}

#[cfg(test)]
pub(crate) mod tests;

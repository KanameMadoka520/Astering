//! Personal speech and note organization. No note source, audio, transcript,
//! credential or model response may enter diagnostic or tracing fields.
mod audio;
mod local;
mod navigation;
pub(crate) use navigation::navigation_schema;
mod organization;
mod process;
mod socket;
use crate::{Actor, Application, Problem, Result, notes, query::stamp};
use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode, header},
    response::IntoResponse,
    routing::{get, post},
};
use chrono::NaiveDateTime;
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;

// The .81 directories have strict field sets. New clients explicitly ask
// for a binding when they can round-trip it at the start of a recording.
const SPEECH_BINDING: &str = "x-astering-speech-binding";

fn wants_binding(headers: &HeaderMap) -> bool {
    let mut values = headers.get_all(SPEECH_BINDING).iter();
    values.next().is_some_and(|v| v == "1") && values.next().is_none()
}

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

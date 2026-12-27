//! Public diagnostics are opt-in. Observations must never parse a bearer,
//! request body, query string or a third-party tracing field.
mod metrics;
mod output;
mod record;
pub(crate) mod reports;

use crate::{Application, Config, config::setting};
use axum::{
    extract::{MatchedPath, Request, State},
    middleware::Next,
    response::Response,
};
use output::Channel;
use record::{Line, Numbers};
use std::time::Instant;
use tracing::{Event, Metadata, Subscriber};
use tracing_subscriber::{Layer, layer::Context, prelude::*};

pub(crate) use metrics::{Metrics, routes};
pub use output::Logs;
type ConfigResult<T> = std::result::Result<T, &'static str>;

fn flag(key: &str, default: bool) -> ConfigResult<bool> {
    match setting(key, if default { "true" } else { "false" })
        .to_ascii_lowercase()
        .as_str()
    {
        "1" | "true" => Ok(true),
        "0" | "false" => Ok(false),
        _ => Err("Expected true or false for log.enabled, metrics.enabled or metrics.pprof."),
    }
}

impl Config {
    pub fn init_logging(cli: bool) -> ConfigResult<Logs> {
        let guard = output::install(cli)?;
        // No log::Log bridge. In particular, do not forward dependency
        // messages that may contain SQL values, remote responses or URLs.
        tracing::subscriber::set_global_default(tracing_subscriber::registry().with(SafeEvents))
            .map_err(|_| "Cannot install private log subscriber.")?;
        Ok(guard)
    }
}

struct SafeEvents;
fn channel(target: &str) -> Option<Channel> {
    if target == "sqlx::query" {
        return Some(Channel::Database);
    }
    if target.starts_with("astering::system::mail")
        || target.starts_with("astering::notifications::mail")
    {
        return Some(Channel::Mail);
    }
    if [
        "astering::notifications",
        "astering::realtime",
        "astering::webhooks",
        "astering::bark",
    ]
    .iter()
    .any(|prefix| target.starts_with(prefix))
    {
        return Some(Channel::Events);
    }
    if matches!(
        target.split("::").next(),
        Some(
            "astering"
                | "astering_identity"
                | "astering_conversations"
                | "astering_agent_runtime"
                | "astering_project_core"
        )
    ) {
        return Some(Channel::Standard);
    }
    None
}

impl<S: Subscriber> Layer<S> for SafeEvents {
    fn enabled(&self, meta: &Metadata<'_>, _: Context<'_, S>) -> bool {
        // sqlx checks a tracing HINT before emitting the event.
        !meta.is_span() && channel(meta.target()).is_some_and(|c| c.enabled(*meta.level()))
    }
    fn on_event(&self, event: &Event<'_>, _: Context<'_, S>) {
        let Some(ch) = channel(event.metadata().target()) else {
            return;
        };
        let mut numbers = Numbers::default();
        if matches!(ch, Channel::Database) {
            event.record(&mut numbers);
        }
        ch.send(Line::internal(ch, event.metadata(), numbers));
    }
}

pub(crate) async fn handle(State(app): State<Application>, req: Request, next: Next) -> Response {
    let reports = &app.0.reports;
    let announce = reports.browser_enabled()
        && req.method() == axum::http::Method::GET
        && req.uri().path() == "/api/v2/user";
    let start =
        (reports.server_enabled() || Channel::Http.enabled(tracing::Level::ERROR)).then(|| {
            (
                Instant::now(),
                req.method().clone(),
                req.extensions().get::<MatchedPath>().cloned(),
            )
        });
    let mut response = if let Some(metrics) = app.0.metrics.as_ref() {
        let (response, id) =
            astering_identity::observe_request(crate::listener::dispatch(req, next)).await;
        metrics.record(response.status(), id);
        response
    } else {
        crate::listener::dispatch(req, next).await
    };
    if announce && response.status().is_success() {
        response.headers_mut().insert(
            "x-astering-report-errors",
            axum::http::HeaderValue::from_static("1"),
        );
    }
    if let Some((at, method, route)) = start {
        reports.server(&method, route.clone(), response.status());
        if Channel::Http.enabled(Line::http_level(response.status())) {
            Channel::Http.send(Line::http(&method, route, response.status(), at.elapsed()));
        }
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_approved_sources_are_routed() {
        assert!(channel("sqlx::postgres::notice").is_none());
        assert!(channel("sqlx::pool").is_none());
        assert!(channel("reqwest").is_none());
        assert!(channel("astering_other").is_none());
        assert!(matches!(channel("sqlx::query"), Some(Channel::Database)));
        assert!(matches!(
            channel("astering::system::mail::delivery"),
            Some(Channel::Mail)
        ));
        assert!(matches!(
            channel("astering::notifications::mail"),
            Some(Channel::Mail)
        ));
        assert!(matches!(
            channel("astering::realtime"),
            Some(Channel::Events)
        ));
    }
}

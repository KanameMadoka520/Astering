//! Optional error envelopes. A string supplied by a user, an upstream or an
//! exception must never be treated as an event field. Browser DSNs stay here.
#[cfg(test)]
mod tests;
use crate::object::NamedJson;
mod transport;

use super::{ConfigResult, record::method_name};
use crate::{Actor, Application, config::setting};
use axum::{
    Router,
    extract::{DefaultBodyLimit, MatchedPath, State},
    http::{Method, StatusCode},
    routing::post,
};
use serde::Deserialize;
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, oneshot};
use transport::Destination;

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Script,
    Type,
    Range,
    Reference,
    Syntax,
    Rejection,
}

impl Kind {
    fn label(self) -> &'static str {
        match self {
            Self::Script => "ScriptError",
            Self::Type => "TypeError",
            Self::Range => "RangeError",
            Self::Reference => "ReferenceError",
            Self::Syntax => "SyntaxError",
            Self::Rejection => "UnhandledRejection",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Report {
    kind: Kind,
}

struct Incident {
    at: chrono::DateTime<chrono::Utc>,
    origin: Origin,
}

enum Origin {
    Server(&'static str, Option<MatchedPath>, StatusCode),
    Browser(Kind),
}

impl Origin {
    fn summary(&self) -> String {
        match self {
            Self::Server(method, route, code) => format!(
                "HTTP {} {} {}",
                code.as_u16(),
                method,
                route.as_ref().map_or("unmatched", MatchedPath::as_str)
            ),
            Self::Browser(kind) => format!("Web {}", kind.label()),
        }
    }
}

enum Item {
    Event(Incident),
    Flush(oneshot::Sender<()>),
}

pub(crate) struct Reports {
    server: Option<mpsc::Sender<Item>>,
    browser: Option<mpsc::Sender<Item>>,
}

fn config() -> ConfigResult<[Option<Destination>; 2]> {
    fn read(key: &str, dsn: &str, reason: &'static str) -> ConfigResult<Option<Destination>> {
        match setting(key, "false").to_ascii_lowercase().as_str() {
            "1" | "true" => Destination::parse(&zeroize::Zeroizing::new(setting(dsn, "")))
                .map(Some)
                .ok_or(reason),
            "0" | "false" => Ok(None),
            _ => Err(reason),
        }
    }
    Ok([
        read(
            "SENTRY_ENABLED",
            "SENTRY_DSN",
            "Check sentry.enabled and sentry.dsn. A public HTTPS project DSN is required.",
        )?,
        read(
            "SENTRY_FRONTENDENABLED",
            "SENTRY_FRONTENDDSN",
            "Check sentry.frontendenabled and sentry.frontenddsn. A public HTTPS project DSN is required.",
        )?,
    ])
}

pub(crate) fn check() -> ConfigResult<()> {
    config().map(drop)
}

impl Reports {
    pub(crate) fn load(serve: bool) -> ConfigResult<Self> {
        let [server, browser] = if serve { config()? } else { [None, None] };
        Ok(Self {
            server: server.map(start),
            browser: browser.map(start),
        })
    }

    pub(super) fn server_enabled(&self) -> bool {
        self.server.is_some()
    }
    pub(super) fn browser_enabled(&self) -> bool {
        self.browser.is_some()
    }

    pub(super) fn server(&self, method: &Method, route: Option<MatchedPath>, code: StatusCode) {
        if code.is_server_error()
            && let Some(tx) = &self.server
        {
            enqueue(tx, Origin::Server(method_name(method), route, code));
        }
    }

    pub(crate) async fn drain(&self) {
        async fn barrier(tx: &Option<mpsc::Sender<Item>>) {
            if let Some(tx) = tx {
                let (done, wait) = oneshot::channel();
                if tx.send(Item::Flush(done)).await.is_ok() {
                    let _ = wait.await;
                }
            }
        }
        let _ = tokio::time::timeout(Duration::from_secs(2), async {
            tokio::join!(barrier(&self.server), barrier(&self.browser));
        })
        .await;
    }
}

pub(crate) fn routes(app: &Application) -> Router<Application> {
    if !app.0.reports.browser_enabled() {
        return Router::new();
    }
    Router::new().route(
        "/diagnostics/browser",
        post(browser).layer(DefaultBodyLimit::max(96)),
    )
}

async fn browser(
    State(app): State<Application>,
    _: Actor,
    NamedJson(body): NamedJson<Report>,
) -> StatusCode {
    if let Some(tx) = &app.0.reports.browser {
        enqueue(tx, Origin::Browser(body.kind));
    }
    StatusCode::NO_CONTENT
}

fn enqueue(tx: &mpsc::Sender<Item>, origin: Origin) {
    // No HTTP request may wait on a remote error collector.
    let _ = tx.try_send(Item::Event(Incident {
        at: chrono::Utc::now(),
        origin,
    }));
}

fn start(dest: Destination) -> mpsc::Sender<Item> {
    let (tx, mut rx) = mpsc::channel(24);
    tokio::spawn(async move {
        let mut next = Instant::now();
        let mut last = None;
        while let Some(item) = rx.recv().await {
            let report = match item {
                Item::Event(i) => i,
                Item::Flush(done) => {
                    let _ = done.send(());
                    continue;
                }
            };
            let now = Instant::now();
            let summary = report.origin.summary();
            if now < next
                || last
                    .as_ref()
                    .is_some_and(|(key, until)| key == &summary && now < *until)
            {
                continue;
            }
            last = Some((summary, now + Duration::from_secs(15)));
            let result = tokio::time::timeout(crate::config::outgoing(4), dest.send(&report)).await;
            let wait = result.ok().flatten().unwrap_or(Duration::from_secs(30));
            next = Instant::now() + wait.max(Duration::from_millis(500));
        }
    });
    tx
}

//! Apply IP extraction once at the outer HTTP boundary. Synthetic requests
//! inside the v1 adapter do not spend a second allowance, and neither SSE
//! chunks nor socket frames revisit the router.
use crate::Application;
use astering_identity::throttle::{Denial, Kind, Receipt, client_ip};
use axum::{
    extract::{ConnectInfo, FromRequestParts, Request, State},
    http::{HeaderMap, StatusCode, header, request::Parts},
    middleware::Next,
    response::Response,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use std::net::{Ipv4Addr, SocketAddr};
use zeroize::Zeroizing;
mod settings;
mod source;
pub(crate) use settings::Settings;

pub(crate) struct Policy {
    proxy: source::Source,
    enabled: bool,
    users: bool,
}

fn basic_trial(headers: &HeaderMap) -> bool {
    let Some((scheme, value)) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split_once(' '))
    else {
        return false;
    };
    if !scheme.eq_ignore_ascii_case("Basic") || value.len() > 2048 {
        return false;
    }
    STANDARD
        .decode(value)
        .map(Zeroizing::new)
        .is_ok_and(|bytes| bytes.contains(&b':'))
}

fn api_path(path: &str) -> Option<&str> {
    path.strip_prefix("/api/v2/")
        .or_else(|| path.strip_prefix("/api/v1/"))
}

pub(crate) async fn handle(
    State(app): State<Application>,
    mut req: Request,
    next: Next,
) -> Result<Response, Denial> {
    let policy = &app.0.traffic;
    policy.proxy.normalize(&mut req);
    let ip = client_ip(&req);
    let path = req.uri().path();
    let relative = api_path(path);
    let identity = &app.0.auth;
    let global = if policy.enabled && relative.is_some() {
        let actor = if policy.users && req.headers().contains_key(header::AUTHORIZATION) {
            identity.rate_actor(req.headers()).await
        } else {
            None
        };
        let scope = actor.map_or(Kind::GlobalIp, Kind::GlobalUser);
        Some(identity.admit(scope, ip).await?)
    } else {
        None
    };
    // Gate upgrades before the first (anonymous) frame. Live speech has
    // separate pending and account credits in the extractor below.
    let handshake = if relative == Some("ws") {
        Some(identity.admit(Kind::Credentials, ip).await?)
    } else {
        None
    };
    // CalDAV authenticates and releases its own reservation before reading a
    // potentially slow calendar body. The Atom handler is a short query.
    let trial = if matches!(
        path,
        "/feeds/notifications.atom" | "/api/v2/notifications.atom"
    ) && basic_trial(req.headers())
    {
        Some(identity.admit(Kind::Basic, ip).await?)
    } else {
        None
    };
    let mut response = next.run(req).await;
    if let Some(trial) = trial
        && response.status() != StatusCode::UNAUTHORIZED
    {
        trial.refund().await?;
    }
    // Preserve more specific headers, especially when an inner limit failed.
    if !response.headers().contains_key("x-ratelimit-limit")
        && let Some(receipt) = handshake.or(global)
    {
        receipt.status().annotate(&mut response);
    }
    Ok(response)
}

/// Extract before upgrading. Failed authentication or refusal to send a
/// first frame must never replenish the anonymous handshake budget.
pub(crate) struct PendingSpeech(pub(crate) Receipt);
impl FromRequestParts<Application> for PendingSpeech {
    type Rejection = Denial;
    async fn from_request_parts(
        parts: &mut Parts,
        app: &Application,
    ) -> Result<Self, Self::Rejection> {
        let ip = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map_or_else(
                || Ipv4Addr::UNSPECIFIED.into(),
                |peer| peer.0.ip().to_canonical(),
            );
        app.0.auth.admit(Kind::PendingSpeech, ip).await.map(Self)
    }
}

#[cfg(test)]
mod tests;

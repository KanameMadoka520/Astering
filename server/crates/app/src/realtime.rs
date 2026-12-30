//! .81 clients authenticate in the first frame and renew on the same live
//! session. The hub stores neither JWTs nor profile information.
mod hub;
mod socket;
pub(crate) use hub::Hub;

use crate::{Application, Principal, Problem, Result};
use astering_identity::throttle::Kind;
use axum::{
    Router,
    extract::{ConnectInfo, OriginalUri, State, WebSocketUpgrade},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use serde_json::{Value, json};
use std::{net::SocketAddr, sync::Arc};

#[derive(Clone)]
enum Signal {
    Session,
    Notification(i64),
    Connections,
    Preferences,
    ModelPreferences,
    ProjectAccess,
    Notes,
    NoteMembers,
    Timer(&'static str, Arc<Value>),
}

pub(crate) fn routes() -> Router<Application> {
    Router::new().route("/ws", get(upgrade))
}

async fn upgrade(
    State(app): State<Application>,
    headers: HeaderMap,
    OriginalUri(uri): OriginalUri,
    ws: WebSocketUpgrade,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
) -> Result<Response> {
    let site = url::Url::parse(&app.0.public_url)
        .map_err(|_| Problem::denied())?
        .origin()
        .ascii_serialization();
    let mut origins = headers.get_all(header::ORIGIN).iter();
    if uri.query().is_some()
        || origins.next().is_some_and(|o| o != site.as_str())
        || origins.next().is_some()
    {
        return Err(Problem::denied());
    }
    let hub = &app.0.realtime;
    if !hub.ready() {
        return Err(Problem::Request(
            StatusCode::SERVICE_UNAVAILABLE,
            0,
            "Realtime delivery unavailable.",
        ));
    }
    // A listener which has not started yet (e.g. before migration 0004)
    // cannot accept a connection. Retries there spend no anonymous quota.
    let pending = match app.0.auth.admit(Kind::PendingSocket, peer.ip()).await {
        Ok(receipt) => receipt,
        Err(denial) => return Ok(denial.into_response()),
    };
    let status = pending.status();
    let busy = || Problem::Request(StatusCode::TOO_MANY_REQUESTS, 0, "Too many connections.");
    let session = hub
        .capacity
        .clone()
        .try_acquire_owned()
        .map_err(|_| busy())?;
    let handshake = hub
        .connecting
        .clone()
        .try_acquire_owned()
        .map_err(|_| busy())?;
    let in_flight = app.0.in_flight.token();
    let mut response = ws
        .max_message_size(32_768)
        .max_frame_size(32_768)
        .on_upgrade(move |ws| async move {
            let _in_flight = in_flight;
            let _slot = session;
            socket::run(app, ws, handshake, pending).await;
        });
    status.annotate(&mut response);
    Ok(response)
}

impl Application {
    pub(crate) fn timer(&self, uid: i64, name: &'static str, value: Value) {
        if self.0.auth.time_tracking_enabled() {
            self.0
                .realtime
                .notify(uid, Signal::Timer(name, Arc::new(value)));
        }
    }
}

impl Signal {
    fn event(&self) -> Option<&'static str> {
        match self {
            Self::Notification(_) => Some("notification.created"),
            Self::Connections => Some("ai.connections.changed"),
            Self::ProjectAccess => Some("project.access.changed"),
            Self::Notes => Some("notes.changed"),
            Self::NoteMembers => Some("notes.members.changed"),
            Self::Preferences => Some("user.preferences.changed"),
            Self::ModelPreferences => Some("ai.preferences.changed"),
            Self::Timer(name, _) => Some(name),
            Self::Session => None,
        }
    }
    async fn project(&self, app: &Application, p: &Principal) -> Result<Option<Value>> {
        let user = p.user_id.get();
        let mut tx = app.0.auth.begin_authorized(p).await?;
        let data = match self {
            Self::Session => None,
            Self::Connections
            | Self::Notes
            | Self::NoteMembers
            | Self::ProjectAccess
            | Self::Preferences
            | Self::ModelPreferences => Some(json!({"user_id":user})),
            Self::Notification(id) => crate::notifications::for_socket(&mut tx, user, *id).await?,
            Self::Timer(_, value)
                if value["user_id"] == user && app.0.auth.time_tracking_enabled() =>
            {
                Some(value.as_ref().clone())
            }
            Self::Timer(_, _) => None,
        };
        tx.commit().await?;
        Ok(data)
    }
}

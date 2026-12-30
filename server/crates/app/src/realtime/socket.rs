use super::{Application, Principal, Problem, Signal, hub::Membership};
use astering_identity::{AuthError, throttle::Receipt};
use axum::{
    extract::ws::{CloseFrame, Message, WebSocket, close_code},
    http::{HeaderMap, HeaderValue, header},
};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, VecDeque},
    time::Duration,
};
use tokio::{
    sync::OwnedSemaphorePermit,
    time::{self, Instant, timeout},
};

type Closed = (u16, &'static str);
type Outcome<T> = Result<T, Closed>;
const RETRY: Closed = (1013, "");
const REVOKED: Closed = (close_code::POLICY, "session revoked");
const EXPIRED: Closed = (close_code::POLICY, "token expired");
const FINISHED: Closed = (close_code::NORMAL, "");
const WRITE: Duration = Duration::from_secs(10);
const PING: Duration = Duration::from_secs(30);
const PROJECT_ACCESS: &str = "project.access.changed";
const PREFERENCES: [&str; 2] = ["user.preferences.changed", "ai.preferences.changed"];
const NOTES: [&str; 2] = ["notes.changed", "notes.members.changed"];
const EVENTS: [&str; 10] = [
    NOTES[0],
    NOTES[1],
    PREFERENCES[0],
    PREFERENCES[1],
    PROJECT_ACCESS,
    "notification.created",
    "ai.connections.changed",
    "timer.created",
    "timer.updated",
    "timer.deleted",
];

#[derive(Deserialize)]
struct Request {
    action: String,
    #[serde(default)]
    token: String,
    #[serde(default)]
    event: String,
    #[serde(default)]
    initial_events: Vec<String>,
    // Older servers validate initial_events strictly and ignore extra fields.
    #[serde(default)]
    watch_project_access: bool,
    #[serde(default)]
    watch_preferences: bool,
    #[serde(default)]
    watch_notes: bool,
}

// Authenticate before accessing any room. Install all subscriptions in the
// same socket turn as joining it, so a change committed while auth.success
// is in transit cannot arrive before the first subscribe.
fn initial_subscriptions(events: Vec<String>) -> Outcome<BTreeSet<String>> {
    if events.len() > EVENTS.len() || !events.iter().all(|name| EVENTS.contains(&name.as_str())) {
        return Err((close_code::POLICY, "invalid initial subscriptions"));
    }
    Ok(events.into_iter().collect())
}

struct Authenticated {
    user: Principal,
    room: Membership,
    subscriptions: BTreeSet<String>,
    recent: VecDeque<i64>,
}

async fn send(ws: &mut WebSocket, msg: Message) -> Outcome<()> {
    timeout(WRITE, ws.send(msg))
        .await
        .map_err(|_| RETRY)?
        .map_err(|_| FINISHED)
}
async fn reply(ws: &mut WebSocket, value: Value) -> Outcome<()> {
    let text = value.to_string();
    if text.len() > 2 * 1024 * 1024 {
        return Err(RETRY);
    }
    send(ws, Message::Text(text.into())).await
}
fn status(error: Problem) -> Closed {
    match error {
        Problem::Auth(AuthError::TOKEN) => REVOKED,
        _ => RETRY,
    }
}
async fn authenticate(
    app: &Application,
    token: &str,
    prior: Option<&Principal>,
) -> Outcome<Principal> {
    let mut headers = HeaderMap::new();
    let mut value = HeaderValue::try_from(format!("Bearer {token}")).map_err(|_| REVOKED)?;
    value.set_sensitive(true);
    headers.insert(header::AUTHORIZATION, value);
    let next = app
        .0
        .auth
        .authenticate(&headers)
        .await
        .map_err(|err| status(err.into()))?;
    if next.is_automation()
        || prior.is_some_and(|p| p.user_id != next.user_id || p.session_id() != next.session_id())
    {
        return Err(REVOKED);
    }
    if prior.is_some_and(|p| p.expires_at() <= Utc::now().timestamp()) {
        return Err(EXPIRED);
    }
    Ok(next)
}
async fn login(app: &Application, user: Principal) -> Outcome<Authenticated> {
    let room = app.0.realtime.join(user.user_id.get()).ok_or(RETRY)?;
    // Close the revocation race between the database check and registration.
    Signal::Session.project(app, &user).await.map_err(status)?;
    Ok(Authenticated {
        user,
        room,
        subscriptions: BTreeSet::new(),
        recent: VecDeque::new(),
    })
}

impl Authenticated {
    async fn deliver(
        &mut self,
        app: &Application,
        ws: &mut WebSocket,
        signal: Signal,
    ) -> Outcome<()> {
        if signal
            .event()
            .is_some_and(|event| !self.subscriptions.contains(event))
        {
            return Ok(());
        }
        if let Signal::Notification(id) = &signal
            && self.recent.contains(id)
        {
            return Ok(());
        }
        let Some(data) = signal.project(app, &self.user).await.map_err(status)? else {
            return Ok(());
        };
        if self.user.expires_at() <= Utc::now().timestamp() {
            return Err(EXPIRED);
        }
        if !app.0.realtime.ready() {
            return Err(RETRY);
        }
        reply(ws, json!({"event":signal.event(),"data":data})).await?;
        if let Signal::Notification(id) = signal {
            if self.recent.len() >= 64 {
                self.recent.pop_front();
            }
            self.recent.push_back(id);
        }
        Ok(())
    }
}

async fn receive(active: &mut Option<Authenticated>) -> Outcome<Signal> {
    match active {
        Some(auth) => auth
            .room
            .rx
            .as_mut()
            .ok_or(RETRY)?
            .recv()
            .await
            .map_err(|_| RETRY),
        None => std::future::pending().await,
    }
}
async fn session(
    app: &Application,
    ws: &mut WebSocket,
    handshake: OwnedSemaphorePermit,
    reservation: Receipt,
) -> Outcome<()> {
    let mut pending = Some((handshake, reservation));
    let mut active: Option<Authenticated> = None;
    let mut ping = Instant::now() + PING;
    let mut waiting = false;
    let start = Instant::now();
    let mut window = start;
    let mut frames = 0_u16;
    let mut auth_attempts = 0_u16;
    loop {
        let expiry = if let Some(current) = &active {
            let remaining = current
                .user
                .expires_at()
                .saturating_mul(1000)
                .saturating_sub(Utc::now().timestamp_millis());
            if remaining <= 0 {
                return Err(EXPIRED);
            }
            Instant::now() + Duration::from_millis(remaining as u64)
        } else {
            start + Duration::from_secs(30)
        };
        let frame = tokio::select! {
            _=app.0.stopping.cancelled()=>return Err((close_code::RESTART, "")),
            _=time::sleep_until(expiry)=>return Err(if active.is_some(){EXPIRED}else{(close_code::POLICY,"auth timeout")}),
            _=time::sleep_until(ping)=>{
                if waiting{return Err((close_code::POLICY,"pong timeout"))}
                send(ws,Message::Ping(Vec::new().into())).await?;
                ping=Instant::now()+WRITE;
                waiting=true;
                continue;
            }
            result=receive(&mut active)=>{
                let signal=result?;
                if let Some(auth)=active.as_mut(){auth.deliver(app,ws,signal).await?;}
                continue;
            }
            incoming=ws.recv()=>incoming
        };
        let request = match frame {
            Some(Ok(Message::Pong(_))) => {
                if waiting {
                    ping = Instant::now() + PING;
                    waiting = false;
                }
                continue;
            }
            Some(Ok(Message::Ping(_))) => continue,
            Some(Ok(Message::Text(text))) => serde_json::from_slice::<Request>(text.as_bytes()),
            Some(Ok(Message::Binary(data))) => serde_json::from_slice::<Request>(&data),
            _ => return Err(FINISHED),
        };
        if window.elapsed() >= Duration::from_secs(10) {
            window = Instant::now();
            frames = 0;
            auth_attempts = 0;
        }
        frames += 1;
        if frames > 120 {
            return Err((close_code::POLICY, "message rate exceeded"));
        }
        let Ok(request) = request else { continue };
        if request.action == "auth" {
            auth_attempts += 1;
            if auth_attempts > 12 {
                return Err(RETRY);
            }
            let user = authenticate(app, &request.token, active.as_ref().map(|a| &a.user)).await;
            let mut receipt = json!({"action":"auth.success","success":true});
            let result = match user {
                Ok(user) if active.is_none() => {
                    let mut subscriptions = initial_subscriptions(request.initial_events)?;
                    if request.watch_project_access && app.0.realtime.watches_project_access() {
                        subscriptions.insert(PROJECT_ACCESS.to_owned());
                    }
                    if request.watch_preferences {
                        subscriptions.extend(PREFERENCES.map(str::to_owned));
                    }
                    if request.watch_notes {
                        subscriptions.extend(NOTES.map(str::to_owned));
                    }
                    let mut auth = login(app, user).await?;
                    if !subscriptions.is_empty() {
                        receipt["subscribed"] = json!(subscriptions);
                        auth.subscriptions = subscriptions;
                    }
                    let (_permit, reservation) = pending.take().ok_or(RETRY)?;
                    reservation
                        .accept_socket(auth.user.user_id.get())
                        .await
                        .map_err(|_| RETRY)?;
                    active = Some(auth);
                    Ok(())
                }
                Ok(user) => {
                    if let Some(current) = active.as_mut() {
                        current.user = user;
                    }
                    Ok(())
                }
                Err(err) => Err(err),
            };
            if let Err(code) = result {
                if code == REVOKED {
                    reply(ws, json!({"error":"invalid_token"})).await?;
                    return Err(FINISHED);
                }
                return Err(code);
            }
            reply(ws, receipt).await?;
        } else if matches!(request.action.as_str(), "subscribe" | "unsubscribe") {
            let Some(current) = active.as_mut() else {
                reply(ws, json!({"error":"auth_required"})).await?;
                continue;
            };
            if request.action == "unsubscribe" {
                current.subscriptions.remove(&request.event);
            } else if EVENTS.contains(&request.event.as_str()) {
                current.subscriptions.insert(request.event);
            } else {
                reply(ws, json!({"error":"invalid_event","event":request.event})).await?
            }
        }
    }
}

pub(super) async fn run(
    app: Application,
    mut ws: WebSocket,
    handshake: OwnedSemaphorePermit,
    reservation: Receipt,
) {
    if let Err((code, reason)) = session(&app, &mut ws, handshake, reservation).await {
        let _ = timeout(
            Duration::from_secs(2),
            ws.send(Message::Close(Some(CloseFrame {
                code,
                reason: reason.into(),
            }))),
        )
        .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initial_events_require_an_exact_bounded_allowlist() {
        assert!(initial_subscriptions(vec![]).unwrap().is_empty());
        let all: Vec<_> = EVENTS.iter().map(|name| name.to_string()).collect();
        assert_eq!(initial_subscriptions(all).unwrap().len(), EVENTS.len());
        let name = "ai.connections.changed".to_string();
        assert_eq!(
            initial_subscriptions(vec![name.clone(), name.clone()]).unwrap(),
            BTreeSet::from([name.clone()])
        );
        assert!(initial_subscriptions(vec![name.clone(); EVENTS.len() + 1]).is_err());
        for invalid in ["*", "", "notification.created ", "notification.created\n"] {
            assert!(initial_subscriptions(vec![name.clone(), invalid.into()]).is_err());
        }
    }
}

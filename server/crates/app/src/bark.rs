//! Personal Bark push. The queue lives with the encrypted destination.
//! No application or worker log may contain the target, key or payload.
use crate::{Actor, Application, Problem, Result};
use astering_conversations::Error as Store;
use astering_identity::Principal;
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::{DateTime, TimeDelta, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgConnection;
use tokio::runtime::Handle;
use url::Url;
use zeroize::Zeroize;
mod queue;
mod remote;
#[cfg(test)]
mod tests;

pub(crate) fn routes() -> Router<Application> {
    Router::new()
        .route("/user/push/bark", get(status).post(save))
        .route("/user/push/bark/test", post(test))
        .layer(DefaultBodyLimit::max(16 * 1024))
}
fn invalid() -> Problem {
    Problem::Request(
        StatusCode::BAD_REQUEST,
        0,
        "Check your Bark settings and device key.",
    )
}
fn unavailable() -> Problem {
    Problem::Request(
        StatusCode::INTERNAL_SERVER_ERROR,
        0,
        "Could not access personal push settings.",
    )
}

#[derive(Clone, Deserialize, Serialize)]
struct Settings {
    revision: i64,
    enabled: bool,
    server_url: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    device_key: String,
    #[serde(default)]
    has_key: bool,
    scope: String,
    level: String,
    language: String,
    preview: bool,
}
impl Drop for Settings {
    fn drop(&mut self) {
        self.device_key.zeroize()
    }
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            revision: 0,
            enabled: false,
            server_url: "https://api.day.app".into(),
            device_key: String::new(),
            has_key: false,
            scope: "reminders".into(),
            level: "timeSensitive".into(),
            language: "zh-CN".into(),
            preview: false,
        }
    }
}
impl Settings {
    // Bark device URLs sometimes get pasted into the base URL field.
    // Match whole path segments only. A reverse proxy's ordinary prefix
    // may contain some of the same characters as a short device key.
    fn includes_key(&self, key: &str) -> bool {
        !key.is_empty()
            && self.server_url.split('/').skip(3).any(|part| {
                part == key
                    || percent_encoding::percent_decode_str(part)
                        .decode_utf8()
                        .is_ok_and(|s| s.split('/').any(|p| p == key))
            })
    }

    fn endpoint(&self) -> Result<Url> {
        let raw = &self.server_url;
        let u = Url::parse(raw).map_err(|_| invalid())?;
        let path = percent_encoding::percent_decode_str(raw)
            .decode_utf8()
            .map_err(|_| invalid())?;
        if self.includes_key(&self.device_key)
            || raw.len() > 500
            || raw.contains(['?', '#', '\\', '@'])
            || raw.chars().any(|c| c.is_control() || c.is_whitespace())
            || path.contains("..")
            || path.ends_with("/push")
            || u.scheme() != "https"
            || !raw.starts_with("https://")
            || u.host_str().is_none()
            || u.password().is_some()
            || !u.username().is_empty()
            || raw.trim_start_matches("https://").starts_with('/')
            || path.contains(['?', '#', '\\'])
            || path.chars().any(char::is_control)
        {
            return Err(invalid());
        }
        Url::parse(&format!("{raw}/push")).map_err(|_| invalid())
    }
    fn validate(&mut self, old: &Self) -> Result<bool> {
        if old.revision != self.revision {
            return Err(Problem::conflict());
        }
        self.server_url = self.server_url.trim().trim_end_matches('/').to_owned();
        if self.includes_key(&old.device_key) {
            return Err(invalid());
        }
        self.endpoint()?;
        if self.device_key.is_empty() && self.server_url == old.server_url {
            self.device_key = old.device_key.clone()
        }
        if self.device_key.len() > 300
            || self.device_key.contains(['/', '?', '#'])
            || self
                .device_key
                .chars()
                .any(|c| c.is_control() || c.is_whitespace())
            || (self.enabled && self.device_key.is_empty())
            || !matches!(self.scope.as_str(), "reminders" | "all")
            || !matches!(self.level.as_str(), "active" | "timeSensitive" | "passive")
            || !matches!(self.language.as_str(), "zh-CN" | "en")
        {
            return Err(invalid());
        }
        self.has_key = false;
        self.revision = old.revision.checked_add(1).ok_or_else(invalid)?;
        Ok(!self.enabled
            || !old.enabled
            || self.server_url != old.server_url
            || self.device_key != old.device_key)
    }
}
fn zero() -> DateTime<Utc> {
    DateTime::from_timestamp(-62135596800, 0).unwrap()
}
#[derive(Serialize, Deserialize, Clone)]
struct Delivery {
    notification_id: i64,
    status: String,
    attempts: u8,
    updated: DateTime<Utc>,
    #[serde(default = "zero")]
    next: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    error: String,
}
#[derive(Default, Serialize, Deserialize)]
struct Record {
    settings: Settings,
    cursor: i64,
    deliveries: Vec<Delivery>,
}
impl Record {
    fn public(&self) -> Value {
        let mut info = self.settings.clone();
        info.has_key = !info.device_key.is_empty();
        // Do not echo a legacy key-bearing URL. Keep the saved revision
        // and key indicator so the owner can explicitly repair the record.
        let endpoint = if info.includes_key(&info.device_key) {
            info.server_url.zeroize();
            String::new()
        } else {
            format!("{}/push", info.server_url)
        };
        info.device_key.zeroize();
        let recent: Vec<_> = self.deliveries.iter().rev().take(30).collect();
        json!({"settings":info,"endpoint":endpoint,"deliveries":recent})
    }
    fn push(&mut self, item: Delivery) {
        self.deliveries.push(item);
        while self.deliveries.len() > 30 {
            let Some(i) = self.deliveries.iter().position(|v| v.status != "pending") else {
                break;
            };
            self.deliveries.remove(i);
        }
    }
    fn replace(&mut self, uid: i64, mut settings: Settings, db: &mut PgConnection) -> Result<()> {
        if settings.validate(&self.settings)? {
            self.cursor = Handle::current().block_on(
                sqlx::query_scalar(
                    "SELECT coalesce(max(id),0) FROM notifications WHERE notifiable_id=$1",
                )
                .bind(uid)
                .fetch_one(db),
            )?;
            for d in &mut self.deliveries {
                if d.status == "pending" {
                    d.status = "skipped".into();
                    d.next = zero()
                }
            }
        }
        self.settings = settings;
        Ok(())
    }
}
async fn access<T: Send + 'static>(
    app: &Application,
    uid: i64,
    user: Option<Principal>,
    write: bool,
    apply: impl FnOnce(&mut Record, &mut PgConnection) -> Result<T> + Send + 'static,
) -> Result<T> {
    app.0
        .conversations
        .push_record(app.0.auth.clone(), uid, user, write, move |db, bytes| {
            let mut record = match bytes.as_deref() {
                Some(data) => serde_json::from_slice::<Record>(data)?,
                None => Record::default(),
            };
            let value = apply(&mut record, db);
            let write = if value.is_ok() && write {
                let plain = serde_json::to_vec(&record)?;
                if bytes.as_deref() != Some(&plain) {
                    Some(plain)
                } else {
                    None
                }
            } else {
                None
            };
            Ok((value, write))
        })
        .await
        .map_err(|e| match e {
            Store::Forbidden => Problem::denied(),
            Store::Busy => Problem::conflict(),
            _ => unavailable(),
        })?
}
fn reply(app: &Application, status: StatusCode, value: Value) -> Response {
    (
        status,
        [(header::CACHE_CONTROL, "no-store")],
        app.envelope("BarkStatus", value),
    )
        .into_response()
}
async fn status(State(app): State<Application>, actor: Actor) -> Result<Response> {
    let value = access(
        &app,
        actor.id(),
        Some(actor.0),
        false,
        |r, _| Ok(r.public()),
    )
    .await?;
    Ok(reply(&app, StatusCode::OK, value))
}
async fn save(
    State(app): State<Application>,
    actor: Actor,
    Json(mut input): Json<Value>,
) -> Result<Response> {
    let map = input.as_object_mut().ok_or_else(Problem::invalid)?;
    map.remove("$schema");
    if map.keys().any(|key| {
        !matches!(
            key.as_str(),
            "revision"
                | "enabled"
                | "server_url"
                | "device_key"
                | "has_key"
                | "language"
                | "level"
                | "scope"
                | "preview"
        )
    }) {
        return Err(Problem::invalid());
    }
    // .81 decoded an omitted or null request field as its Go zero value.
    // Apply this only to HTTP input, never to the stored record. Explicit
    // enum values are schema-checked before the revision check.
    for (field, allowed) in [
        ("level", &["active", "timeSensitive", "passive"][..]),
        ("scope", &["reminders", "all"][..]),
        ("language", &["zh-CN", "en"][..]),
    ] {
        if let Some(value) = map.get(field).and_then(Value::as_str)
            && !allowed.contains(&value)
        {
            return Err(Problem::invalid());
        }
    }
    map.retain(|_, value| !value.is_null());
    map.entry("revision").or_insert(json!(0));
    for key in ["enabled", "preview"] {
        map.entry(key).or_insert(Value::Bool(false));
    }
    for key in ["server_url", "scope", "level", "language"] {
        map.entry(key)
            .or_insert_with(|| Value::String(String::new()));
    }
    let settings: Settings = serde_json::from_value(input).map_err(|_| Problem::invalid())?;
    if settings.revision < 0
        || settings.device_key.chars().count() > 300
        || settings.server_url.chars().count() > 500
    {
        return Err(Problem::invalid());
    }
    let uid = actor.id();
    let value = access(&app, uid, Some(actor.0), true, move |r, db| {
        r.replace(uid, settings, db)?;
        Ok(r.public())
    })
    .await?;
    Ok(reply(&app, StatusCode::CREATED, value))
}
// A test is for one specific saved destination. Legacy callers supplied no
// precondition. Do not silently downgrade an ambiguous or malformed tag.
fn check_destination(headers: &HeaderMap, revision: i64) -> Result<()> {
    let mut tags = headers.get_all(header::IF_MATCH).iter();
    let Some(tag) = tags.next() else {
        return Ok(());
    };
    if tags.next().is_some() || tag.as_bytes() != format!("\"{revision}\"").as_bytes() {
        return Err(Problem::Request(
            StatusCode::PRECONDITION_FAILED,
            0,
            "Check the current Bark settings before testing.",
        ));
    }
    Ok(())
}
async fn test(
    State(app): State<Application>,
    actor: Actor,
    headers: HeaderMap,
) -> Result<Response> {
    let uid = actor.id();
    let settings = access(&app, uid, Some(actor.0.clone()), true, move |r, _| {
        check_destination(&headers, r.settings.revision)?;
        if r.settings.device_key.is_empty() || r.settings.includes_key(&r.settings.device_key) {
            return Err(invalid());
        }
        let now = Utc::now();
        if r.deliveries
            .iter()
            .any(|d| d.notification_id == 0 && now - d.updated < TimeDelta::seconds(10))
            || r.deliveries
                .iter()
                .filter(|d| d.status == "pending")
                .count()
                >= 30
        {
            return Err(Problem::conflict());
        }
        // Reserve before releasing the account lock. Never resend a test on restart.
        r.push(Delivery {
            notification_id: 0,
            status: "failed".into(),
            attempts: 1,
            updated: now,
            next: zero(),
            error: "NETWORK_ERROR".into(),
        });
        Ok((r.settings.clone(), now))
    })
    .await?;
    let (settings, started) = settings;
    let sent = remote::send(
        &settings,
        remote::message(&app.0.public_url, &settings, None),
    )
    .await;
    let value = access(&app, uid, Some(actor.0), true, move |r, _| {
        if settings.revision != r.settings.revision {
            return Err(Problem::conflict());
        }
        let item = r
            .deliveries
            .iter_mut()
            .find(|d| d.notification_id == 0 && d.updated == started)
            .ok_or_else(Problem::conflict)?;
        item.settle(sent, false);
        Ok(r.public())
    })
    .await?;
    Ok(reply(&app, StatusCode::CREATED, value))
}

//! Navigation is a read-only classifier. No tool registry, memory, project
//! content, or resource capabilities cross this boundary.
use super::*;
use crate::object::NamedJson;
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio::time::timeout;
mod intent;
pub(crate) use intent::navigation_schema;

const INVALID: Problem = Problem::Request(StatusCode::BAD_REQUEST, 0, "navigation_invalid_input");
const BAD_ALIAS: Problem = Problem::Request(StatusCode::BAD_REQUEST, 0, "invalid_voice_alias");
const STALE: Problem = Problem::Request(StatusCode::CONFLICT, 0, "stale_voice_aliases");
const UNAVAILABLE: Problem =
    Problem::Request(StatusCode::SERVICE_UNAVAILABLE, 0, "navigation_unavailable");
const PROVIDER: Problem =
    Problem::Request(StatusCode::BAD_GATEWAY, 0, "navigation_provider_failed");
const INTERRUPTED: Problem =
    Problem::Request(StatusCode::GATEWAY_TIMEOUT, 0, "navigation_interrupted");
const BUSY: Problem = Problem::Request(StatusCode::TOO_MANY_REQUESTS, 0, "navigation_busy");

pub(super) fn routes() -> Router<Application> {
    Router::new()
        .route("/ai/navigation", get(capabilities))
        .route("/ai/navigation/options", get(options))
        .route(
            "/ai/navigation/aliases",
            get(aliases)
                .post(save)
                .layer(DefaultBodyLimit::max(32 * 1024)),
        )
        .route(
            "/ai/navigation/intent",
            post(interpret).layer(DefaultBodyLimit::max(10 * 1024)),
        )
        .route(
            "/ai/navigation/transcribe",
            post(transcribe).layer(DefaultBodyLimit::max(964 * 1024)),
        )
}

#[derive(Default, Clone)]
pub(super) struct Capacity(Arc<Mutex<BTreeMap<i64, Window>>>);
struct Window {
    started: Instant,
    count: u8,
    worker: Option<bool>,
    listening: bool,
}
pub(super) struct Permit {
    limits: Capacity,
    owner: i64,
    stream: bool,
}
impl Drop for Permit {
    fn drop(&mut self) {
        if let Some(window) = self
            .limits
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_mut(&self.owner)
        {
            if self.stream {
                window.listening = false;
            } else {
                window.worker = None;
            }
        }
    }
}
impl Capacity {
    pub(super) fn acquire(&self, owner: i64, local: bool, stream: bool) -> Result<Permit> {
        let mut users = self.0.lock().unwrap_or_else(|e| e.into_inner());
        users.retain(|_, w| {
            w.worker.is_some() || w.listening || w.started.elapsed() < Duration::from_secs(60)
        });
        let in_use = users
            .values()
            .map(|w| usize::from(w.worker == Some(local)) + usize::from(local && w.listening))
            .sum::<usize>();
        if in_use >= if local { 4 } else { 12 } {
            return Err(BUSY);
        }
        let w = users.entry(owner).or_insert(Window {
            started: Instant::now(),
            count: 0,
            worker: None,
            listening: false,
        });
        if w.started.elapsed() >= Duration::from_secs(60) {
            w.started = Instant::now();
            w.count = 0;
        }
        if w.count >= 60 || stream && w.listening || !stream && w.worker.is_some() {
            return Err(BUSY);
        }
        w.count += 1;
        if stream {
            w.listening = true;
        } else {
            w.worker = Some(local)
        }
        Ok(Permit {
            limits: self.clone(),
            owner,
            stream,
        })
    }
}
async fn capabilities(State(app): State<Application>, actor: Actor) -> Result<Json<Value>> {
    let mut caps = audio::session(&app, &actor)
        .voice_capabilities()
        .await
        .map_err(|_| UNAVAILABLE)?;
    caps["local"] = false.into();
    if let Some(path) = local::path() {
        match local::exchange(&path, b'C', &[]).await.as_deref() {
            Ok(kind @ ("live" | "live-x2")) => {
                caps["local"] = true.into();
                caps["streaming"] = true.into();
                if kind == "live-x2" {
                    caps["alternate"] = true.into();
                }
            }
            _ => {
                caps["local"] = json!(
                    local::exchange(&path, b'H', &[])
                        .await
                        .is_ok_and(|s| s == "ready")
                )
            }
        }
    }
    Ok(app.envelope("NavigationCapabilities", caps))
}
async fn options(
    State(app): State<Application>,
    actor: Actor,
    headers: HeaderMap,
) -> Result<impl IntoResponse> {
    let value = audio::session(&app, &actor)
        .voice_options(wants_binding(&headers))
        .await
        .map_err(|_| UNAVAILABLE)?;
    Ok((
        [(header::VARY, SPEECH_BINDING)],
        app.envelope("VoiceOptions", value),
    ))
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Book {
    #[serde(rename = "$schema", skip_serializing)]
    _schema: Option<String>,
    revision: i64,
    #[serde(deserialize_with = "crate::object::array")]
    aliases: Vec<Alias>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Alias {
    phrase: String,
    page: String,
    #[serde(default, skip_serializing_if = "zero")]
    resource_id: i64,
}
fn zero(n: &i64) -> bool {
    *n == 0
}
impl Book {
    fn validate(mut self) -> Result<Value> {
        if self.revision < 0 || self.aliases.len() > 48 {
            return Err(BAD_ALIAS);
        }
        let mut phrases = BTreeSet::new();
        for a in &mut self.aliases {
            if !intent::words(&a.phrase) || !intent::bookmark(&a.page, a.resource_id) {
                return Err(BAD_ALIAS);
            }
            a.phrase = intent::normalized(&a.phrase);
            let key = a.phrase.to_lowercase().replace(' ', "");
            if key.chars().count() < 2
                || a.phrase.chars().count() > 48
                || !key.chars().all(char::is_alphanumeric)
                || !phrases.insert(key)
            {
                return Err(BAD_ALIAS);
            }
        }
        Ok(json!(self))
    }
}
async fn aliases(State(app): State<Application>, actor: Actor) -> Result<Json<Value>> {
    let book = audio::session(&app, &actor)
        .voice_aliases(None)
        .await
        .map_err(|_| UNAVAILABLE)?;
    let clean = serde_json::from_value::<Book>(book)
        .map_err(|_| BAD_ALIAS)?
        .validate()?;
    Ok(app.envelope("VoiceAliasBook", clean))
}
async fn save(
    State(app): State<Application>,
    actor: Actor,
    NamedJson(q): NamedJson<Book>,
) -> Result<Json<Value>> {
    let result = audio::session(&app, &actor)
        .voice_aliases(Some(q.validate()?))
        .await
        .map_err(|e| match e {
            astering_conversations::Error::Changed => STALE,
            _ => BAD_ALIAS,
        })?;
    Ok(app.envelope("VoiceAliasBook", result))
}
async fn interpret(
    State(app): State<Application>,
    actor: Actor,
    Extension(limits): Extension<Capacity>,
    headers: HeaderMap,
    NamedJson(q): NamedJson<intent::Command>,
) -> Result<Json<Value>> {
    let mut versions = headers.get_all("x-astering-voice-binding").iter();
    let version = match (versions.next(), versions.next()) {
        (None, None) => None,
        (Some(value), None)
            if q.method == "assistant"
                && value.len() == 64
                && value.as_bytes().iter().all(u8::is_ascii_hexdigit) =>
        {
            Some(value.to_str().map_err(|_| INVALID)?)
        }
        _ => return Err(INVALID),
    };
    let _slot = limits.acquire(actor.id(), q.method == "local", false)?;
    let result = timeout(Duration::from_secs(25), q.run(&app, &actor, version))
        .await
        .map_err(|_| INTERRUPTED)??;
    Ok(app.envelope("NavigationResult", result))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Audio {
    #[serde(rename = "$schema")]
    _schema: Option<String>,
    source: String,
    audio: String,
    #[serde(default)]
    connection_id: String,
    connection_version: Option<String>,
    #[serde(default)]
    site_engine: String,
}
fn wav(data: &[u8]) -> Result<u32> {
    if data.len() < 44
        || data.len() > 720044
        || !data.len().is_multiple_of(2)
        || data[..4] != *b"RIFF"
        || data[4..8] != ((data.len() - 8) as u32).to_le_bytes()
        || data[8..16] != *b"WAVEfmt "
        || data[16..24] != [16, 0, 0, 0, 1, 0, 1, 0]
        || data[32..36] != [2, 0, 16, 0]
        || data[36..40] != *b"data"
        || data[40..44] != ((data.len() - 44) as u32).to_le_bytes()
    {
        return Err(INVALID);
    }
    let rate = u32::from_le_bytes(data[24..28].try_into().map_err(|_| INVALID)?);
    let len = data.len() as u32 - 44;
    if !matches!(rate, 16000 | 24000)
        || data[28..32] != (rate * 2).to_le_bytes()
        || !(rate / 5..=rate * 30).contains(&len)
    {
        return Err(INVALID);
    }
    Ok(rate)
}
impl Audio {
    async fn run(self, app: &Application, actor: &Actor) -> Result<String> {
        use base64::{Engine as _, engine::general_purpose::STANDARD};
        if self.audio.len() > 960060 || self.connection_id.len() > 80 {
            return Err(INVALID);
        }
        let data = STANDARD.decode(&self.audio).map_err(|_| INVALID)?;
        let rate = wav(&data)?;
        let raw = match self.source.as_str() {
            "local"
                if rate == 16000
                    && self.connection_id.is_empty()
                    && self.connection_version.is_none()
                    && matches!(self.site_engine.as_str(), "" | "balanced" | "clear") =>
            {
                let path = local::path().ok_or(UNAVAILABLE)?;
                local::exchange(
                    &path,
                    if self.site_engine == "clear" {
                        b'Z'
                    } else {
                        b'S'
                    },
                    &data[44..],
                )
                .await
                .map_err(|_| UNAVAILABLE)?
            }
            "personal" if self.site_engine.is_empty() => {
                let model = audio::session(app, actor)
                    .speech_bound(
                        &self.connection_id,
                        self.connection_version.as_deref(),
                        false,
                    )
                    .await
                    .map_err(|error| match error {
                        astering_conversations::Error::Changed => audio::CHANGED,
                        _ => UNAVAILABLE,
                    })?
                    .navigation();
                if (rate == 24000) != (model.protocol() == "openai-realtime") {
                    return Err(INVALID);
                }
                audio::invoke(&model, "command.wav", data)
                    .await
                    .map_err(|error| match error {
                        astering_conversations::Error::Changed
                        | astering_conversations::Error::Forbidden => audio::CHANGED,
                        _ => PROVIDER,
                    })?
                    .text
            }
            _ => return Err(INVALID),
        };
        let text = raw.trim();
        if !text.is_empty() && !intent::words(text) {
            return Err(INVALID);
        }
        Ok(text.to_owned())
    }
}
async fn transcribe(
    State(app): State<Application>,
    actor: Actor,
    Extension(limits): Extension<Capacity>,
    NamedJson(q): NamedJson<Audio>,
) -> Result<Json<Value>> {
    let _slot = limits.acquire(actor.id(), q.source == "local", false)?;
    let words = timeout(Duration::from_secs(25), q.run(&app, &actor))
        .await
        .map_err(|_| INTERRUPTED)??;
    Ok(app.envelope("NavigationTranscription", json!({"text":words})))
}

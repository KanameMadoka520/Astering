//! One authenticated, ephemeral microphone connection. Only final note
//! segments may reach PostgreSQL. There is no account or credential in URLs.
use super::*;
use astering_conversations::{SpeechDelta, SpeechEvent, SpeechFrame, SpeechMode, SpeechModel};
use axum::{
    extract::{
        OriginalUri,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, HeaderValue, header},
    response::Response,
};
use chrono::{DateTime, FixedOffset, Utc};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Mutex,
};
use tokio::{
    sync::mpsc,
    time::{Duration, Instant, timeout},
};
use uuid::Uuid;
mod progress;
mod transcript;
use progress::Progress;
pub(super) type StreamResult<T> = std::result::Result<T, &'static str>;

type Key = (i64, i64, Uuid);
#[derive(Default, Clone)]
pub(super) struct Slots(Arc<Mutex<BTreeSet<Key>>>);
struct Lease {
    slots: Slots,
    key: Key,
}
impl Slots {
    fn take(&self, uid: i64, note: i64) -> StreamResult<Lease> {
        let mut active = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if active.len() >= 64 {
            return Err("rate_limited");
        }
        if active
            .iter()
            .filter(|(u, n, _)| *u == uid && (*n == 0) == (note == 0))
            .count()
            >= 2
            || note > 0 && active.iter().any(|(u, n, _)| *u == uid && *n == note)
        {
            return Err("already_recording");
        }
        let key = (uid, note, Uuid::new_v4());
        active.insert(key);
        Ok(Lease {
            slots: self.clone(),
            key,
        })
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        self.slots
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.key);
    }
}
pub(super) async fn open(
    State(app): State<Application>,
    Extension(slots): Extension<Slots>,
    Extension(limits): Extension<navigation::Capacity>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    crate::traffic::PendingSpeech(receipt): crate::traffic::PendingSpeech,
    upgrade: WebSocketUpgrade,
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
    let note = uri.path().ends_with("/notes/live");
    let status = receipt.status();
    // Register before sending 101. If the upgrade fails, dropping the closure
    // returns the token. An authenticated stream keeps its existing deadline
    // so the last provider result can be saved and acknowledged before exit.
    let in_flight = app.0.in_flight.token();
    let mut response=upgrade.max_frame_size(32768).max_message_size(32768).on_upgrade(move|mut ws|async move{
        let _in_flight = in_flight;
        let mut stats=Progress::default();
        let limit=Duration::from_secs(if note{600}else{245});
        let run=session(&app,&slots,&limits,&mut ws,note,&mut stats,receipt);
        let result=timeout(limit,run).await.unwrap_or(Err("limit"));
        if let Err(code)=result && !matches!(code,"disconnected"|"save_failed"){
            let message=json!({"type":"error","code":code,"request_id":stats.id,"diagnostics":stats.snapshot()});
            let _=write(&mut ws,message).await;
        }
        let _=timeout(Duration::from_secs(2),ws.send(Message::Close(None))).await;
    });
    status.annotate(&mut response);
    Ok(response)
}
async fn write(ws: &mut WebSocket, data: Value) -> StreamResult<()> {
    let text = data.to_string();
    if text.len() > 256 * 1024 {
        return Err("limit");
    }
    timeout(Duration::from_secs(5), ws.send(Message::Text(text.into())))
        .await
        .map_err(|_| "disconnected")?
        .map_err(|_| "disconnected")
}
#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Start {
    action: String,
    token: String,
    connection_id: String,
    connection_version: Option<String>,
    follow_default: bool,
    note_id: i64,
    offset_ms: i64,
    #[serde(rename = "language")]
    _language: String,
    recording_id: String,
    recording_started_at: Option<DateTime<FixedOffset>>,
    recording_offset_ms: i64,
    timezone: String,
    append_to_article: bool,
    site_engine: String,
    turns: bool,
    navigation: bool,
}
impl Start {
    fn valid(&self, note: bool) -> bool {
        if self.connection_id.len() > 80
            || self
                .connection_version
                .as_ref()
                .is_some_and(|version| version.len() != 64)
            || self.follow_default && self.connection_version.is_none()
        {
            return false;
        }
        if note {
            return self.action == "start"
                && self.note_id > 0
                && (0..=31536000000).contains(&self.offset_ms)
                && !self.navigation
                && !self.turns
                && !self.follow_default
                && self.site_engine.is_empty();
        }
        if self.note_id != 0
            || self.navigation && !matches!(self.action.as_str(), "commands" | "start")
        {
            return false;
        }
        if self.action == "control" {
            return matches!(self.site_engine.as_str(), "balanced" | "clear")
                && self.connection_id.is_empty()
                && self.connection_version.is_none();
        }
        !self.turns
            && self.site_engine.is_empty()
            && (self.action == "start"
                || matches!(self.action.as_str(), "commands" | "dictate")
                    && !self.connection_id.trim().is_empty())
    }
    fn capture(&self, delta: Option<&SpeechDelta>) -> StreamResult<Value> {
        let relative = if self.recording_started_at.is_some() {
            delta.map_or(0, |d| d.start_ms as i64)
        } else {
            0
        };
        let start = delta.map_or(0, |d| d.start_ms as i64);
        let end = delta.map_or(0, |d| d.end_ms as i64);
        let client = delta
            .map(|d| d.id.clone())
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        Ok(
            json!({"client_id":client,"text":delta.map_or("validation",|d|d.text.as_str()),
            "timing_estimated":delta.is_some_and(|d|d.timing_estimated),
            "start_ms":self.offset_ms.checked_add(start).ok_or("limit")?,"end_ms":self.offset_ms.checked_add(end).ok_or("limit")?,
            "recording_id":self.recording_id,"recording_started_at":self.recording_started_at,
            "recording_offset_ms":self.recording_offset_ms.checked_add(relative).ok_or("invalid_start")?,
            "timezone":self.timezone,"append_to_article":self.append_to_article}),
        )
    }
    async fn offset(&self, app: &Application, actor: &Actor) -> StreamResult<i64> {
        notes::segments::check_live(app, actor, self.note_id, self.capture(None)?)
            .await
            .map_err(|e| match e {
                Problem::Auth(_) => "authentication",
                Problem::Request(StatusCode::UNPROCESSABLE_ENTITY, _, _) => "invalid_start",
                _ => "note_unavailable",
            })
    }
    async fn check_note(&self, app: &Application, actor: &Actor) -> StreamResult<()> {
        if self.note_id > 0 {
            notes::segments::check_recording(app, actor, self.note_id)
                .await
                .map_err(|e| match e {
                    Problem::Auth(_) => "authentication",
                    _ => "note_unavailable",
                })?;
        }
        Ok(())
    }
    fn mode(&self) -> SpeechMode {
        if self.note_id > 0 || self.action == "dictate" {
            SpeechMode::Note
        } else if self.action == "commands" || self.turns {
            SpeechMode::Command
        } else {
            SpeechMode::Short
        }
    }
}
enum Source {
    Site(String),
    Connection(Box<SpeechModel>),
}
impl Source {
    async fn new(app: &Application, actor: &Actor, start: &Start) -> StreamResult<Self> {
        if start.action == "control" {
            return Ok(Self::Site(start.site_engine.clone()));
        }
        let model = audio::session(app, actor)
            .speech_bound(
                &start.connection_id,
                start.connection_version.as_deref(),
                start.follow_default,
            )
            .await
            .map_err(|_| "connection")?;
        if start.mode() == SpeechMode::Command && model.protocol() != "openai-realtime" {
            return Err("unsupported");
        }
        Ok(Self::Connection(Box::new(if start.navigation {
            model.navigation()
        } else {
            model
        })))
    }
    fn rate(&self, mode: SpeechMode) -> StreamResult<u32> {
        match self {
            Self::Site(_) => Ok(16000),
            Self::Connection(m) => if mode == SpeechMode::Short {
                m.short_rate()
            } else {
                m.rate()
            }
            .ok_or("unsupported"),
        }
    }
    async fn run(
        &self,
        mode: SpeechMode,
        frames: mpsc::Receiver<SpeechFrame>,
        events: mpsc::Sender<SpeechEvent>,
    ) -> StreamResult<()> {
        match self {
            Self::Site(engine) => {
                local::stream(engine, mode == SpeechMode::Command, frames, events).await
            }
            Self::Connection(m) => {
                #[cfg(test)]
                if m.model() == "synthetic-asr" {
                    return super::tests::microphone(m, frames, events).await;
                }
                m.stream(mode, frames, events).await.map_err(|e| match e {
                    // This connection was selected and authorized at start.
                    // Losing it later must invalidate partial captions just
                    // like the explicit check immediately before a final.
                    astering_conversations::Error::Forbidden
                    | astering_conversations::Error::Changed
                    | astering_conversations::Error::UnavailableChoice => "authentication",
                    _ => "provider",
                })
            }
        }
    }
    async fn check(&self, app: &Application, actor: &Actor) -> StreamResult<()> {
        match self {
            Self::Connection(m) => m.authorize().await.map_err(|_| "authentication"),
            Self::Site(_) => app
                .0
                .auth
                .begin_authorized(&actor.0)
                .await
                .map(drop)
                .map_err(|_| "authentication"),
        }
    }
    fn ready(&self, start: &Start, actor: &Actor, progress: &Progress) -> StreamResult<Value> {
        let (model, endpoint) = match self {
            Self::Site(engine) => (format!("X-ASR {engine}"), "local"),
            Self::Connection(model) => (model.model().to_owned(), model.endpoint()),
        };
        let mut data = json!({"type":"ready","request_id":progress.id,"sample_rate":progress.rate,"model":model,"endpoint":endpoint});
        if start.note_id > 0 {
            let rotate = (actor.0.expires_at() - Utc::now().timestamp() - 45).min(420);
            if rotate < 30 {
                return Err("authentication");
            }
            data["rotate_seconds"] = rotate.into();
            data["offset_ms"] = start.offset_ms.into();
        } else {
            data["max_seconds"] = json!(if matches!(self, Self::Site(_)) {
                15
            } else {
                180
            });
            if start.turns {
                data["turns"] = true.into();
            }
        }
        Ok(data)
    }
}
async fn session(
    app: &Application,
    slots: &Slots,
    limits: &navigation::Capacity,
    ws: &mut WebSocket,
    note: bool,
    stats: &mut Progress,
    receipt: astering_identity::throttle::Receipt,
) -> StreamResult<()> {
    let initial = tokio::select! {
        _ = app.0.stopping.cancelled() => return Err("disconnected"),
        start = timeout(Duration::from_secs(5), ws.recv()) => start,
    };
    let Ok(Some(Ok(Message::Text(first)))) = initial else {
        return Err("invalid_start");
    };
    if first.len() > 8192 {
        return Err("invalid_start");
    }
    let mut start: Start = serde_json::from_str(&first).map_err(|_| "invalid_start")?;
    drop(first);
    if !start.valid(note) {
        return Err("invalid_start");
    }
    let actor = {
        let mut headers = HeaderMap::new();
        let mut value = HeaderValue::from_str(&format!("Bearer {}", start.token))
            .map_err(|_| "authentication")?;
        start.token.clear();
        value.set_sensitive(true);
        headers.insert(header::AUTHORIZATION, value);
        Actor(
            app.0
                .auth
                .authenticate(&headers)
                .await
                .map_err(|_| "authentication")?,
        )
    };
    let slot = slots.take(actor.id(), start.note_id)?;
    receipt
        .accept_speech(actor.id())
        .await
        .map_err(|_| "rate_limited")?;
    let mut membership = note.then(|| app.0.realtime.watch_note_members(actor.id()));
    if note {
        start.offset_ms = start.offset_ms.max(start.offset(app, &actor).await?);
    }
    let stream_slot = if start.action == "control" {
        Some(
            limits
                .acquire(actor.id(), true, true)
                .map_err(|_| "navigation_busy")?,
        )
    } else {
        None
    };
    let mode = start.mode();
    let source = Source::new(app, &actor, &start).await?;
    start.check_note(app, &actor).await?;
    stats.rate = source.rate(mode)?;
    let (sender, frames) = mpsc::channel(if note { 64 } else { 16 });
    let (events, mut receiver) = mpsc::channel(16);
    let provider = source.run(mode, frames, events);
    tokio::pin!(provider);
    let mut provider_done = false;
    let mut check = tokio::time::interval(Duration::from_secs(3));
    check.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    check.tick().await;
    let mut words = transcript::Transcript::default();
    let seconds = if start.action == "control" && !start.turns {
        15
    } else {
        180
    };
    let deadline = tokio::time::sleep(Duration::from_secs(600));
    tokio::pin!(deadline);
    while !provider_done || !receiver.is_empty() {
        tokio::select! {
            biased;
            _=&mut deadline=>return Err(if stats.stopped.is_some(){"finalize_timeout"}else{"limit"}),
            _=async {
                if let Some(membership) = membership.as_mut() { membership.changed().await; }
            }, if note => start.check_note(app,&actor).await?,
            _=check.tick()=>{
                start.check_note(app,&actor).await?;
                if matches!(source,Source::Site(_)){source.check(app,&actor).await?;}
                if note && stats.ready.is_some_and(|t|t.elapsed().as_secs()>510){return Err("limit")}
            }
            // A failed authorization or cancelled provider invalidates queued
            // captions too. Only a successful completion may drain the queue.
            res=&mut provider, if !provider_done=>{res?;provider_done=true;}
            Some(event)=receiver.recv()=>{
                match event{
                    SpeechEvent::Ready=>{
                        if stats.ready.is_some() {return Err("provider")}
                        source.check(app,&actor).await?;
                        start.check_note(app,&actor).await?;
                        write(ws,source.ready(&start,&actor,stats)?).await?;
                        let ready=Instant::now();
                        stats.ready=Some(ready);
                        if !note {
                            deadline.as_mut().reset(ready + Duration::from_secs(seconds + 2));
                        }
                    }
                    SpeechEvent::Caption(delta)=>{
                        if stats.ready.is_none(){return Err("provider")}
                        if !note && !words.update(&delta)? {continue;}
                        stats.text(&delta);
                        if note{
                            if !delta.complete||delta.text.trim().is_empty(){
                                write(ws,json!({"type":"partial","id":delta.id,"text":delta.text})).await?;
                            }else{
                                source.check(app,&actor).await?;
                                let wire=start.capture(Some(&delta))?;
                                match notes::segments::save_live(app,&actor,start.note_id,wire).await{
                                    Ok((segment,state))=>{
                                        stats.saved+=1;
                                        write(ws,json!({"type":"segment","id":delta.id,"segment":segment,"stats":state})).await?;
                                    }
                                    Err(Problem::Auth(_)) => return Err("authentication"),
                                    Err(Problem::Request(StatusCode::FORBIDDEN | StatusCode::NOT_FOUND, ..)) => {
                                        return Err("note_unavailable");
                                    }
                                    Err(_)=>{
                                        write(ws,json!({"type":"error","code":"save_failed","text":delta.text})).await?;
                                        return Err("save_failed")
                                    }
                                }
                            }
                        }else{
                            // Never publish a final command after a session or
                            // model grant was revoked while audio was in flight.
                            if delta.complete {source.check(app,&actor).await?;}
                            write(ws,json!({"type":"transcript","id":delta.id,"text":delta.text,"final":delta.complete})).await?;
                        }
                    }
                }
            }
            packet=ws.recv()=>{
                let message=packet.ok_or("disconnected")?.map_err(|_|"disconnected")?;
                if matches!(message,Message::Ping(_)|Message::Pong(_)){continue}
                if matches!(message,Message::Close(_)){return Err("disconnected")}
                let Some(frame)=stats.parse(message,&mut start,app,&actor).await? else{continue};
                if matches!(frame, SpeechFrame::Finish) {
                    if note {
                        start.check_note(app,&actor).await?;
                    } else {
                        deadline.as_mut().reset(Instant::now() + Duration::from_secs(35));
                    }
                }
                sender.try_send(frame).map_err(|_|"limit")?;
            }
        }
    }
    let stop = stats.stopped.ok_or("interrupted")?;
    source.check(app, &actor).await?;
    start.check_note(app, &actor).await?;
    drop(stream_slot);
    drop(slot);
    let mut done = json!({"type":"done","request_id":stats.id});
    if note {
        done["diagnostics"] = stats.snapshot();
    } else {
        done["text"] = words.text().into();
        done["elapsed_ms"] = stats.elapsed().into();
        done["first_text_ms"] = stats.first_text.into();
        done["audio_duration_ms"] = stats.duration().into();
        done["finish_ms"] = json!(stop.elapsed().as_millis());
    }
    write(ws, done).await
}

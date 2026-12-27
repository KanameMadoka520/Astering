use super::{
    Api,
    resources::{self, Access},
    settings::{ProfileVersion, Selection},
};
use crate::{
    Error, Files, Owner, Result, Uuid,
    detail::wire::{ChatTurn, Conversation},
    record::{Record, go_time},
};
use astering_agent_runtime::{Message, Options, Review, State as Engine, Step, ToolError};
use astering_identity::Principal;
use axum::{
    Extension, Json, Router,
    extract::{
        DefaultBodyLimit, Path, State,
        rejection::{JsonRejection, PathRejection},
    },
    http::{HeaderMap, StatusCode},
    response::{
        IntoResponse, Response,
        sse::{Event, Sse},
    },
    routing::{get, post},
};
use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

#[derive(Default)]
pub(crate) struct Live {
    slots: Mutex<HashMap<(i64, Uuid), Arc<Slot>>>,
    cleaner: std::sync::OnceLock<replays::Cleaner>,
}

#[derive(Default)]
pub(crate) struct Slot {
    cancel: CancellationToken,
    turn: Mutex<Option<Value>>,
    compact: Mutex<Option<Value>>,
    queue: Arc<tokio::sync::Mutex<Vec<Value>>>,
    sequence: std::sync::atomic::AtomicU64,
}
impl Live {
    pub(crate) fn get(&self, owner: Owner, id: Uuid) -> Option<Arc<Slot>> {
        self.slots.lock().get(&(owner.0, id)).cloned()
    }
}
impl Slot {
    pub(super) fn compacting(&self) -> bool {
        self.compact.lock().is_some()
    }
    pub fn overlay(&self, doc: &mut Conversation) {
        if let Some(data) = self.compact.lock().as_ref() {
            doc.compacting = true;
            doc.compact_error.clear();
            doc.compact_text = data["compact_text"].as_str().unwrap_or_default().into();
            doc.compact_progress = serde_json::from_value(data["compact_progress"].clone()).ok();
            return;
        }
        if let Some(last) = doc.turns.last_mut()
            && last.status == "running"
            && let Some(turn) = self.turn.lock().as_ref()
            && turn["id"] == last.id
            && let Ok(snapshot) = serde_json::from_value(turn.clone())
        {
            *last = snapshot;
        }
    }
}

mod api;
pub(super) use api::automated;
mod compact;
mod document;
mod events;
mod history;
mod precondition;
mod purge;
pub(super) mod recovery;
mod replays;
pub(super) use replays::start as sweep_after_restart;
mod standalone;
mod worker;
use document::Document;
pub(super) use standalone::Ledger;
fn anchor(at: chrono::DateTime<chrono::Utc>, zone: chrono_tz::Tz) -> (String, String) {
    (
        at.with_timezone(&zone)
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        zone.name().into(),
    )
}
fn now() -> String {
    go_time(&chrono::Utc::now().fixed_offset())
}
impl Slot {
    fn changed(&self) {
        self.sequence
            .fetch_add(1, std::sync::atomic::Ordering::Release);
    }
    fn set(&self, value: Value) {
        *self.turn.lock() = Some(value);
        self.changed()
    }
}
#[derive(Deserialize)]
struct Request {
    #[serde(skip)]
    expected: precondition::Scope,
    #[serde(skip)]
    child_servers: std::collections::BTreeMap<String, String>,
    message: String,
    request_id: String,
    #[serde(default)]
    page_context: String,
    #[serde(default, deserialize_with = "astering_agent_runtime::list")]
    history: Vec<Value>,
    #[serde(default, deserialize_with = "astering_agent_runtime::list")]
    attachment_ids: Vec<String>,
    #[serde(default)]
    subagent_access: astering_agent_runtime::ChildAccess,
    #[serde(flatten)]
    options: Options,
}
impl Request {
    fn parse(raw: Value) -> Result<Self> {
        let mut input = serde_json::from_value::<Self>(raw)?;
        input.options = input.options.normalized().map_err(|_| Error::InvalidPage)?;
        if !(8..=80).contains(&input.request_id.chars().count())
            || input.message.trim().is_empty()
            || input.message.chars().count() > 12000
            || input.page_context.chars().count() > 2000
            || input.attachment_ids.len() > 16
            || (!input.subagent_access.empty()
                && !input
                    .subagent_access
                    .permitted(&input.options, &input.attachment_ids))
            || input.history.len() > 12
        {
            return Err(Error::InvalidPage);
        }
        Ok(input)
    }
}
// .81 hides other users' chats before selecting model or MCP credentials.
// Inspect only the caller's directory. The writer still checks and decrypts
// under the conversation lock, so this inexpensive probe cannot authorize writes.
async fn owned_chat(api: &Api, owner: Owner, id: Uuid) -> Result<()> {
    api.directory
        .job(&api.directory.0.readers, move |inner, _| {
            inner.files(owner)?.stamp(id).map(|_| ())
        })
        .await
}

async fn revisions(
    api: &Api,
    actor: &Principal,
    input: &mut Request,
) -> Result<std::collections::BTreeMap<String, String>> {
    let list = super::mcp::selected(api, actor, &input.options.mcp_server_ids).await?;
    // Immutable receipt labels come from the same authorized snapshot as the
    // connection revisions. No key, endpoint, or user-supplied label map.
    for id in &input.subagent_access.mcp_server_ids {
        let c = list.get(id).ok_or(Error::Forbidden)?;
        input.child_servers.insert(id.clone(), c.name.clone());
    }
    Ok(list.into_iter().map(|(id, c)| (id, c.revision)).collect())
}
pub(super) fn routes() -> Router<Api> {
    api::routes()
}

#[cfg(test)]
mod time_tests {
    use super::*;
    #[test]
    fn anchor_accounts_for_non_hour_zones_and_ambiguous_wall_time() {
        let local = |s: &str, tz| anchor(s.parse().unwrap(), tz);
        let zone = chrono_tz::America::New_York;
        assert_eq!(
            local("2026-11-01T05:30:00Z", zone).0,
            "2026-11-01T01:30:00-04:00"
        );
        assert_eq!(
            local("2026-11-01T06:30:00Z", zone).0,
            "2026-11-01T01:30:00-05:00"
        );
        assert_eq!(
            local("2026-02-28T18:15:00Z", chrono_tz::Asia::Kathmandu),
            ("2026-03-01T00:00:00+05:45".into(), "Asia/Kathmandu".into())
        );
    }
}

use super::{
    Api, Body, NamedJson,
    resources::{self, Access},
    settings::{ProfileVersion, Selection, retry_credential},
};
use crate::{
    Error, Files, Owner, Result, Uuid,
    detail::wire::{ChatTurn, Conversation},
    record::{Record, go_time},
};
use astering_agent_runtime::{Message, Options, Review, State as Engine, Step, ToolError};
use astering_identity::Principal;
use axum::{
    Extension, Router,
    extract::{DefaultBodyLimit, Path, State, rejection::PathRejection},
    http::{HeaderMap, StatusCode},
    response::{
        IntoResponse, Response,
        sse::{Event, Sse},
    },
    routing::{get, post},
};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, VecDeque},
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
    execution: std::sync::OnceLock<Uuid>,
    turn: Mutex<Option<Value>>,
    compact: Mutex<Option<Value>>,
    queue: Arc<tokio::sync::Mutex<Vec<Value>>>,
    credentials: Arc<Mutex<VecDeque<CredentialAffinity>>>,
    sequence: std::sync::atomic::AtomicU64,
}
#[derive(Clone, Deserialize, Serialize)]
struct CredentialAffinity {
    connection: String,
    id: String,
    destination: [u8; 32],
}
const MAX_CREDENTIAL_AFFINITIES: usize = 32;
impl Live {
    pub(crate) fn get(&self, owner: Owner, id: Uuid) -> Option<Arc<Slot>> {
        self.slots.lock().get(&(owner.0, id)).cloned()
    }
}
impl Slot {
    // A retry or a continuation reuses the turn ID but leases a fresh slot.
    // Expose its identity only on running wire snapshots, never in the record.
    fn execution_id(&self) -> Uuid {
        *self.execution.get_or_init(Uuid::new_v4)
    }

    fn identify(&self, turn: &mut ChatTurn) {
        if turn.status == "running" {
            turn.execution_id = Some(self.execution_id());
        }
    }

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
            self.identify(last);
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

    fn credential_order(&self, selection: &Selection) -> Vec<String> {
        let mut order = selection
            .credential_ids()
            .map(str::to_owned)
            .collect::<Vec<_>>();
        if let Some(preferred) = self.credentials.lock().iter().find(|affinity| {
            affinity.connection == selection.id
                && selection.destination.as_ref() == affinity.destination
        }) && let Some(index) = order.iter().position(|id| id == &preferred.id)
        {
            order.rotate_left(index);
        }
        order
    }

    fn pin_credential(&self, selection: &Selection, id: String) {
        let mut credentials = self.credentials.lock();
        credentials.retain(|entry| entry.connection != selection.id);
        if !id.is_empty()
            && let Ok(destination) = selection.destination.as_ref().try_into()
        {
            credentials.truncate(MAX_CREDENTIAL_AFFINITIES - 1);
            credentials.push_front(CredentialAffinity {
                connection: selection.id.clone(),
                id,
                destination,
            });
        }
    }

    fn load_credentials(&self, doc: &Document) -> Result<()> {
        let mut credentials = self.credentials.lock();
        *credentials = doc.get("model_credentials")?;
        credentials.truncate(MAX_CREDENTIAL_AFFINITIES);
        Ok(())
    }

    fn save_credentials(&self, doc: &mut Document) -> Result<()> {
        let credentials = self.credentials.lock();
        if !credentials.is_empty()
            || !doc
                .get::<VecDeque<CredentialAffinity>>("model_credentials")?
                .is_empty()
        {
            doc.set("model_credentials", &*credentials)?;
        }
        Ok(())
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
    #[serde(default, deserialize_with = "crate::http::records")]
    history: Vec<Value>,
    #[serde(default, deserialize_with = "astering_agent_runtime::list")]
    attachment_ids: Vec<String>,
    #[serde(default, deserialize_with = "astering_agent_runtime::list")]
    read_text_attachment_ids: Vec<String>,
    #[serde(default)]
    subagent_access: astering_agent_runtime::ChildAccess,
    #[serde(flatten)]
    options: Options,
}
impl Request {
    fn parse(raw: Value) -> Result<Self> {
        if !super::named_options(&raw)
            || raw
                .get("subagent_access")
                .is_some_and(|access| !access.is_object())
        {
            return Err(Error::InvalidPage);
        }
        let mut input = serde_json::from_value::<Self>(raw)?;
        input.options = input.options.normalized().map_err(|_| Error::InvalidPage)?;
        if !(8..=80).contains(&input.request_id.chars().count())
            || input.message.trim().is_empty()
            || input.message.chars().count() > 12000
            || input.page_context.chars().count() > 2000
            || input.attachment_ids.len() > crate::MAX_CHAT_ATTACHMENTS
            || input.read_text_attachment_ids.len() > crate::MAX_CHAT_ATTACHMENTS
            || input
                .read_text_attachment_ids
                .iter()
                .any(|id| !input.attachment_ids.contains(id))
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

#[cfg(test)]
mod shape_tests {
    use super::*;

    #[test]
    fn reject_positional_history_and_child_access_before_admission() {
        let mut value = serde_json::json!({
            "request_id":"request-id", "message":"hello", "mode":"read",
            "history":[{"role":"user","content":"one"}],
            "subagent_access":{"image_ids":[],"mcp_server_ids":[]}
        });
        assert!(Request::parse(value.clone()).is_ok());
        value["history"] = serde_json::json!([["user", "one"]]);
        assert!(Request::parse(value.clone()).is_err());
        value["history"] = Value::Null;
        assert!(Request::parse(value.clone()).is_ok());
        value["tool_modules"] = serde_json::json!(["read", "off", "off"]);
        assert!(Request::parse(value.clone()).is_err());
        value["tool_modules"] = serde_json::json!({"project_tasks":"read"});
        assert!(Request::parse(value.clone()).is_ok());
        value["subagent_access"] = serde_json::json!([[], []]);
        assert!(Request::parse(value).is_err());
    }
}

#[cfg(test)]
mod credential_tests {
    use super::*;
    use astering_agent_runtime::{Failure, Provider};

    #[test]
    fn affinity_survives_reload_and_respects_the_connection_and_destination() {
        let provider = Provider::new(
            "https://provider.example/v1",
            "openai-chat",
            "small",
            "primary-fixture".into(),
            true,
        )
        .unwrap();
        let mut selection = Selection {
            fallback_keys: [
                ("one", "one-fixture"),
                ("two", "two-fixture"),
                ("three", "three-fixture"),
            ]
            .into_iter()
            .map(|(id, key)| (id.into(), provider.with_credential(key.into())))
            .collect(),
            destination: ring::digest::digest(&ring::digest::SHA256, b"destination"),
            provider,
            search: None,
            persona: true,
            id: "connection".into(),
            image: false,
            window: 0,
            context: Default::default(),
        };
        let fresh = Slot::default();
        assert_eq!(
            fresh.credential_order(&selection),
            ["", "one", "two", "three"]
        );
        fresh.pin_credential(&selection, "two".into());
        let mut doc = Document::default();
        fresh.save_credentials(&mut doc).unwrap();
        let bytes = doc.encode().unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains("-fixture"));
        let next = Slot::default();
        next.load_credentials(&Document::parse(&bytes).unwrap())
            .unwrap();
        assert_eq!(
            next.credential_order(&selection),
            ["two", "three", "", "one"]
        );
        let connection = std::mem::replace(&mut selection.id, "different".into());
        assert_eq!(
            next.credential_order(&selection),
            ["", "one", "two", "three"]
        );
        selection.id = connection;
        selection.fallback_keys.remove(1);
        assert_eq!(next.credential_order(&selection), ["", "one", "three"]);
        selection.fallback_keys.insert(
            1,
            (
                "two".into(),
                selection.provider.with_credential("rotated-fixture".into()),
            ),
        );
        selection.destination = ring::digest::digest(&ring::digest::SHA256, b"new destination");
        assert_eq!(
            next.credential_order(&selection),
            ["", "one", "two", "three"]
        );
        for i in 0..=MAX_CREDENTIAL_AFFINITIES {
            selection.id = format!("connection-{i}");
            next.pin_credential(&selection, "two".into());
        }
        assert_eq!(next.credentials.lock().len(), MAX_CREDENTIAL_AFFINITIES);
        assert_eq!(
            next.credential_order(&selection),
            ["two", "three", "", "one"]
        );
    }

    #[test]
    fn failover_requires_an_explicit_rejection_and_no_output() {
        for error in [
            Failure::Http(401),
            Failure::Http(402),
            Failure::Http(429),
            Failure::Credential(403),
        ] {
            assert!(retry_credential(error, false));
            assert!(!retry_credential(error, true));
        }
        for error in [
            Failure::Http(403),
            Failure::Http(500),
            Failure::Transport,
            Failure::Interrupted,
            Failure::Malformed,
            Failure::Limit,
        ] {
            assert!(!retry_credential(error, false));
        }
    }
}

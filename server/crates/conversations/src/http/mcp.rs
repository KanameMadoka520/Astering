//! Private per-user remote MCP servers. Never return the decrypted record,
//! and never apply JSON Patch against the record containing credentials.
use super::{Api, Body, NamedJson};
type Actor = Extension<(Owner, Principal)>;
use crate::{Error, Files, Inner, Owner, Result, Uuid};
use astering_agent_runtime::{
    list,
    mcp::{Endpoint, Peer},
};
use astering_identity::Principal;
use axum::{
    Extension, Router,
    extract::{DefaultBodyLimit, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;
mod catalog;
pub(super) use catalog::Tool;

pub(super) fn routes() -> Router<Api> {
    Router::new()
        .route(
            "/user/settings/tcy-ai/mcp",
            get(show).put(replace).patch(patch),
        )
        .route("/user/settings/tcy-ai/mcp/test", post(test))
        .layer(DefaultBodyLimit::max(512 * 1024))
}
// The legacy API treats explicit null in switches as disabled. Never
// coerce strings, numbers, arrays or objects into truthy permissions.
fn switch<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<bool, D::Error> {
    Ok(Option::<bool>::deserialize(d)?.unwrap_or_default())
}

#[derive(Clone, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Connection {
    #[serde(rename = "$schema", skip_serializing)]
    _schema: Option<String>,
    pub id: String,
    pub name: String,
    pub url: String,
    pub preset: String,
    pub transport: String,
    #[serde(deserialize_with = "switch")]
    pub enabled: bool,
    #[serde(deserialize_with = "switch")]
    pub allow_write: bool,
    #[serde(deserialize_with = "switch")]
    pub allow_delete: bool,
    #[serde(deserialize_with = "list")]
    pub read_tools: Vec<String>,
    pub revision: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    api_key: String,
    pub has_key: bool,
}
#[derive(Deserialize, Serialize, Default)]
#[serde(default, deny_unknown_fields)]
struct Settings {
    #[serde(rename = "$schema", skip_serializing)]
    _schema: Option<String>,
    revision: u64,
    #[serde(deserialize_with = "list")]
    connections: Vec<Connection>,
}
fn identifier(s: &str, n: usize) -> bool {
    !s.is_empty()
        && s.len() <= n
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
}
// Every request, including a paged catalog or a legacy POST, must
// recheck both the principal and the same credential destination. Never
// hold an authorization transaction while connecting to another service.
struct Guard {
    api: Api,
    actor: Principal,
    id: String,
    revision: String,
    draft: Option<u64>,
}
#[astering_agent_runtime::async_trait]
impl astering_agent_runtime::mcp::Authorization for Guard {
    async fn current(&self) -> bool {
        let Ok(tx) = self.api.identity.begin_authorized(&self.actor).await else {
            return false;
        };
        if tx.commit().await.is_err() {
            return false;
        }
        let Ok(owner) = Owner::new(self.actor.user_id.get()) else {
            return false;
        };
        let Ok(data) = load(&self.api, owner, &self.actor).await else {
            return false;
        };
        if let Some(revision) = self.draft {
            return data.revision == revision;
        }
        data.connections
            .iter()
            .any(|c| c.enabled && c.id == self.id && c.revision == self.revision)
    }
}
impl crate::Directory {
    /// Called once by the application before sharing the directory. All
    /// interactive and scheduled calls then use this immutable binding.
    pub fn private_endpoint(
        &mut self,
        rule: astering_agent_runtime::mcp::PrivateRoute,
    ) -> std::result::Result<(), &'static str> {
        let inner = std::sync::Arc::get_mut(&mut self.0)
            .ok_or("Bind private MCP before sharing the directory")?;
        if inner.private_mcp.is_some() {
            return Err("Only one private MCP endpoint may be configured");
        }
        inner.private_mcp = Some(rule);
        Ok(())
    }
}
impl Connection {
    // Permission to call "list" without review only makes sense for the
    // server and policy whose catalog the user actually inspected.
    fn same_target(&self, other: &Self) -> bool {
        self.url == other.url && self.transport == other.transport && self.preset == other.preset
    }

    fn reconcile(&mut self, old: &Settings) -> Result<()> {
        self._schema = None;
        let kept_key = std::mem::take(&mut self.has_key);
        if self.id.is_empty()
            || self.id.chars().count() > 80
            || self.name.is_empty()
            || self.name.chars().count() > 100
            || self.name.chars().any(char::is_control)
            || self.api_key.len() > 8192
            || self.api_key.chars().any(char::is_control)
            || self.url.len() > 2048
            || self.url.chars().any(char::is_whitespace)
            || !matches!(self.transport.as_str(), "streamable_http" | "sse")
            || !matches!(self.preset.as_str(), "wallos" | "custom")
            || self.read_tools.len() > 100
        {
            return Err(Error::InvalidPage);
        }
        if !identifier(&self.id, 80)
            || self.name.trim().is_empty()
            || self.read_tools.iter().any(|name| !identifier(name, 128))
        {
            return Err(Error::Config);
        }
        let address = url::Url::parse(&self.url).map_err(|_| Error::Config)?;
        if address.scheme() != "https"
            || address.host_str().is_none()
            || address.query().is_some()
            || address.fragment().is_some()
            || !address.username().is_empty()
            || address.password().is_some()
        {
            return Err(Error::Config);
        }
        self.read_tools.sort();
        self.read_tools.dedup();
        let previous = old.connections.iter().find(|c| c.id == self.id);
        if let Some(prev) = previous {
            if self.same_target(prev) {
                if self.api_key.is_empty() {
                    self.api_key.clone_from(&prev.api_key);
                }
            } else if kept_key
                || self.enabled
                || self.allow_write
                || self.allow_delete
                || !self.read_tools.is_empty()
            {
                // Require a disabled revision before granting access to a
                // replacement target. Neither a submitted key nor the same
                // connection ID can carry forward an old tool allowlist.
                return Err(Error::InvalidMetadata);
            }
        }
        if self.enabled && self.api_key.trim().is_empty() {
            return Err(Error::InvalidMetadata);
        }
        self.revision = previous.map(|c| c.revision.clone()).unwrap_or_default();
        if self.revision.is_empty() || previous != Some(self) {
            self.revision = Uuid::new_v4().to_string()
        }
        Ok(())
    }
    pub(super) async fn peer(
        &self,
        api: &Api,
        actor: &Principal,
        draft: Option<u64>,
    ) -> Result<Box<dyn Peer>> {
        let endpoint = Endpoint::new(&self.url, self.api_key.clone(), self.transport == "sse")
            .map_err(|_| Error::InvalidMetadata)?;
        let guard = Guard {
            api: api.clone(),
            actor: actor.clone(),
            id: self.id.clone(),
            revision: self.revision.clone(),
            draft,
        };
        let mut endpoint = endpoint.guarded(guard);
        if let Some(rule) = &api.directory.0.private_mcp {
            endpoint = rule
                .bind(endpoint, actor.user_id.get(), &self.id)
                .map_err(|_| Error::Forbidden)?;
        }
        api.gateway.mcp(endpoint).await.map_err(|_| Error::Remote)
    }
}
impl Settings {
    fn read(inner: &Inner, owner: Owner) -> Result<Self> {
        match inner.files(owner).and_then(|f| f.load_mcp()) {
            Err(Error::Missing) => Ok(Self::default()),
            Err(e) => Err(e),
            Ok(data) => Ok(serde_json::from_slice(&data)?),
        }
    }
    fn redacted(mut self) -> Self {
        for c in &mut self.connections {
            c.has_key = !c.api_key.is_empty();
            c.api_key = String::new();
        }
        self
    }
    fn apply(mut self, old: &Self) -> Result<Self> {
        if self.revision != old.revision {
            return Err(Error::Changed);
        }
        if self.revision >= 9_007_199_254_740_991 || self.connections.len() > 20 {
            return Err(Error::InvalidPage);
        }
        let mut ids = BTreeSet::new();
        for c in &mut self.connections {
            if !ids.insert(c.id.clone()) {
                return Err(Error::Config);
            }
            c.reconcile(old)?
        }
        self.revision += 1;
        Ok(self)
    }
}
async fn load(api: &Api, owner: Owner, actor: &Principal) -> Result<Settings> {
    let permit = api.directory.0.readers.for_actor(actor).await?;
    api.directory
        .dispatch(permit, move |inner, _| Settings::read(inner, owner))
        .await
}
fn status(api: &Api, error: Error) -> Response {
    match error {
        Error::Config => api.failure(StatusCode::BAD_REQUEST, "mcp_invalid_configuration"),
        Error::Changed => api.failure(StatusCode::CONFLICT, "mcp_settings_changed"),
        Error::InvalidMetadata => api.failure(StatusCode::BAD_REQUEST, "mcp_credentials_required"),
        Error::Remote => api.failure(StatusCode::BAD_GATEWAY, "mcp_connection_unavailable"),
        Error::Forbidden => api.failure(StatusCode::FORBIDDEN, "mcp_connection_forbidden"),
        other => api.error(other),
    }
}
async fn show(State(api): State<Api>, Extension((owner, actor)): Actor) -> Response {
    match load(&api, owner, &actor).await {
        Ok(data) => api.success("MCPSettings", data.redacted()),
        Err(e) => status(&api, e),
    }
}
// Only enforce the named wire shape when accepting PUT or the result of
// a patch. The on-disk Settings decoder stays independent of input validation.
#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Input {
    #[serde(rename = "$schema")]
    _schema: Option<String>,
    revision: u64,
    #[serde(deserialize_with = "crate::http::records")]
    connections: Vec<Connection>,
}

async fn replace(State(api): State<Api>, actor: Actor, body: Body<Input>) -> Response {
    let Ok(NamedJson(settings)) = body else {
        return api.invalid();
    };
    save(api, actor, settings).await
}
async fn patch(
    State(api): State<Api>,
    actor: Actor,
    astering_partial::Document(patch): astering_partial::Document<128>,
) -> Response {
    let old = match load(&api, actor.0.0, &actor.0.1).await {
        Ok(v) => v.redacted(),
        Err(e) => return status(&api, e),
    };
    let mut redacted = json!(old);
    if patch.is_array() {
        let allow = |path: &str| {
            path == "/connections" || path.starts_with("/connections/") || path == "/revision"
        };
        if patch.as_array().is_some_and(|edits| {
            edits
                .iter()
                .any(|e| e["path"].as_str().is_some_and(|path| !allow(path)))
        }) {
            return api.invalid();
        }
        redacted = match astering_partial::apply_settings(redacted, patch, 512 * 1024, allow) {
            Ok(settings) => settings,
            Err(_) => return status(&api, Error::Changed),
        };
    } else if patch.is_object() {
        json_patch::merge(&mut redacted, &patch);
    } else {
        return api.invalid();
    }
    if redacted == json!(old) {
        return StatusCode::NOT_MODIFIED.into_response();
    }
    if redacted["revision"] != old.revision {
        return status(&api, Error::Changed);
    }
    let Ok(data) = serde_json::from_value(redacted) else {
        return api.invalid();
    };
    save(api, actor, data).await
}
async fn save(api: Api, Extension((owner, principal)): Actor, input: Input) -> Response {
    let settings = Settings {
        _schema: None,
        revision: input.revision,
        connections: input.connections,
    };
    let access = api.access(principal);
    let response = api
        .directory
        .job(&api.directory.0.writers, move |inner, cancel| {
            let account = inner.account(owner);
            let _shared = account.lifecycle.read();
            let _saved = account.settings.lock();
            let _lease = inner.settings_lease(owner)?;
            cancel.check()?;
            let settings = settings.apply(&Settings::read(inner, owner)?)?;
            let files = Files::at(&inner.base, &inner.key, owner, true)?;
            files.save_mcp(serde_json::to_vec(&settings)?, || {
                cancel.check()?;
                access.guard()
            })?;
            Ok(settings.redacted())
        })
        .await;
    match response {
        Ok(v) => api.success("MCPSettings", v),
        Err(e) => status(&api, e),
    }
}
async fn test(
    State(api): State<Api>,
    Extension((owner, actor)): Actor,
    body: Body<Connection>,
) -> Response {
    let Ok(NamedJson(mut c)) = body else {
        return api.invalid();
    };
    let run = async {
        let old = load(&api, owner, &actor).await?;
        c.reconcile(&old)?;
        // An authorization guard can stop a paged catalog while the user
        // changes their settings in a second tab. Recheck on failure, too, so
        // that callers can refresh stale settings instead of replacing a key.
        let outcome = async {
            let mut peer = c.peer(&api, &actor, Some(old.revision)).await?;
            let tools = c.catalog(peer.as_mut()).await;
            let (name, version) = peer.info();
            let result = tools.map(|tools| {
                json!({
                    "endpoint": c.url, "server_name": name, "server_version": version,
                    "tools": tools, "matched": tools.len(), "more_available": false,
                })
            });
            peer.close().await;
            result
        }
        .await;
        let revision = load(&api, owner, &actor).await?.revision;
        api.identity
            .begin_authorized(&actor)
            .await
            .map_err(|_| Error::Forbidden)?
            .commit()
            .await
            .map_err(|_| Error::Storage)?;
        if old.revision != revision {
            return Err(Error::Changed);
        }
        outcome
    };
    match tokio::time::timeout(Duration::from_secs(20), run).await {
        Ok(Ok(v)) => api.success("MCPTestResult", v),
        Ok(Err(e)) => status(&api, e),
        Err(_) => status(&api, Error::Remote),
    }
}
pub(super) async fn selected(
    api: &Api,
    actor: &Principal,
    ids: &[String],
) -> Result<BTreeMap<String, Connection>> {
    if ids.is_empty() {
        return Ok(BTreeMap::new());
    }
    let owner = Owner::new(actor.user_id.get())?;
    let list = load(api, owner, actor)
        .await?
        .connections
        .into_iter()
        .filter(|c| c.enabled && ids.contains(&c.id))
        .map(|c| (c.id.clone(), c))
        .collect::<BTreeMap<_, _>>();
    if list.len() != ids.len() {
        return Err(Error::Forbidden);
    }
    Ok(list)
}

pub(crate) fn check_archive(raw: &[u8]) -> Result<()> {
    // Serde also accepts an empty positional array for a defaulted struct.
    // The .81 settings writer always emits an object.
    if raw.iter().find(|b| !b.is_ascii_whitespace()) != Some(&b'{') {
        return Err(Error::InvalidRecord);
    }
    serde_json::from_slice::<Settings>(raw)?;
    Ok(())
}

#[cfg(test)]
mod shape_tests {
    use super::*;

    #[test]
    fn replacing_an_mcp_target_requires_an_inactive_revision_and_new_key() {
        let configured = json!({
            "id": "second", "name": "Range", "url": "https://example.invalid/team",
            "transport": "streamable_http", "preset": "custom", "revision": "old",
            "enabled": true, "allow_write": true, "allow_delete": true,
            "read_tools": ["measure"], "api_key": "original"
        });
        let old = Settings {
            connections: vec![serde_json::from_value(configured.clone()).unwrap()],
            ..Settings::default()
        };
        let mut renamed = old.connections[0].clone();
        renamed.name = "Updated label".into();
        renamed.api_key.clear();
        renamed.reconcile(&old).unwrap();
        assert!(renamed.enabled && renamed.allow_write && renamed.allow_delete);
        assert_eq!(renamed.read_tools, ["measure"]);
        assert_eq!(renamed.api_key, "original");

        for (field, value) in [
            ("url", "https://example.invalid/another-team"),
            ("transport", "sse"),
            ("preset", "wallos"),
        ] {
            let mut next = configured.clone();
            next[field] = json!(value);
            for flag in [
                "enabled",
                "allow_write",
                "allow_delete",
                "api_key",
                "read_tools",
            ] {
                next.as_object_mut().unwrap().remove(flag);
            }
            for flag in [
                "enabled",
                "allow_write",
                "allow_delete",
                "has_key",
                "read_tools",
            ] {
                let mut stale = next.clone();
                stale[flag] = if flag == "read_tools" {
                    json!(["measure"])
                } else {
                    json!(true)
                };
                stale["api_key"] = json!("replacement");
                let mut c: Connection = serde_json::from_value(stale).unwrap();
                assert!(matches!(c.reconcile(&old), Err(Error::InvalidMetadata)));
            }
            let mut off: Connection = serde_json::from_value(next).unwrap();
            off.reconcile(&old).unwrap();
            assert_ne!(off.revision, "old");
            assert!(off.api_key.is_empty() && !off.has_key);
            off.api_key = "replacement".into();
            off.reconcile(&old).unwrap();
            let mut active = Connection {
                enabled: true,
                api_key: String::new(),
                ..off.clone()
            };
            let current = Settings {
                connections: vec![off],
                ..Settings::default()
            };
            active.reconcile(&current).unwrap();
            assert_eq!(active.api_key, "replacement");
        }
    }

    #[test]
    fn connections_are_named_after_replacement_or_patch() {
        for connections in [json!([[]]), json!([[null, "id", "name"]])] {
            let request = json!({"revision": 0, "connections": connections});
            assert!(serde_json::from_value::<Input>(request).is_err());
        }
        let settings = serde_json::from_value::<Input>(
            json!({"connections":[{"id":"local","read_tools":["list"]}]}),
        )
        .unwrap();
        assert_eq!(settings.connections[0].read_tools, ["list"]);
        assert!(
            serde_json::from_str::<Input>(r#"{"connections":null}"#)
                .unwrap()
                .connections
                .is_empty()
        );
    }
}

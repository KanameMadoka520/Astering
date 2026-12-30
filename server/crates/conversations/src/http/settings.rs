mod diagnostics;
mod prompt;
pub(crate) mod service;
mod share;
mod writer;
use super::{Api, Body, NamedJson, resources::Access};
use crate::{Error, Files, Inner, Owner, Result, Uuid};
use astering_agent_runtime::{Options, Provider, SearchProvider, list};
use astering_identity::Principal;
use axum::{
    Extension, Router,
    extract::{DefaultBodyLimit, State},
    response::Response,
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

const RECIPIENT_GRANTS: &str = "SELECT g.id,g.owner_id,o.username,g.source_id,to_char(g.expires_at,'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'),g.allow_automations
            FROM ai_connection_shares g JOIN users o ON o.id=g.owner_id JOIN users u ON u.id=g.recipient_id
            WHERE g.recipient_id=$1 AND g.owner_id=ANY($2) AND g.owner_id<>g.recipient_id AND ($3='' OR g.id=$3)
            AND o.status=0 AND u.status=0 AND COALESCE(o.bot_owner_id,0)=0 AND COALESCE(u.bot_owner_id,0)=0
            AND COALESCE(o.deletion_scheduled_at,TIMESTAMP '0001-01-01')=TIMESTAMP '0001-01-01'
            AND COALESCE(u.deletion_scheduled_at,TIMESTAMP '0001-01-01')=TIMESTAMP '0001-01-01'
            AND (g.expires_at IS NULL OR g.expires_at>now() AT TIME ZONE 'UTC') ORDER BY g.created,g.id";
const DETACH: &str = "DELETE FROM ai_connection_shares WHERE owner_id=$1 AND source_id=ANY($2)";
const MAX_FALLBACK_KEYS: usize = 7;
const PREFERENCES_HINT: &str = "SELECT pg_notify('astering_live_v1','c:' || $1::bigint::text)";
const RECORDING_HINT: &str = "SELECT pg_notify('astering_live_v1','a:' || $1::bigint::text)";

// A scenario edit should refresh the account's other screens, not interrupt
// recording. Both hints are committed only after the settings rename succeeds.
fn notify_preferences(
    tx: &mut sqlx::PgConnection,
    owner: Owner,
    speech_changed: bool,
) -> Result<()> {
    let sql = if speech_changed {
        RECORDING_HINT
    } else {
        PREFERENCES_HINT
    };
    tokio::runtime::Handle::current()
        .block_on(sqlx::query(sql).bind(owner.0).execute(tx))
        .map_err(|_| Error::Storage)?;
    Ok(())
}

type Actor = Extension<(Owner, Principal)>;
pub(super) fn routes() -> Router<Api> {
    Router::new()
        .route("/ai/preferences", get(preferences).post(save_preferences))
        .route("/ai/prompt", get(prompt::preview))
        .route("/ai/models", post(diagnostics::models))
        .route("/ai/speech/providers", get(speech_presets))
        .merge(share::routes())
        .route("/ai/settings/shared-choice", post(choose))
        .layer(DefaultBodyLimit::max(512 * 1024))
        .route(
            "/ai/settings",
            get(settings)
                .post(writer::save)
                .layer(DefaultBodyLimit::max(1024 * 1024)),
        )
        .route(
            "/ai/test",
            post(diagnostics::check).layer(DefaultBodyLimit::max(23 * 1024 * 1024)),
        )
}

// Exact, key-free snapshot of .81 SpeechProviders() in
// pkg/modules/tcyai/speech_providers.go. Availability of live streaming is
// separately checked against installed adapters for each connection.
async fn speech_presets() -> impl axum::response::IntoResponse {
    (
        [("content-type", "application/json")],
        include_str!("settings/speech.json"),
    )
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Preferences {
    #[serde(rename = "$schema", skip_serializing)]
    _schema: Option<String>,
    revision: i64,
    default_profile: String,
    #[serde(deserialize_with = "list")]
    profiles: Vec<Profile>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Profile {
    id: String,
    name: String,
    options: Options,
}
const DEFAULT_CHAT_PROFILE: &str = "full";

impl Preferences {
    // Older clients left this empty when no default was selected. Resolve it
    // without modifying the encrypted record or advancing its revision.
    fn with_default(mut self) -> Self {
        if self.default_profile.is_empty() {
            self.default_profile = DEFAULT_CHAT_PROFILE.into();
        }
        self
    }

    fn validate(&self) -> Result<()> {
        if self.revision < 0 || self.revision >= 9_007_199_254_740_991 || self.profiles.len() > 20 {
            return Err(Error::InvalidPage);
        }
        let mut ids = BTreeSet::from([
            DEFAULT_CHAT_PROFILE,
            "chat",
            "ask",
            "plan",
            "assist",
            "batch",
        ]);
        for p in &self.profiles {
            if !p.id.starts_with("custom-")
                || p.id.len() > 80
                || !ids.insert(p.id.as_str())
                || p.name.trim().is_empty()
                || p.name.chars().count() > 80
                || p.options.validate().is_err()
            {
                return Err(Error::InvalidPage);
            }
        }
        if !ids.contains(self.default_profile.as_str()) {
            return Err(Error::InvalidPage);
        }
        Ok(())
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Choice {
    role: String,
    expected_id: String,
    connection_id: String,
}
struct Grant {
    private: bool,
    id: Uuid,
    owner: Owner,
    name: String,
    binding: String,
    expiry: Option<String>,
    automation: bool,
}
struct Catalog {
    owner: Owner,
    routes: astering_agent_runtime::trusted_models::ModelRoutes,
    private: Value,
    grants: Vec<(Grant, Value)>,
}
#[derive(Default)]
pub(super) struct ProfileVersion {
    pub settings: Option<String>,
    pub preferences: Option<i64>,
}
pub(super) struct Selection {
    pub provider: Provider,
    pub fallback_keys: Vec<(String, Provider)>,
    pub destination: ring::digest::Digest,
    pub search: Option<SearchProvider>,
    pub persona: bool,
    pub id: String,
    pub image: bool,
    pub window: u64,
    pub context: astering_agent_runtime::ContextPolicy,
}

impl Selection {
    pub fn credential_ids(&self) -> impl Iterator<Item = &str> {
        std::iter::once("").chain(self.fallback_keys.iter().map(|(id, _)| id.as_str()))
    }

    pub fn credential(&self, id: &str) -> Option<&Provider> {
        if id.is_empty() {
            return Some(&self.provider);
        }
        self.fallback_keys
            .iter()
            .find_map(|(slot, provider)| (slot == id).then_some(provider))
    }
}

pub(super) fn retry_credential(failure: astering_agent_runtime::Failure, emitted: bool) -> bool {
    // These are explicit HTTP request rejections. Decode errors and
    // interrupted requests can occur after billable model or provider work.
    !emitted
        && matches!(
            failure,
            astering_agent_runtime::Failure::Http(401 | 402 | 429)
                | astering_agent_runtime::Failure::Credential(_)
        )
}

fn read(inner: &Inner, owner: Owner) -> Result<Value> {
    let bytes =
        Files::settings(&inner.base, &inner.key, owner, false).and_then(|f| f.load_settings());
    match bytes {
        Ok(buf) => {
            let v: Value = serde_json::from_slice(&buf)?;
            if !v.is_object() {
                return Err(Error::InvalidRecord);
            }
            Ok(v)
        }
        Err(Error::Missing) => Ok(json!({})),
        Err(error) => Err(error),
    }
}
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn connections(v: &Value) -> &[Value] {
    v["connections"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
}
fn owner_connection<'a>(v: &'a Value, id: &str) -> Option<&'a Value> {
    if id.is_empty() || id.starts_with("shared-") {
        return None;
    }
    let mut found = connections(v).iter().filter(|c| text(c, "id") == id);
    let c = found.next()?;
    (found.next().is_none() && c["speech"]["disabled"] != true).then_some(c)
}
fn protocol(c: &Value) -> &str {
    match text(c, "protocol") {
        "" if c["kind"] == "transcription" => "openai-transcription",
        "" => "openai-chat",
        p => p,
    }
}
fn capabilities(c: &Value) -> Value {
    let mut max = c["max_output_tokens"].as_u64().unwrap_or(0);
    let mut window = c["context_window"].as_u64().unwrap_or(0);
    let mut input = c["input_types"].clone();
    if url::Url::parse(text(c, "base_url")).is_ok_and(|u| {
        u.scheme() == "https" && u.host_str() == Some("api.deepseek.com") && u.port().is_none()
    }) && matches!(text(c, "model"), "deepseek-flash" | "deepseek-v4-pro")
    {
        if window == 0 {
            window = 1_048_576
        }
        if max == 0 {
            max = 393_216
        }
        if input.as_array().is_none_or(Vec::is_empty) && c["model"] == "deepseek-flash" {
            input = json!(["text", "image"])
        }
    }
    if max == 0 && protocol(c) == "anthropic" {
        max = 128_000
    }
    if input.as_array().is_none_or(Vec::is_empty) {
        input = json!(["text"])
    }
    json!({"max_output_tokens":max,"context_window":window,"input_types":input})
}
fn select(v: &Value, keys: &[&str]) -> Value {
    let mut out = json!({});
    for k in keys {
        if !v[k].is_null() {
            out[k] = v[k].clone()
        }
    }
    out
}
fn owned(c: &Value) -> Value {
    let mut v = select(
        c,
        &[
            "id",
            "name",
            "kind",
            "model",
            "base_url",
            "auto_compact_tokens",
            "disable_auto_compact",
            "web_search_protocol",
            "web_search_base_url",
            "web_search_model",
            "context_window",
            "max_output_tokens",
            "input_types",
            "output_token_field",
            "non_streaming",
        ],
    );
    if c["speech"].is_object() {
        v["speech"] = select(
            &c["speech"],
            &[
                "delay",
                "provider",
                "language",
                "prompt",
                "hotwords",
                "vocabulary_id",
                "workspace_id",
                "app_id",
                "resource_id",
                "disabled",
            ],
        );
    }
    v["has_key"] = (!text(c, "api_key").is_empty()).into();
    if let Some(keys) = c["fallback_keys"]
        .as_array()
        .filter(|keys| !keys.is_empty())
    {
        v["fallback_keys"] = Value::Array(keys.iter().map(|k| select(k, &["id"])).collect());
    }
    v["resolved"] = capabilities(c);
    v["protocol"] = protocol(c).into();
    v
}
fn shared(g: &Grant, c: &Value) -> Value {
    let mut v = select(c, &["name", "kind", "model", "web_search_protocol"]);
    v["id"] = format!("shared-{}", g.id).into();
    v["shared_by"] = g.name.clone().into();
    if !g.private
        && let Ok(url) = url::Url::parse(text(c, "base_url"))
        && let Some(host) = url.host_str()
        && !host.contains('{')
    {
        v["host"] = host.into();
    }
    if let Some(exp) = &g.expiry {
        v["expires_at"] = exp.clone().into()
    }
    v["allow_automations"] = g.automation.into();
    v["resolved"] = capabilities(c);
    v["non_streaming"] = (c["non_streaming"] == true).into();
    v["disable_auto_compact"] = (c["disable_auto_compact"] == true).into();
    v["protocol"] = protocol(c).into();
    // Advertise only adapters mounted in this server.
    let speech = service::audio::provider(c).ok();
    v["short_live"] = speech
        .as_ref()
        .and_then(|p| p.short_rate())
        .is_some()
        .into();
    v["notes_live"] = speech.and_then(|p| p.live_rate()).is_some().into();
    v
}

fn preferences_of(v: &Value) -> Result<Preferences> {
    let prefs: Preferences = if v["preferences"].is_null() {
        Preferences::default()
    } else {
        serde_json::from_value(v["preferences"].clone())?
    };
    Ok(prefs.with_default())
}

impl crate::Directory {
    pub fn private_models(
        &mut self,
        routes: astering_agent_runtime::trusted_models::ModelRoutes,
    ) -> std::result::Result<(), &'static str> {
        let inner = std::sync::Arc::get_mut(&mut self.0)
            .ok_or("Bind private models before sharing the directory")?;
        inner.private_models = routes;
        Ok(())
    }
}

impl Catalog {
    fn public(&self) -> Result<Value> {
        let v = &self.private;
        let models: Vec<_> = connections(v).iter().map(owned).collect();
        let shares: Vec<_> = self.grants.iter().map(|(g, c)| shared(g, c)).collect();
        let mut public = json!({
            "connections":models,"assistant":text(v,"assistant"),
            "transcription":text(v,"transcription"),"cleanup":text(v,"cleanup"),
            "preferences":preferences_of(v)?,
        });
        // Unset persona means the default tone, distinct on the wire from
        // explicitly selecting it. As in .81, empty grants are omitted.
        if let persona @ ("arona" | "none") = text(v, "persona") {
            public["persona"] = persona.into();
        }
        if !shares.is_empty() {
            public["shared_connections"] = Value::Array(shares);
        }
        Ok(public)
    }
    fn bound(
        &self,
        id: &str,
    ) -> Result<(
        &Value,
        Option<Uuid>,
        astering_agent_runtime::trusted_models::ModelRoute<'_>,
    )> {
        let (connection, grant, owner) = if let Some(token) = id.strip_prefix("shared-") {
            let (g, c) = self
                .grants
                .iter()
                .find(|(g, _)| g.id.to_string() == token)
                .ok_or(Error::Forbidden)?;
            (c, Some(g.id), g.owner)
        } else {
            (
                owner_connection(&self.private, id).ok_or(Error::Forbidden)?,
                None,
                self.owner,
            )
        };
        let route = self
            .routes
            .resolve(
                owner.0,
                text(connection, "id"),
                grant.is_some(),
                text(connection, "base_url"),
                protocol(connection),
            )
            .map_err(|_| Error::Forbidden)?;
        Ok((connection, grant, route))
    }
    fn find(&self, key: &str) -> Result<Selection> {
        let id = if key.is_empty() {
            text(&self.private, "assistant")
        } else {
            key
        };
        let (connection, grant, route) = self.bound(id)?;
        if connection["kind"] != "chat" {
            return Err(Error::Forbidden);
        }
        let resolved = capabilities(connection);
        let mut provider = Provider::new(
            text(connection, "base_url"),
            protocol(connection),
            text(connection, "model"),
            text(connection, "api_key").to_owned(),
            connection["non_streaming"] != true,
        )
        .and_then(|p| p.routed(route))
        .and_then(|p| {
            p.capacity(
                resolved["max_output_tokens"].as_u64().unwrap_or_default(),
                text(connection, "output_token_field"),
            )
        })
        .map_err(|_| Error::InvalidPage)?;
        // Shared providers expose only the grant ID. Bind standalone
        // receipts to the resolved destination before replacing its label.
        let destination =
            ring::digest::digest(&ring::digest::SHA256, provider.endpoint().as_bytes());
        if let Some(grant) = grant {
            provider = provider.shared(grant)
        }
        let web = text(connection, "web_search_protocol");
        let base = text(connection, "base_url");
        let custom = text(connection, "web_search_base_url");
        let search_base = if !custom.is_empty() {
            custom
        } else if web == "deepseek"
            && url::Url::parse(base)
                .ok()
                .is_some_and(|url| url.origin().ascii_serialization() == "https://api.deepseek.com")
        {
            "https://api.deepseek.com/v1"
        } else {
            base
        };
        // Imported connections may have outdated search settings. Don't
        // reject unrelated chat, but never resolve them to a different host.
        let search = if web.is_empty() {
            None
        } else {
            SearchProvider::new(
                &provider,
                search_base,
                web,
                text(connection, "web_search_model"),
            )
            .ok()
        };
        let fallback_keys = connection["fallback_keys"]
            .as_array()
            .into_iter()
            .flatten()
            .take(MAX_FALLBACK_KEYS)
            .filter_map(|row| {
                let id = text(row, "id");
                let key = text(row, "api_key");
                (!id.is_empty() && !key.is_empty())
                    .then(|| (id.to_owned(), provider.with_credential(key.to_owned())))
            })
            .collect();
        Ok(Selection {
            provider,
            fallback_keys,
            destination,
            search,
            persona: self.private["persona"] != "none",
            id: id.to_owned(),
            image: resolved["input_types"]
                .as_array()
                .is_some_and(|a| a.iter().any(|k| k == "image")),
            window: resolved["context_window"].as_u64().unwrap_or_default(),
            context: astering_agent_runtime::ContextPolicy {
                window: resolved["context_window"].as_u64().unwrap_or_default(),
                output: resolved["max_output_tokens"].as_u64().unwrap_or_default(),
                disabled: connection["disable_auto_compact"] == true,
                threshold: connection["auto_compact_tokens"]
                    .as_u64()
                    .unwrap_or_default(),
            },
        })
    }
}

fn grants(access: &Access, trusted: &[i64], id: &str) -> Result<Vec<Grant>> {
    if trusted.is_empty() {
        return Ok(vec![]);
    }
    let mut tx = access.guard()?;
    let rows = tokio::runtime::Handle::current()
        .block_on(
            sqlx::query_as::<_, (String, i64, String, String, Option<String>, bool)>(
                RECIPIENT_GRANTS,
            )
            .bind(access.principal.user_id.get())
            .bind(trusted)
            .bind(id)
            .fetch_all(&mut *tx),
        )
        .map_err(|_| Error::Storage)?;
    Ok(rows
        .into_iter()
        .filter_map(|(id, uid, name, binding, expiry, automation)| {
            if binding.is_empty() {
                return None;
            }
            Some(Grant {
                private: false,
                id: Uuid::parse_str(&id).ok()?,
                owner: Owner::new(uid).ok()?,
                name,
                binding,
                expiry,
                automation,
            })
        })
        .collect())
}
fn load(
    inner: &Inner,
    owner: Owner,
    access: &Access,
    trusted: &[i64],
    only: Option<&str>,
) -> Result<Catalog> {
    let private = read(inner, owner)?;
    let mut found = vec![];
    let filter = match only {
        Some(key) => {
            let target = if key.is_empty() {
                text(&private, "assistant")
            } else {
                key
            };
            let Some(token) = target.strip_prefix("shared-") else {
                return Ok(Catalog {
                    owner,
                    routes: inner.private_models.clone(),
                    private,
                    grants: found,
                });
            };
            if Uuid::parse_str(token).is_err() {
                return Err(Error::Forbidden);
            }
            token
        }
        None => "",
    };
    let mut sources = BTreeMap::new();
    for mut grant in grants(access, trusted, filter)? {
        if access.principal.is_automation() && !grant.automation {
            if !filter.is_empty() && grant.id.to_string() == filter {
                return Err(Error::AutomationDenied);
            }
            continue;
        }
        let record = sources
            .entry(grant.owner.0)
            .or_insert_with(|| read(inner, grant.owner).unwrap_or_default());
        let Some(map) = record["share_sources"].as_object() else {
            continue;
        };
        let mut matches = map
            .iter()
            .filter(|(_, key)| key.as_str() == Some(&grant.binding));
        let Some((id, _)) = matches.next() else {
            continue;
        };
        if matches.next().is_none()
            && let Some(c) = owner_connection(record, id)
            && let Ok(route) = inner.private_models.resolve(
                grant.owner.0,
                id,
                true,
                text(c, "base_url"),
                protocol(c),
            )
        {
            grant.private = route.is_private();
            found.push((grant, c.clone()));
        }
    }
    Ok(Catalog {
        owner,
        routes: inner.private_models.clone(),
        private,
        grants: found,
    })
}

impl Api {
    pub(super) async fn select(&self, principal: Principal, key: String) -> Result<Selection> {
        self.resolve_selection(principal, key, ProfileVersion::default(), |_, _| Ok(()))
            .await
            .map(|(selection, ())| selection)
    }

    /// The caller sets the civil clock even when the provider belongs to
    /// another account. Resolve once per admission, not on every tool call.
    pub(super) async fn select_for_run(
        &self,
        principal: Principal,
        key: String,
        expected: ProfileVersion,
    ) -> Result<(Selection, chrono_tz::Tz)> {
        self.resolve_selection(principal, key, expected, |access, tx| {
            let zone = tokio::runtime::Handle::current()
                .block_on(
                    sqlx::query_scalar::<_, Option<String>>(
                        "SELECT timezone FROM users WHERE id=$1",
                    )
                    .bind(access.principal.user_id.get())
                    .fetch_one(tx),
                )
                .map_err(|_| Error::Storage)?;
            Ok(account_zone(
                zone.as_deref(),
                access.identity.default_timezone(),
            ))
        })
        .await
    }

    async fn resolve_selection<T: Send + 'static>(
        &self,
        principal: Principal,
        key: String,
        expected: ProfileVersion,
        resolve: impl FnOnce(&Access, &mut sqlx::PgConnection) -> Result<T> + Send + 'static,
    ) -> Result<(Selection, T)> {
        let owner = Owner::new(principal.user_id.get())?;
        let trusted = self.operators.clone();
        let permit = self.directory.0.readers.for_actor(&principal).await?;
        let access = self.access(principal);
        self.directory
            .dispatch(permit, move |inner, cancel| {
                cancel.check()?;
                let extra = {
                    let mut tx = access.guard()?;
                    resolve(&access, &mut tx)?
                };
                let catalog = load(inner, owner, &access, &trusted, Some(&key))?;
                if let Some(version) = expected.settings
                    && writer::revision(&catalog.private)? != version
                {
                    return Err(Error::Changed);
                }
                if let Some(version) = expected.preferences
                    && preferences_of(&catalog.private)?.revision != version
                {
                    return Err(Error::Changed);
                }
                // Only an authenticated caller with no explicit choice and
                // no default may receive the legacy setup prompt. Never turn
                // revoked grants, invalid profiles or I/O errors into a run.
                if key.is_empty() && text(&catalog.private, "assistant").is_empty() {
                    return Err(Error::NoAssistant);
                }
                Ok((catalog.find(&key)?, extra))
            })
            .await
    }
}
fn account_zone(zone: Option<&str>, server: &str) -> chrono_tz::Tz {
    zone.and_then(|z| z.parse().ok())
        .or_else(|| server.parse().ok())
        .unwrap_or(chrono_tz::UTC)
}
enum Edit {
    Read,
    Choose(Choice),
    Save(writer::Settings, Option<String>),
}
async fn settings(State(api): State<Api>, actor: Actor) -> Response {
    catalog(api, actor, Edit::Read).await
}
async fn choose(State(api): State<Api>, actor: Actor, input: Body<Choice>) -> Response {
    let Ok(NamedJson(body)) = input else {
        return api.invalid();
    };
    if body.expected_id.chars().count() > 80 || body.connection_id.chars().count() > 80 {
        return api.invalid();
    }
    catalog(api, actor, Edit::Choose(body)).await
}
// Grant changes signal recipients via migration 0004. A name-only
// change preserves the grant and updates just the encrypted settings.
const RENAME_HINT: &str = "SELECT pg_notify('astering_live_v1','a:' || recipient_id::text)
 FROM ai_connection_shares WHERE owner_id=$1 AND source_id=ANY($2)
 AND (expires_at IS NULL OR expires_at>now())";

fn renamed_sources(old: &Value, next: &Value) -> Vec<String> {
    let Some(sources) = next["share_sources"].as_object() else {
        return Vec::new();
    };
    sources
        .iter()
        .filter_map(|(id, binding)| {
            let previous = owner_connection(old, id)?;
            let current = owner_connection(next, id)?;
            (previous["name"] != current["name"]).then_some(binding.as_str()?.to_owned())
        })
        .collect()
}

fn personal_speech(v: &Value) -> BTreeMap<&str, BTreeMap<&str, &Value>> {
    connections(v)
        .iter()
        .filter(|connection| connection["kind"] == "transcription")
        .filter_map(|connection| {
            Some((
                text(connection, "id"),
                connection
                    .as_object()?
                    .iter()
                    .filter(|(name, _)| name.as_str() != "name")
                    .map(|(name, value)| (name.as_str(), value))
                    .collect(),
            ))
        })
        .collect()
}

async fn catalog(api: Api, Extension((owner, principal)): Actor, input: Edit) -> Response {
    let trusted = api.operators.clone();
    let access = api.access(principal);
    let save = !matches!(input, Edit::Read);
    let lane = if save {
        &api.directory.0.writers
    } else {
        &api.directory.0.readers
    };
    let result = api
        .directory
        .job(lane, move |inner, cancel| {
            let account = inner.account(owner);
            let _lock = account.settings.lock();
            let _lease = save.then(|| inner.settings_lease(owner)).transpose()?;
            cancel.check()?;
            let mut catalog = load(inner, owner, &access, &trusted, None)?;
            let mut detached = vec![];
            let mut renamed = Vec::new();
            let mut speech_changed = false;
            match input {
                Edit::Read => {}
                Edit::Save(body, expected) => {
                    if let Some(expected) = expected
                        && writer::revision(&catalog.private)? != expected
                    {
                        return Err(Error::Changed);
                    }
                    let (next, removed) = body.apply(&catalog)?;
                    renamed = renamed_sources(&catalog.private, &next);
                    speech_changed = text(&catalog.private, "transcription")
                        != text(&next, "transcription")
                        || personal_speech(&catalog.private) != personal_speech(&next);
                    catalog.private = next;
                    detached = removed;
                }
                Edit::Choose(choice) => {
                    let kind = match choice.role.as_str() {
                        "assistant" | "cleanup" => "chat",
                        "transcription" => "transcription",
                        _ => return Err(Error::InvalidPage),
                    };
                    let old = text(&catalog.private, &choice.role);
                    if choice.expected_id != old
                        || (choice.connection_id.is_empty() && !old.starts_with("shared-"))
                    {
                        return Err(Error::Changed);
                    }
                    if !choice.connection_id.is_empty()
                        && !catalog.grants.iter().any(|(g, c)| {
                            format!("shared-{}", g.id) == choice.connection_id && c["kind"] == kind
                        })
                    {
                        // The caller may edit their own defaults. Invalid, foreign,
                        // expired and mismatched references are indistinguishable.
                        return Err(Error::UnavailableChoice);
                    }
                    speech_changed = choice.role == "transcription" && choice.connection_id != old;
                    catalog.private[&choice.role] = choice.connection_id.into();
                    catalog.private["settings_revision"] = Uuid::new_v4().to_string().into();
                }
            }
            let mut out = catalog.public()?;
            let revision = writer::revision(&catalog.private)?;
            let mut admin = share::settings_tx(&access, &trusted)?;
            if let Some(tx) = &mut admin {
                share::controls(owner, &catalog.private, tx, &mut out, &inner.private_models)?;
            }
            if save {
                let mut tx = match admin {
                    Some(tx) => tx,
                    None => access.guard()?,
                };
                notify_preferences(&mut tx, owner, speech_changed)?;
                if !renamed.is_empty() {
                    tokio::runtime::Handle::current()
                        .block_on(
                            sqlx::query(RENAME_HINT)
                                .bind(owner.0)
                                .bind(&renamed)
                                .execute(&mut *tx),
                        )
                        .map_err(|_| Error::Storage)?;
                }
                if !detached.is_empty() {
                    // A detached source is already unusable after atomic rename.
                    // DB cleanup is scoped to this owner. An interrupted commit
                    // leaves only stale, unresolvable rows, never live access.
                    tokio::runtime::Handle::current()
                        .block_on(
                            sqlx::query(DETACH)
                                .bind(owner.0)
                                .bind(&detached)
                                .execute(&mut *tx),
                        )
                        .map_err(|_| Error::Storage)?;
                }
                let files = Files::settings(&inner.base, &inner.key, owner, true)?;
                files.save_settings(serde_json::to_vec(&catalog.private)?, || cancel.check())?;
                tokio::runtime::Handle::current()
                    .block_on(tx.commit())
                    .map_err(|_| Error::Unknown)?;
            }
            Ok((out, revision))
        })
        .await;
    writer::present(&api, result)
}
async fn preferences(State(api): State<Api>, Extension((owner, _)): Actor) -> Response {
    match api
        .directory
        .job(&api.directory.0.readers, move |inner, _| {
            preferences_of(&read(inner, owner)?)
        })
        .await
    {
        Ok(data) => api.success("AssistantPreferences", data),
        Err(e) => api.error(e),
    }
}
async fn save_preferences(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    input: Body<Value>,
) -> Response {
    let Ok(NamedJson(submitted)) = input else {
        return api.invalid();
    };
    if submitted["profiles"].as_array().is_some_and(|profiles| {
        profiles
            .iter()
            .any(|p| !p.is_object() || !super::named_options(&p["options"]))
    }) {
        return api.invalid();
    }
    // Ad-hoc runs have safe defaults. A saved scenario must instead carry
    // both choices explicitly, just as .81 validates validAssistantOptions.
    // Keep this check at the HTTP boundary so legacy records stay readable.
    let missing_policy = submitted["profiles"].as_array().is_some_and(|profiles| {
        profiles.iter().any(|p| {
            let options = &p["options"];
            options.get("mode").is_none() || options.get("approval").is_none()
        })
    });
    let Ok(prefs) = serde_json::from_value::<Preferences>(submitted) else {
        return api.invalid();
    };
    if missing_policy {
        return api.failure(
            axum::http::StatusCode::BAD_REQUEST,
            "Missing scenario permissions",
        );
    }
    let mut prefs = prefs.with_default();
    if prefs.validate().is_err() {
        return api.invalid();
    }
    let access = api.access(principal);
    match api
        .directory
        .job(&api.directory.0.writers, move |inner, cancel| {
            let account = inner.account(owner);
            let _lock = account.settings.lock();
            let _lease = inner.settings_lease(owner)?;
            cancel.check()?;
            let mut private = read(inner, owner)?;
            if preferences_of(&private)?.revision != prefs.revision {
                return Err(Error::Changed);
            }
            prefs.revision += 1;
            private["preferences"] = json!(prefs);
            let files = Files::settings(&inner.base, &inner.key, owner, true)?;
            let mut tx = access.guard()?;
            notify_preferences(&mut tx, owner, false)?;
            files.save_settings(serde_json::to_vec(&private)?, || cancel.check())?;
            tokio::runtime::Handle::current()
                .block_on(tx.commit())
                .map_err(|_| Error::Unknown)?;
            Ok(prefs)
        })
        .await
    {
        Ok(data) => api.success("AssistantPreferences", data),
        Err(e) => api.error(e),
    }
}

#[cfg(test)]
mod profile_tests {
    use super::*;

    #[test]
    fn builtins_and_legacy_defaults_are_consistent() {
        assert_eq!(preferences_of(&json!({})).unwrap().default_profile, "full");
        for id in ["", "full", "chat", "ask", "plan", "assist", "batch"] {
            let raw = json!({"preferences":{"revision":7,"default_profile":id,"profiles":[]}});
            let value = preferences_of(&raw).unwrap();
            value.validate().unwrap();
            assert_eq!(value.revision, 7);
            assert_eq!(
                value.default_profile,
                if id.is_empty() { "full" } else { id }
            );
            assert_eq!(raw["preferences"]["default_profile"], id);
        }
        for id in ["other", "custom-missing"] {
            let raw = json!({"preferences":{"default_profile":id}});
            assert!(preferences_of(&raw).unwrap().validate().is_err());
        }
    }
}

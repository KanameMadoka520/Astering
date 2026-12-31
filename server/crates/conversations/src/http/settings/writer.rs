//! Write DTOs double as the ordered .81 share version projection. Do not add
//! private fields to the API projection or accept share bindings from clients.
use super::*;
use astering_partial::object::Object;
use axum::http::{HeaderMap, StatusCode};
use ring::digest::{SHA256, digest};
use url::Url;

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Settings {
    #[serde(rename = "$schema")]
    _schema: Option<String>,
    #[serde(deserialize_with = "crate::http::records")]
    connections: Vec<Connection>,
    persona: String,
    assistant: String,
    transcription: String,
    cleanup: String,
}

fn empty<T: Default + PartialEq>(v: &T) -> bool {
    *v == T::default()
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
struct Speech {
    #[serde(skip_serializing_if = "String::is_empty")]
    delay: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    provider: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    language: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    prompt: String,
    #[serde(skip_serializing_if = "Vec::is_empty", deserialize_with = "list")]
    hotwords: Vec<String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    vocabulary_id: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    workspace_id: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    app_id: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    resource_id: String,
    #[serde(skip_serializing_if = "empty")]
    disabled: bool,
}

impl Speech {
    fn valid(&self) -> bool {
        matches!(
            self.delay.as_str(),
            "" | "minimal" | "low" | "medium" | "high" | "xhigh"
        ) && self.provider.chars().count() <= 40
            && self.language.chars().count() <= 35
            && self.prompt.chars().count() <= 8000
            && self.hotwords.len() <= 100
            && self.hotwords.iter().all(|w| {
                !w.trim().is_empty()
                    && w.chars().count() <= 200
                    && !w.contains(['<', '>', '\n', '\r'])
            })
            && [&self.vocabulary_id, &self.app_id, &self.resource_id]
                .iter()
                .all(|v| v.chars().count() <= 200 && !v.contains(char::is_control))
            && self.workspace_id.len() <= 100
            && self
                .workspace_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    }
}

fn speech<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Option<Speech>, D::Error> {
    Ok(Option::<Object<Speech>>::deserialize(d)?.map(|Object(value)| value))
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
struct Connection {
    #[serde(skip_serializing)]
    copy_key_from: String,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "speech")]
    speech: Option<Speech>,
    #[serde(skip_serializing_if = "empty")]
    auto_compact_tokens: u64,
    #[serde(skip_serializing_if = "empty")]
    disable_auto_compact: bool,
    #[serde(skip_serializing_if = "String::is_empty")]
    web_search_protocol: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    web_search_base_url: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    web_search_model: String,
    #[serde(skip_serializing_if = "empty")]
    context_window: u64,
    #[serde(skip_serializing_if = "empty")]
    max_output_tokens: u64,
    #[serde(skip_serializing_if = "Vec::is_empty", deserialize_with = "list")]
    input_types: Vec<String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    output_token_field: String,
    #[serde(skip_serializing_if = "empty")]
    non_streaming: bool,
    protocol: String,
    id: String,
    name: String,
    base_url: String,
    model: String,
    kind: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    api_key: String,
    #[serde(
        skip_serializing_if = "Option::is_none",
        deserialize_with = "fallback_entries"
    )]
    fallback_keys: Option<Vec<FallbackKey>>,
    #[serde(skip_deserializing)]
    has_key: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct FallbackKey {
    id: String,
    #[serde(default)]
    api_key: String,
}

fn fallback_entries<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<Vec<FallbackKey>>, D::Error> {
    Ok(Option::<Vec<Object<FallbackKey>>>::deserialize(d)?
        .map(|keys| keys.into_iter().map(|Object(key)| key).collect()))
}

fn socket(protocol: &str) -> bool {
    matches!(
        protocol,
        "dashscope-asr"
            | "qwen-asr-realtime"
            | "volcengine-asr"
            | "openai-realtime"
            | "elevenlabs-realtime"
            | "soniox-realtime"
    )
}
fn native(protocol: &str) -> bool {
    socket(protocol)
        || matches!(
            protocol,
            "dashscope-file-asr" | "elevenlabs-transcription" | "mimo-asr" | "sensevoice"
        )
}
fn endpoint(raw: &str, socket: bool) -> Result<Url> {
    let url = Url::parse(raw).map_err(|_| Error::InvalidPage)?;
    if (url.scheme() != "https" && !(socket && url.scheme() == "wss"))
        || !raw.starts_with(&format!("{}://", url.scheme()))
        || url.host_str().is_none()
        || raw.contains(['\\', '\r', '\n', '\t'])
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(Error::InvalidPage);
    }
    Ok(url)
}

impl Connection {
    fn validate(&mut self) -> Result<()> {
        self.base_url = self.base_url.trim().trim_end_matches('/').into();
        self.web_search_base_url = self.web_search_base_url.trim().trim_end_matches('/').into();
        self.web_search_model = self.web_search_model.trim().into();
        if self.protocol.is_empty() {
            self.protocol = if self.kind == "transcription" {
                "openai-transcription"
            } else {
                "openai-chat"
            }
            .into();
        }
        let p = self.protocol.as_str();
        let kind_ok = match self.kind.as_str() {
            "chat" => {
                matches!(
                    p,
                    "openai-chat" | "openai-responses" | "anthropic" | "gemini"
                ) && self.speech.is_none()
            }
            "transcription" => {
                matches!(p, "openai-transcription" | "openai-audio" | "gemini") || native(p)
            }
            _ => false,
        };
        let inputs = &self.input_types;
        let capabilities_ok = inputs.is_empty()
            || inputs.iter().any(|t| t == "text")
                && (inputs.len() == 1 || inputs.len() == 2 && inputs.iter().any(|t| t == "image"));
        if !kind_ok
            || !capabilities_ok
            || self.id.starts_with("shared-")
            || [(&self.id, 80), (&self.name, 100), (&self.model, 150)]
                .iter()
                .any(|(v, n)| {
                    v.trim().is_empty() || v.chars().count() > *n || v.contains(char::is_control)
                })
            || self.copy_key_from.chars().count() > 80
            || self.api_key.contains(char::is_control)
            || self.fallback_keys.as_ref().is_some_and(|keys| {
                keys.len() > MAX_FALLBACK_KEYS
                    || self.kind != "chat" && !keys.is_empty()
                    || keys.iter().any(|key| {
                        key.id.is_empty()
                            || key.id.len() > 80
                            || !key
                                .id
                                .bytes()
                                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
                            || key.api_key.len() > 4096
                            || !key.api_key.bytes().all(|c| c.is_ascii_graphic())
                    })
            })
            || [
                self.auto_compact_tokens,
                self.context_window,
                self.max_output_tokens,
            ]
            .iter()
            .any(|v| *v > 9_007_199_254_740_991)
            || !matches!(
                self.output_token_field.as_str(),
                "" | "max_tokens" | "max_completion_tokens"
            )
            || !matches!(
                self.web_search_protocol.as_str(),
                "" | "deepseek" | "openai-chat" | "openai-responses" | "anthropic" | "gemini"
            )
            || (!self.web_search_protocol.is_empty() && self.kind != "chat")
            || self.web_search_model.chars().count() > 150
            || self.speech.as_ref().is_some_and(|s| !s.valid())
        {
            return Err(Error::InvalidPage);
        }
        let workspace = self
            .speech
            .as_ref()
            .map(|s| s.workspace_id.as_str())
            .unwrap_or_default();
        if self.base_url.contains("{workspace_id}") && workspace.is_empty() {
            return Err(Error::InvalidPage);
        }
        let base = endpoint(
            &self.base_url.replace("{workspace_id}", workspace),
            socket(p),
        )?;
        if !self.web_search_base_url.is_empty()
            && endpoint(&self.web_search_base_url, false)?.origin() != base.origin()
        {
            return Err(Error::InvalidPage);
        }
        Ok(())
    }
    fn same_endpoint(&self, before: &Value) -> bool {
        if self.base_url != text(before, "base_url") {
            return false;
        }
        let p = protocol(before);
        if !native(p) && !native(&self.protocol) {
            return true;
        }
        let speech = self.speech.as_ref();
        p == self.protocol
            && text(&before["speech"], "workspace_id")
                == speech.map(|s| s.workspace_id.as_str()).unwrap_or_default()
            && text(&before["speech"], "app_id")
                == speech.map(|s| s.app_id.as_str()).unwrap_or_default()
    }

    fn same_share_destination(&self, before: &Value) -> bool {
        let address = |field| text(before, field).trim().trim_end_matches('/');
        self.kind == text(before, "kind")
            && self.base_url == address("base_url")
            && self.protocol == protocol(before)
            && self.web_search_base_url == address("web_search_base_url")
            && self.web_search_protocol == text(before, "web_search_protocol")
            && match &self.speech {
                Some(speech) => {
                    let old = &before["speech"];
                    speech.workspace_id == text(old, "workspace_id")
                        && speech.app_id == text(old, "app_id")
                        && speech.resource_id == text(old, "resource_id")
                }
                None => ["workspace_id", "app_id", "resource_id"]
                    .iter()
                    .all(|field| text(&before["speech"], field).is_empty()),
            }
    }

    fn key(&mut self, old: &Value) -> Result<()> {
        let find = |id: &str| connections(old).iter().find(|c| text(c, "id") == id);
        let before = find(&self.id);
        if !self.copy_key_from.is_empty() {
            if before.is_some() || !self.api_key.is_empty() || self.kind != "chat" {
                return Err(Error::InvalidPage);
            }
            let source = owner_connection(old, &self.copy_key_from).ok_or(Error::InvalidPage)?;
            if source["kind"] != "chat"
                || protocol(source) != self.protocol
                || text(source, "api_key").is_empty()
                || !self.same_endpoint(source)
            {
                return Err(Error::InvalidPage);
            }
            self.api_key = text(source, "api_key").into();
        } else if self.api_key.is_empty()
            && let Some(previous) = before
            && !text(previous, "api_key").is_empty()
        {
            if !self.same_endpoint(previous) {
                return Err(Error::InvalidPage);
            }
            self.api_key = text(previous, "api_key").into()
        }
        Ok(())
    }

    fn fallback_keys(&mut self, old: &Value) -> Result<()> {
        let before = connections(old).iter().find(|c| text(c, "id") == self.id);
        let saved = before
            .and_then(|c| c["fallback_keys"].as_array())
            .map(Vec::as_slice)
            .unwrap_or_default();
        let same_destination = before.is_some_and(|c| {
            self.kind == "chat" && protocol(c) == self.protocol && self.same_endpoint(c)
        });
        if self.fallback_keys.is_none() && !saved.is_empty() {
            if !same_destination {
                return Err(Error::InvalidPage);
            }
            self.fallback_keys = Some(serde_json::from_value(Value::Array(saved.to_vec()))?);
        }
        let Some(keys) = self.fallback_keys.as_mut() else {
            return Ok(());
        };
        let mut ids = BTreeSet::new();
        let mut secrets = BTreeSet::from([self.api_key.as_str()]);
        for key in keys.iter_mut() {
            if key.api_key.is_empty()
                && same_destination
                && let Some(previous) = saved.iter().find(|k| text(k, "id") == key.id)
            {
                key.api_key = text(previous, "api_key").into();
            }
            if key.api_key.trim().is_empty()
                || !ids.insert(key.id.as_str())
                || !secrets.insert(key.api_key.as_str())
            {
                return Err(Error::InvalidPage);
            }
        }
        if !keys.is_empty() && self.api_key.is_empty() {
            return Err(Error::InvalidPage);
        }
        if keys.is_empty() {
            self.fallback_keys = None;
        }
        Ok(())
    }
}

fn hash(data: &[u8]) -> String {
    digest(&SHA256, data)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

pub(super) fn version(c: &Value) -> Result<String> {
    // Match Go json.Marshal, including HTML escapes and U+2028 / U+2029.
    let mut redacted = owned(c);
    let obj = redacted.as_object_mut().ok_or(Error::InvalidRecord)?;
    obj.remove("has_key");
    obj.remove("resolved");
    obj.remove("fallback_keys");
    let clean: Connection = serde_json::from_value(redacted)?;
    let wire = serde_json::to_string(&clean)?
        .replace('&', "\\u0026")
        .replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    Ok(hash(wire.as_bytes()))
}

// Optional optimistic concurrency for new clients; old clients still submit
// the complete writable DTO. Never derive a version directly from a secret.
pub(super) fn revision(private: &Value) -> Result<String> {
    let safe = connections(private).iter().map(owned).collect::<Vec<_>>();
    let mut data = select(
        private,
        &[
            "assistant",
            "transcription",
            "cleanup",
            "persona",
            "settings_revision",
        ],
    );
    data["connections"] = json!(safe);
    Ok(hash(&serde_json::to_vec(&data)?))
}

impl Settings {
    pub(super) fn apply(
        mut self,
        catalog: &Catalog,
        mut destination_in_use: impl FnMut(&str) -> Result<bool>,
    ) -> Result<(Value, Vec<String>)> {
        if self.connections.len() > 20 || !matches!(self.persona.as_str(), "" | "arona" | "none") {
            return Err(Error::InvalidPage);
        }
        let old = &catalog.private;
        let mut ids = BTreeSet::new();
        for c in &mut self.connections {
            c.validate()?;
            if !ids.insert(c.id.clone()) {
                return Err(Error::InvalidPage);
            }
            if let Some(previous) = owner_card(old, &c.id)
                && let Some(binding) = old["share_sources"][&c.id].as_str()
                && !c.same_share_destination(previous)
                && destination_in_use(binding)?
            {
                return Err(Error::SharedDestinationChanged);
            }
            c.key(old)?;
            c.fallback_keys(old)?;
        }
        let mut next = old.clone();
        next["connections"] = json!(self.connections);
        for (role, id, kind) in [
            ("assistant", self.assistant, "chat"),
            ("transcription", self.transcription, "transcription"),
            ("cleanup", self.cleanup, "chat"),
        ] {
            let valid = if id.starts_with("shared-") {
                id == text(old, role)
                    || catalog
                        .grants
                        .iter()
                        .any(|(g, c)| format!("shared-{}", g.id) == id && c["kind"] == kind)
            } else {
                id.is_empty() || owner_connection(&next, &id).is_some_and(|c| c["kind"] == kind)
            };
            if !valid {
                return Err(Error::InvalidPage);
            }
            next[role] = id.into();
        }
        next["persona"] = self.persona.into();
        next["settings_revision"] = Uuid::new_v4().to_string().into();
        next["share_sources"] = json!({});
        let mut detached = vec![];
        if let Some(sources) = old["share_sources"].as_object() {
            for (id, binding) in sources {
                let source = binding.as_str().ok_or(Error::InvalidRecord)?;
                if ids.contains(id) && owner_card(old, id).is_some() {
                    next["share_sources"][id] = binding.clone();
                } else {
                    detached.push(source.into());
                }
            }
        }
        Ok((next, detached))
    }
}

pub(super) async fn save(
    State(api): State<Api>,
    actor: Actor,
    headers: HeaderMap,
    input: Body<Settings>,
) -> Response {
    let Ok(NamedJson(body)) = input else {
        return api.invalid();
    };
    let expected = match headers.get("x-astering-settings-version") {
        None => None,
        Some(v) => match v.to_str() {
            Ok(v) if v.len() == 64 => Some(v.to_owned()),
            _ => return api.invalid(),
        },
    };
    catalog(api, actor, Edit::Save(body, expected)).await
}

pub(super) fn present(api: &Api, reply: Result<(Value, String)>) -> Response {
    match reply {
        Ok((body, revision)) => {
            let mut response = api.success("Settings", body);
            if let Ok(value) = revision.parse() {
                response
                    .headers_mut()
                    .insert("x-astering-settings-version", value);
            }
            response
        }
        Err(Error::Changed) => api.failure(StatusCode::CONFLICT, "ai_share_changed"),
        Err(Error::SharedDestinationChanged) => {
            api.failure(StatusCode::CONFLICT, "ai_shared_destination_changed")
        }
        Err(Error::UnavailableChoice) => {
            api.failure(StatusCode::BAD_REQUEST, "shared_connection_unavailable")
        }
        Err(e) => api.error(e),
    }
}

pub(super) fn search_draft(old: &Value, raw: Value) -> Result<Value> {
    let Object(mut draft) =
        serde_json::from_value::<Object<Connection>>(raw).map_err(|_| Error::InvalidPage)?;
    if draft.kind != "chat" || draft.web_search_protocol.is_empty() {
        return Err(Error::InvalidPage);
    }
    draft.validate()?;
    draft.key(old)?;
    Ok(serde_json::to_value(draft)?)
}
pub(super) fn model_source(
    old: &Value,
    id: String,
    kind: String,
    base_url: String,
    protocol: String,
    api_key: String,
) -> Result<(String, String, String)> {
    let mut draft = Connection {
        id,
        kind,
        base_url,
        protocol,
        api_key,
        name: "Discovery".into(),
        model: "discovery".into(),
        ..Connection::default()
    };
    draft.validate()?;
    if native(&draft.protocol) {
        return Err(Error::InvalidPage);
    }
    draft.key(old)?;
    Ok((draft.base_url, draft.protocol, draft.api_key))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn settings_require_named_connections_and_speech_but_keep_scalar_lists() {
        for invalid in [
            json!({"connections":[[]]}),
            json!({"connections":[{"speech":[]}]}),
        ] {
            assert!(serde_json::from_value::<Settings>(invalid).is_err());
        }
        let valid = json!({"connections":[{"speech":{"hotwords":["sample"]}}]});
        let decoded: Settings = serde_json::from_value(valid).unwrap();
        assert_eq!(
            decoded.connections[0].speech.as_ref().unwrap().hotwords,
            ["sample"]
        );
    }

    #[test]
    fn v81_share_version_ignores_saved_key_and_uses_go_order() {
        let c = json!({"name":"A&B","id":"x","base_url":"https://synthetic.example/v1","kind":"chat","model":"small","api_key":"never-export","has_key":true,"input_types":["text","image"],"context_window":9000,"non_streaming":true});
        let expected=br#"{"context_window":9000,"input_types":["text","image"],"non_streaming":true,"protocol":"openai-chat","id":"x","name":"A\u0026B","base_url":"https://synthetic.example/v1","model":"small","kind":"chat","has_key":false}"#;
        assert_eq!(version(&c).unwrap(), hash(expected));
    }

    #[test]
    fn fallback_key_updates_keep_legacy_clients_and_share_version_compatible() {
        let owner = Owner::new(1).unwrap();
        let mut c = json!({
            "id": "test", "name": "Test", "base_url": "https://provider.example/v1",
            "protocol": "openai-chat", "model": "small", "kind": "chat",
            "api_key": "primary-fixture", "fallback_keys": [
                {"id": "one", "api_key": "one-fixture"}, {"id": "two", "api_key": "two-fixture"}
            ],
        });
        let catalog = Catalog {
            owner,
            routes: Default::default(),
            private: json!({"connections":[c.clone()],"share_sources": {"test": "test-binding"}}),
            grants: Vec::new(),
        };
        let apply = |connection: Value| {
            serde_json::from_value::<Settings>(json!({"connections":[connection]}))
                .unwrap()
                .apply(&catalog, |_| Ok(false))
        };
        assert_eq!(
            owned(&c)["fallback_keys"],
            json!([{"id":"one"}, {"id":"two"}])
        );
        c.as_object_mut().unwrap().remove("fallback_keys");
        c.as_object_mut().unwrap().remove("api_key");
        let (legacy, detached) = apply(c.clone()).unwrap();
        assert!(detached.is_empty());
        assert_eq!(
            legacy["connections"][0]["fallback_keys"][0]["api_key"],
            "one-fixture"
        );
        c["fallback_keys"] = json!([{"id":"two"}, {"id":"one","api_key":"rotated-fixture"}]);
        let (updated, detached) = apply(c.clone()).unwrap();
        assert!(detached.is_empty());
        assert_eq!(
            updated["connections"][0]["fallback_keys"],
            json!([{"id":"two","api_key":"two-fixture"}, {"id":"one","api_key":"rotated-fixture"}])
        );
        c["fallback_keys"][1]["api_key"] = "primary-fixture".into();
        assert!(matches!(apply(c.clone()), Err(Error::InvalidPage)));
        c["fallback_keys"][1]["api_key"] = "another-fixture".into();
        c["base_url"] = "https://other.example/v1".into();
        c["api_key"] = "new-primary-fixture".into();
        assert!(matches!(apply(c.clone()), Err(Error::InvalidPage)));
        c["fallback_keys"] = json!([]);
        let (cleared, detached) = apply(c).unwrap();
        assert!(detached.is_empty());
        assert!(cleared["connections"][0]["fallback_keys"].is_null());
        assert_eq!(cleared["share_sources"]["test"], "test-binding");
    }
}

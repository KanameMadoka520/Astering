//! Explicit model bindings for a self-hosted installation. The app
//! configures them once, then resolves the *owner* and current grant before
//! each use. They do not change the process's DNS, root store or proxy.
use crate::{
    Failure, Result,
    operator::{explicit_ca, pinned},
};
use reqwest::{Client, Url};
use serde::Deserialize;
use std::{net::Ipv4Addr, sync::Arc};

mod realtime;
pub(crate) use realtime::SocketPin;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rule {
    user_id: i64,
    connection_id: String,
    base_url: String,
    protocol: String,
    address: Ipv4Addr,
    #[serde(default)]
    allow_shared: bool,
    #[serde(default, deserialize_with = "explicit_ca")]
    ca_pem: Option<String>,
}

struct Pin {
    owner: i64,
    id: String,
    base: String,
    domain: String,
    protocol: String,
    allow_shared: bool,
    service: Service,
}

enum Service {
    Http(Client),
    Realtime(SocketPin),
}

/// Empty by default. Deliberately neither serializable nor printable.
#[derive(Clone, Default)]
pub struct ModelRoutes(Arc<[Pin]>);

/// No public access to the underlying client. Even a matching rule only
/// permits the concrete operations of the selected protocol.
pub struct ModelRoute<'a>(Option<&'a Pin>);

fn suffix(protocol: &str) -> Result<&'static str> {
    match protocol {
        "openai-chat" | "openai-audio" | "mimo-asr" => Ok("chat/completions"),
        "openai-responses" => Ok("responses"),
        "anthropic" => Ok("messages"),
        "openai-transcription" => Ok("audio/transcriptions"),
        "sensevoice" => Ok("api/v1/asr"),
        _ => Err(Failure::Invalid),
    }
}

impl ModelRoutes {
    /// Trusted operator JSON only. A single credential can never silently
    /// change hosts or protocols due to an ambiguous second entry.
    pub fn parse(json: &str) -> Result<Self> {
        if json.len() > 64 * 1024 {
            return Err(Failure::Invalid);
        }
        let rules: Vec<Rule> = serde_json::from_str(json).map_err(|_| Failure::Invalid)?;
        if !(1..=32).contains(&rules.len()) {
            return Err(Failure::Invalid);
        }
        let mut pins: Vec<Pin> = Vec::new();
        for r in rules {
            if r.user_id <= 0
                || !(1..=80).contains(&r.connection_id.len())
                || !r
                    .connection_id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
                || r.connection_id.starts_with("shared-")
                || r.base_url.ends_with('/')
                || pins
                    .iter()
                    .any(|p| p.owner == r.user_id && p.id == r.connection_id)
            {
                return Err(Failure::Invalid);
            }
            // Stored model connections always remove the trailing slash.
            let raw = format!("{}/", r.base_url);
            let (origin, service) = if realtime::supported(&r.protocol) {
                let (origin, peer) = SocketPin::new(&raw, r.address, r.ca_pem.as_deref())?;
                (origin, Service::Realtime(peer))
            } else {
                suffix(&r.protocol)?;
                let (origin, client) = pinned(&raw, r.address, r.ca_pem)?;
                (origin, Service::Http(client))
            };
            pins.push(Pin {
                owner: r.user_id,
                id: r.connection_id,
                base: r.base_url,
                protocol: r.protocol,
                domain: origin.domain().ok_or(Failure::Invalid)?.to_owned(),
                allow_shared: r.allow_shared,
                service,
            });
        }
        Ok(Self(pins.into()))
    }

    /// The caller obtained this id and owner from their stored connection,
    /// not from a grant's display name, model response or arbitrary URL.
    pub fn resolve(
        &self,
        owner: i64,
        id: &str,
        shared: bool,
        base: &str,
        protocol: &str,
    ) -> Result<ModelRoute<'_>> {
        if self.0.is_empty() {
            return Ok(ModelRoute(None));
        }
        let resource = Url::parse(base).map_err(|_| Failure::Destination)?;
        let domain = resource.domain().map(|d| d.trim_end_matches('.'));
        if let Some(pin) = self.0.iter().find(|p| p.owner == owner && p.id == id) {
            if base != pin.base || protocol != pin.protocol || shared && !pin.allow_shared {
                return Err(Failure::Destination);
            }
            return Ok(ModelRoute(Some(pin)));
        }
        if self.0.iter().any(|p| Some(p.domain.as_str()) == domain) {
            return Err(Failure::Destination);
        }
        Ok(ModelRoute(None))
    }
}
impl ModelRoute<'_> {
    pub fn is_private(&self) -> bool {
        self.0.is_some()
    }

    pub(crate) fn client(
        &self,
        endpoint: &Url,
        protocol: &str,
        models: bool,
    ) -> Result<Option<Client>> {
        let Some(pin) = self.0 else { return Ok(None) };
        let Service::Http(client) = &pin.service else {
            return Err(Failure::Destination);
        };
        let path = if models { "models" } else { suffix(protocol)? };
        if protocol != pin.protocol || endpoint.as_str() != format!("{}/{path}", pin.base) {
            return Err(Failure::Destination);
        }
        Ok(Some(client.clone()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Provider, SearchProvider, speech::Speech};
    use serde_json::json;
    const BASE: &str = "https://models.example.invalid:8443/v1";
    fn rule() -> serde_json::Value {
        json!({
            "user_id": 5,"connection_id":"mine", "base_url":BASE, "protocol":"openai-chat","address":"172.23.0.4"
        })
    }
    fn provider(base: &str) -> Provider {
        Provider::new(base, "openai-chat", "small", "sample".into(), false).unwrap()
    }

    #[test]
    fn operator_input_is_canonical_and_unambiguous() {
        for extra in [
            json!({"user_id":0}),
            json!({"connection_id":"shared-x"}),
            json!({"connection_id":"a:b"}),
            json!({"protocol":"openai-realtime"}),
            json!({"protocol":"unlisted"}),
            json!({"base_url":format!("{BASE}/")}),
            json!({"base_url":format!("{BASE}/../else")}),
            json!({"base_url":format!("{BASE}?param=true")}),
            json!({"base_url":format!("{BASE}#where")}),
            json!({"base_url":"https://172.23.0.4"}),
            json!({"base_url":"http://models.example.invalid"}),
            json!({"base_url":"https://User@models.example.invalid"}),
            json!({"address":"127.0.0.1"}),
            json!({"address":"192.0.2.1"}),
            json!({"address":"169.254.8.8"}),
            json!({"ca_pem":null}),
            json!({"ca_pem":"invalid"}),
            json!({"allow_shared":null}),
            json!({"debug":false}),
        ] {
            let mut item = rule();
            item.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            assert!(ModelRoutes::parse(&json!([item]).to_string()).is_err());
        }
        let rule = rule();
        for bad in [vec![], vec![rule.clone(); 2], vec![rule; 33]] {
            assert!(ModelRoutes::parse(&serde_json::to_string(&bad).unwrap()).is_err());
        }
        let mut row = rule_for_speech();
        row["base_url"] = "https://voice.example.invalid".into();
        assert!(ModelRoutes::parse(&json!([row]).to_string()).is_ok());
    }
    fn rule_for_speech() -> serde_json::Value {
        let mut item = rule();
        item["connection_id"] = "speech".into();
        item["protocol"] = "openai-transcription".into();
        item
    }
    #[test]
    fn owner_connection_and_endpoint_are_indivisible() {
        let routes = ModelRoutes::parse(&json!([rule(), rule_for_speech()]).to_string()).unwrap();
        let route = || {
            routes
                .resolve(5, "mine", false, BASE, "openai-chat")
                .unwrap()
        };
        let p = provider(BASE).routed(route()).unwrap();
        assert!(route().is_private());
        assert!(SearchProvider::new(&p, BASE, "openai-chat", "").is_ok());
        assert!(SearchProvider::new(&p, BASE, "deepseek", "").is_err());
        assert!(SearchProvider::new(&p, &format!("{BASE}/x"), "openai-chat", "").is_err());
        assert!(provider(&format!("{BASE}/x")).routed(route()).is_err());
        assert!(p.routed(route()).is_err());
        let speech = || {
            Speech::new(
                BASE,
                "openai-transcription",
                "compact",
                String::new(),
                Default::default(),
            )
            .unwrap()
        };
        assert!(speech().routed(route()).is_err());
        assert!(
            speech()
                .routed(
                    routes
                        .resolve(5, "speech", false, BASE, "openai-transcription")
                        .unwrap()
                )
                .is_ok()
        );
        for (uid, id, shared, base, protocol) in [
            (5, "mine", true, BASE, "openai-chat"),
            (6, "mine", false, BASE, "openai-chat"),
            (5, "mine", false, BASE, "anthropic"),
            (5, "unbound", false, BASE, "openai-chat"),
            (
                5,
                "mine",
                false,
                "https://outside.example.invalid",
                "openai-chat",
            ),
            (
                5,
                "other",
                false,
                "https://models.example.invalid.:8443/v1",
                "openai-chat",
            ),
            (
                5,
                "other",
                false,
                "https://MODELS.example.invalid/v1",
                "openai-chat",
            ),
            (
                5,
                "mine",
                false,
                "https://models.example.invalid:8443/v1/other",
                "openai-chat",
            ),
        ] {
            assert!(routes.resolve(uid, id, shared, base, protocol).is_err());
        }
        assert!(
            !routes
                .resolve(
                    6,
                    "other",
                    false,
                    "https://external.example.invalid/v1",
                    "anthropic"
                )
                .unwrap()
                .is_private()
        );
    }
}

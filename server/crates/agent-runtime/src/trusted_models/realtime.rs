//! An operator pin selects exactly one recognizer, never a generic tunnel.
//! Connect to the fixed socket while the URL hostname is used for SNI,
//! certificate verification, and the HTTP Upgrade request.
use super::{ModelRoute, Service};
use crate::{Failure, Result, operator, transport};
use reqwest::Url;
use rustls::{
    ClientConfig, RootCertStore,
    pki_types::{CertificateDer, pem::PemObject},
};
use std::{
    net::{Ipv4Addr, SocketAddr},
    sync::Arc,
};

pub(super) fn supported(protocol: &str) -> bool {
    matches!(
        protocol,
        "openai-realtime" | "qwen-asr-realtime" | "dashscope-asr"
    )
}

#[derive(Clone)]
pub(crate) struct SocketPin {
    pub(crate) address: SocketAddr,
    pub(crate) tls: Arc<ClientConfig>,
}

impl SocketPin {
    pub(super) fn new(base: &str, ip: Ipv4Addr, certificate: Option<&str>) -> Result<(Url, Self)> {
        let (origin, address) = operator::destination(base, ip)?;
        // A private realtime peer requires an explicit single trust anchor.
        // Never merge it into the system or public websocket root set.
        let pem = certificate.ok_or(Failure::Invalid)?;
        transport::private_root_certificate(pem)?;
        let der =
            CertificateDer::from_pem_slice(pem.trim().as_bytes()).map_err(|_| Failure::Invalid)?;
        let mut roots = RootCertStore::empty();
        roots.add(der).map_err(|_| Failure::Invalid)?;
        // Use the same provider as the deployment's other TLS clients.
        #[expect(deprecated, reason = "the workspace uses ring without PQ support")]
        let provider = rustls::crypto::ring::default_provider();
        let tls = ClientConfig::builder_with_provider(provider.into())
            .with_safe_default_protocol_versions()
            .map_err(|_| Failure::Invalid)?
            .with_root_certificates(roots)
            .with_no_client_auth();
        Ok((
            origin,
            Self {
                address,
                tls: Arc::new(tls),
            },
        ))
    }
}

fn endpoint(base: &str, protocol: &str, model: &str) -> Result<Url> {
    let (path, field) = match protocol {
        "openai-realtime" => ("/realtime", Some(("intent", "transcription"))),
        "qwen-asr-realtime" => ("/api-ws/v1/realtime", Some(("model", model))),
        "dashscope-asr" => ("/api-ws/v1/inference", None),
        _ => return Err(Failure::Destination),
    };
    let mut url = Url::parse(base).map_err(|_| Failure::Destination)?;
    url.set_scheme("wss").map_err(|_| Failure::Destination)?;
    if !url.path().ends_with(path) {
        url.set_path(&format!("{}{path}", url.path().trim_end_matches('/')));
    }
    if let Some((key, value)) = field {
        url.query_pairs_mut().append_pair(key, value);
    }
    Ok(url)
}

impl ModelRoute<'_> {
    pub(crate) fn socket(
        &self,
        url: &Url,
        protocol: &str,
        model: &str,
    ) -> Result<Option<SocketPin>> {
        let Some(pin) = self.0 else {
            return Ok(None);
        };
        let Service::Realtime(peer) = &pin.service else {
            return Err(Failure::Destination);
        };
        if protocol != pin.protocol || *url != endpoint(&pin.base, protocol, model)? {
            return Err(Failure::Destination);
        }
        Ok(Some(peer.clone()))
    }
}

#[cfg(test)]
mod tests {
    use crate::{speech::Speech, trusted_models::ModelRoutes};
    use reqwest::Url;
    use serde_json::json;

    const BASE: &str = "https://asr.example.invalid:8443/v1";
    const MODEL: &str = "talk&language=zh";
    fn rule(protocol: &str) -> serde_json::Value {
        let cert = rcgen::generate_simple_self_signed(vec!["asr.example.invalid".into()]).unwrap();
        json!({
            "user_id": 25, "connection_id": "mic", "address":"10.90.10.11",
            "protocol":protocol, "base_url": BASE, "ca_pem": cert.cert.pem()
        })
    }

    #[test]
    fn speech_pin_is_specific_to_the_saved_connection_and_transport() {
        for (protocol, tail) in [
            ("openai-realtime", "realtime?intent=transcription"),
            (
                "qwen-asr-realtime",
                "api-ws/v1/realtime?model=talk%26language%3Dzh",
            ),
            ("dashscope-asr", "api-ws/v1/inference"),
        ] {
            let item = rule(protocol);
            let rules = ModelRoutes::parse(&json!([item]).to_string()).unwrap();
            let route = || rules.resolve(25, "mic", false, BASE, protocol).unwrap();
            let source = |base: &str| {
                Speech::new(base, protocol, MODEL, String::new(), Default::default()).unwrap()
            };
            let recognizer = source(BASE).routed(route()).unwrap();
            let url = Url::parse(&format!("wss://asr.example.invalid:8443/v1/{tail}")).unwrap();
            assert_eq!(recognizer.endpoint(), url.as_str());
            let pin = route().socket(&url, protocol, MODEL).unwrap().unwrap();
            assert_eq!(pin.address.to_string(), "10.90.10.11:8443");
            assert!(recognizer.routed(route()).is_err());
            assert!(
                source("https://asr.example.invalid:8443/v2")
                    .routed(route())
                    .is_err()
            );
            assert!(
                source("https://asr.example.invalid/v1")
                    .routed(route())
                    .is_err()
            );
            assert!(rules.resolve(26, "mic", false, BASE, protocol).is_err());
            assert!(rules.resolve(25, "mic", true, BASE, protocol).is_err());
            assert!(
                rules
                    .resolve(25, "mic", false, BASE, "openai-chat")
                    .is_err()
            );
            assert!(
                route()
                    .client(
                        &Url::parse(&format!("{BASE}/models")).unwrap(),
                        protocol,
                        true
                    )
                    .is_err()
            );
            let mut stray = url.clone();
            stray.query_pairs_mut().append_pair("extra", "1");
            assert!(route().socket(&stray, protocol, MODEL).is_err());
            let mut shared = item;
            shared["allow_shared"] = json!(true);
            let grant = ModelRoutes::parse(&json!([shared]).to_string()).unwrap();
            assert!(
                source(BASE)
                    .routed(grant.resolve(25, "mic", true, BASE, protocol).unwrap())
                    .is_ok()
            );
        }
    }

    #[test]
    fn no_realtime_pin_without_one_explicit_root() {
        let mut item = rule("openai-realtime");
        let pem = item["ca_pem"].as_str().unwrap().to_owned();
        for bad in [
            String::new(),
            "not a certificate".into(),
            format!("{pem}{pem}"),
        ] {
            item["ca_pem"] = json!(bad);
            assert!(ModelRoutes::parse(&json!([item]).to_string()).is_err());
        }
        item.as_object_mut().unwrap().remove("ca_pem");
        assert!(ModelRoutes::parse(&json!([item]).to_string()).is_err());
    }
}

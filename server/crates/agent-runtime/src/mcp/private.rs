//! Optional single HTTPS destination pinned by an operator. This only
//! applies to outbound, account-owned Streamable HTTP MCP. Public endpoints
//! and all other transports still use the standard public-address policy.
use super::{Endpoint, Failure, Result};
use reqwest::Url;
use serde::Deserialize;
use std::net::{Ipv4Addr, SocketAddr};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rule {
    user_id: i64,
    connection_id: String,
    url: String,
    address: Ipv4Addr,
    #[serde(default, deserialize_with = "explicit_ca")]
    ca_pem: Option<String>,
}

/// The host must create this from trusted, operator-only input. Never
/// deserialize it from a user's preferences, export or agent arguments.
pub struct PrivateRoute {
    user_id: i64,
    connection: String,
    url: Url,
    client: reqwest::Client,
}

impl PrivateRoute {
    pub fn parse(json: &str) -> Result<Self> {
        if json.len() > 16 * 1024 {
            return Err(Failure::Invalid);
        }
        let rule: Rule = serde_json::from_str(json).map_err(|_| Failure::Invalid)?;
        let url = Url::parse(&rule.url).map_err(|_| Failure::Invalid)?;
        if rule.user_id <= 0
            || rule.connection_id.is_empty()
            || rule.connection_id.len() > 80
            || !rule
                .connection_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
            || !rule.address.is_private()
            || rule.url.len() > 2048
            || url.as_str() != rule.url
            || url.scheme() != "https"
            || url.query().is_some()
            || url.fragment().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.port() == Some(0)
            || !url.domain().is_some_and(|host| {
                host.len() <= 253
                    && host.contains('.')
                    && host.split('.').all(|label| {
                        !label.is_empty()
                            && label.len() <= 63
                            && !label.starts_with('-')
                            && !label.ends_with('-')
                            && label
                                .bytes()
                                .all(|c| c.is_ascii_alphanumeric() || c == b'-')
                    })
            })
            || url.path().contains("//")
            || !url
                .path()
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"/.-_~".contains(&c))
        {
            return Err(Failure::Invalid);
        }
        let destination = SocketAddr::new(
            rule.address.into(),
            url.port_or_known_default().ok_or(Failure::Invalid)?,
        );
        // A deployment-specific root is exclusive to this one client. Never
        // change system roots or relax certificate and hostname validation.
        let mut builder = crate::transport::builder()
            .https_only(true)
            .resolve(url.domain().ok_or(Failure::Invalid)?, destination);
        if let Some(pem) = rule.ca_pem {
            builder = builder
                .tls_built_in_root_certs(false)
                .add_root_certificate(private_ca(&pem)?);
        }
        let client = builder.build().map_err(|_| Failure::Invalid)?;
        Ok(Self {
            user_id: rule.user_id,
            connection: rule.connection_id,
            url,
            client,
        })
    }

    /// Reserve this host for one exact binding. A different user, path, port,
    /// transport or connection id gets neither the pin nor a public DNS retry.
    pub fn bind(&self, mut endpoint: Endpoint, user: i64, connection: &str) -> Result<Endpoint> {
        if endpoint.private.is_some() {
            return Err(Failure::Destination);
        }
        let host = endpoint.url.domain().map(|name| name.trim_end_matches('.'));
        if host != self.url.domain() {
            return Ok(endpoint);
        }
        if self.user_id != user
            || self.connection != connection
            || self.url != endpoint.url
            || !endpoint.canonical
            || endpoint.legacy
            || endpoint.guard.is_none()
        {
            return Err(Failure::Destination);
        }
        endpoint.private = Some(self.client.clone());
        Ok(endpoint)
    }
}

fn explicit_ca<'de, D: serde::Deserializer<'de>>(
    de: D,
) -> std::result::Result<Option<String>, D::Error> {
    String::deserialize(de).map(Some)
}

fn private_ca(raw: &str) -> Result<reqwest::Certificate> {
    let encoded = raw
        .trim()
        .strip_prefix("-----BEGIN CERTIFICATE-----")
        .and_then(|v| v.strip_suffix("-----END CERTIFICATE-----"))
        .ok_or(Failure::Invalid)?;
    if raw.len() > 12288
        || encoded.trim().is_empty()
        || !encoded
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"+/=\n\r".contains(&b))
    {
        return Err(Failure::Invalid);
    }
    let [cert]: [reqwest::Certificate; 1] =
        reqwest::Certificate::from_pem_bundle(raw.trim().as_bytes())
            .map_err(|_| Failure::Invalid)?
            .try_into()
            .map_err(|_| Failure::Invalid)?;
    Ok(cert)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{async_trait, mcp::Authorization};
    use serde_json::json;
    struct Denied;
    #[async_trait]
    impl Authorization for Denied {
        async fn current(&self) -> bool {
            false
        }
    }
    const URL: &str = "https://billing.example.test:8443/api/agent/mcp.php";
    fn raw() -> serde_json::Value {
        json!({"user_id":42,"connection_id":"personal","url":URL,"address":"10.12.34.56"})
    }
    fn endpoint(url: &str, sse: bool) -> Endpoint {
        Endpoint::new(url, "synthetic".into(), sse)
            .unwrap()
            .guarded(Denied)
    }
    #[test]
    fn denies_private_aliases_and_narrower_link_local_addresses() {
        for ip in [
            "127.0.0.1",
            "169.254.1.1",
            "0.0.0.0",
            "192.0.2.1",
            "::1",
            "10.0.0.1:8080",
            "10.0.0.0/8",
        ] {
            let mut rule = raw();
            rule["address"] = json!(ip);
            assert!(PrivateRoute::parse(&rule.to_string()).is_err());
        }
        for url in [
            "http://billing.test/api",
            "https://billing.test:0/api",
            "https://10.12.34.56/api",
            "https://u@billing.test/api",
            "https://billing.test/api?x=1",
            "https://billing.test/a%2Fb",
            "https://billing.test/api/../other",
            "https://billing.test./api",
        ] {
            let mut rule = raw();
            rule["url"] = json!(url);
            assert!(PrivateRoute::parse(&rule.to_string()).is_err());
        }
        let mut rule = raw();
        rule["secret"] = json!("not a valid field");
        assert!(PrivateRoute::parse(&rule.to_string()).is_err());
    }
    #[test]
    fn rejects_empty_invalid_or_ambiguous_trust_material() {
        let marker = "-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----";
        for value in [
            serde_json::Value::Null,
            json!(""),
            json!("-----BEGIN PRIVATE KEY-----\nZmFrZQ==\n-----END PRIVATE KEY-----"),
            json!(marker),
            json!(format!("{marker}\n{marker}")),
            json!("x".repeat(17 * 1024)),
        ] {
            let mut rule = raw();
            rule["ca_pem"] = value;
            assert!(PrivateRoute::parse(&rule.to_string()).is_err());
        }
    }

    #[tokio::test]
    async fn pin_requires_exact_account_authorization_and_path() {
        let rule = PrivateRoute::parse(&raw().to_string()).unwrap();
        let exact = rule.bind(endpoint(URL, false), 42, "personal").unwrap();
        assert!(exact.private.is_some());
        assert!(matches!(exact.validate().await, Err(Failure::Unavailable)));
        for (user, id) in [(0, "personal"), (42, "other"), (43, "personal")] {
            assert!(rule.bind(endpoint(URL, false), user, id).is_err());
        }
        for url in [
            "https://billing.example.test/api/agent/mcp.php",
            "https://billing.example.test:8443/api/admin",
            "https://billing.example.test:8443/api/other/../agent/mcp.php",
            "https://billing.example.test.:8443/api/agent/mcp.php",
        ] {
            assert!(rule.bind(endpoint(url, false), 42, "personal").is_err());
        }
        assert!(rule.bind(endpoint(URL, true), 42, "personal").is_err());
        assert!(
            rule.bind(
                Endpoint::new(URL, "demo".into(), false).unwrap(),
                42,
                "personal"
            )
            .is_err()
        );
        let public = rule
            .bind(
                endpoint("https://other.example.test/api", false),
                42,
                "personal",
            )
            .unwrap();
        assert!(public.private.is_none());
    }
}

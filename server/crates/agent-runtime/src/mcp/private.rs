//! Optional single HTTPS destination pinned by an operator. This only
//! applies to outbound, account-owned Streamable HTTP MCP. Public endpoints
//! and all other transports still use the standard public-address policy.
use super::{Endpoint, Failure, Result};
use crate::operator::explicit_ca;
use reqwest::Url;
use serde::Deserialize;
use std::net::Ipv4Addr;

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
        if rule.user_id <= 0
            || rule.connection_id.is_empty()
            || rule.connection_id.len() > 80
            || !rule
                .connection_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
        {
            return Err(Failure::Invalid);
        }
        let (url, client) = crate::operator::pinned(&rule.url, rule.address, rule.ca_pem)?;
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

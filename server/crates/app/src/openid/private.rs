//! A single, operator-authorized private IdP. Its own issuing CA is never
//! shared with the public IdP client, Agent Runtime, or other instances.
//! Discovery cannot widen the set of paths or direct secrets elsewhere.
use super::{AuthError, Request, UNAVAILABLE, Url};
use reqwest::{Client, RequestBuilder};
use serde::Deserialize;
use std::{
    net::{Ipv4Addr, SocketAddr},
    time::Duration,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rule {
    provider: String,
    issuer: String,
    address: Ipv4Addr,
    ca_pem: String,
    jwks_path: String,
    token_path: String,
    userinfo_path: Option<String>,
    avatar_prefix: Option<String>,
}

pub(super) struct Pin {
    issuer: Url,
    key: String,
    discovery: String,
    token: String,
    jwks: String,
    userinfo: Option<String>,
    avatar: Option<String>,
    client: Client,
}

const INVALID: &str = "Check ASTERING_AUTH_OPENID_PRIVATE_UPSTREAM. Set the exact provider, issuer, private IPv4, CA certificate and required HTTPS paths.";

fn path(raw: &str) -> bool {
    raw.len() <= 2048
        && raw.starts_with('/')
        && !raw.contains("//")
        && !raw.split('/').any(|p| matches!(p, "." | ".."))
        && raw
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"/.-_~".contains(&c))
}

impl Pin {
    pub(super) fn load(providers: &str) -> Result<Option<Self>, &'static str> {
        let raw = match std::env::var("ASTERING_AUTH_OPENID_PRIVATE_UPSTREAM") {
            Err(std::env::VarError::NotPresent) => return Ok(None),
            Ok(raw) if raw.len() <= 24 * 1024 => raw,
            _ => return Err(INVALID),
        };
        let rule: Rule = serde_json::from_str(&raw).map_err(|_| INVALID)?;
        #[derive(Deserialize)]
        struct Declaration {
            #[serde(alias = "auth_url")]
            authurl: String,
        }
        let declarations: std::collections::BTreeMap<String, Declaration> =
            serde_json::from_str(providers).map_err(|_| INVALID)?;
        if declarations
            .get(&rule.provider)
            .is_none_or(|provider| provider.authurl != rule.issuer)
        {
            return Err(INVALID);
        }
        let issuer = Url::parse(&rule.issuer).map_err(|_| INVALID)?;
        let domain = issuer.domain().ok_or(INVALID)?;
        let port = issuer
            .port_or_known_default()
            .filter(|n| *n > 0)
            .ok_or(INVALID)?;
        let discovery = format!(
            "{}/.well-known/openid-configuration",
            issuer.path().trim_end_matches('/')
        );
        let endpoints = [
            Some(discovery.as_str()),
            Some(rule.jwks_path.as_str()),
            Some(rule.token_path.as_str()),
            rule.userinfo_path.as_deref(),
        ];
        if issuer.scheme() != "https"
            || !issuer.username().is_empty()
            || issuer.password().is_some()
            || issuer.query().is_some()
            || issuer.fragment().is_some()
            || (issuer.as_str() != rule.issuer
                && issuer.origin().ascii_serialization() != rule.issuer)
            || !domain.contains('.')
            || domain.split('.').any(|s| {
                s.is_empty()
                    || s.len() > 63
                    || s.starts_with('-')
                    || s.ends_with('-')
                    || !s.bytes().all(|v| v.is_ascii_alphanumeric() || v == b'-')
            })
            || !path(issuer.path())
            || !rule.address.is_private()
            || endpoints.iter().flatten().any(|s| !path(s) || *s == "/")
            || endpoints
                .iter()
                .enumerate()
                .any(|(i, v)| endpoints[..i].contains(v))
            || rule.avatar_prefix.as_deref().is_some_and(|s| {
                !path(s)
                    || s == "/"
                    || !s.ends_with('/')
                    || endpoints.iter().flatten().any(|v| v.starts_with(s))
            })
        {
            return Err(INVALID);
        }
        let root =
            astering_agent_runtime::private_root_certificate(&rule.ca_pem).map_err(|_| INVALID)?;
        let client = Client::builder()
            .no_proxy()
            .retry(reqwest::retry::never())
            .redirect(reqwest::redirect::Policy::none())
            .https_only(true)
            .connect_timeout(Duration::from_secs(8))
            .tls_built_in_root_certs(false)
            .add_root_certificate(root)
            .resolve(domain, SocketAddr::new(rule.address.into(), port))
            .build()
            .map_err(|_| INVALID)?;
        Ok(Some(Self {
            issuer,
            key: rule.provider,
            discovery,
            token: rule.token_path,
            jwks: rule.jwks_path,
            userinfo: rule.userinfo_path,
            avatar: rule.avatar_prefix,
            client,
        }))
    }

    pub(super) fn owns(&self, provider: &str, url: &Url) -> Result<bool, AuthError> {
        if provider != self.key {
            if url.domain().map(|d| d.trim_end_matches('.')) == self.issuer.domain() {
                return Err(UNAVAILABLE);
            }
            return Ok(false);
        }
        if url.origin() != self.issuer.origin()
            || url.query().is_some()
            || url.fragment().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
            || !path(url.path())
        {
            return Err(UNAVAILABLE);
        }
        Ok(true)
    }

    pub(super) fn validate(
        &self,
        provider: &str,
        token: &Url,
        jwks: &Url,
        userinfo: Option<&Url>,
    ) -> Result<(), AuthError> {
        for url in [Some(token), Some(jwks), userinfo].into_iter().flatten() {
            self.owns(provider, url)?;
        }
        if provider == self.key
            && (token.path() != self.token
                || jwks.path() != self.jwks
                || userinfo.map(Url::path) != self.userinfo.as_deref())
        {
            return Err(UNAVAILABLE);
        }
        Ok(())
    }

    pub(super) fn request(
        &self,
        url: &Url,
        request: &Request<'_>,
    ) -> Result<RequestBuilder, AuthError> {
        Ok(match request {
            Request::Metadata if url.path() == self.discovery || url.path() == self.jwks => {
                self.client.get(url.clone())
            }
            Request::UserInfo(_) if self.userinfo.as_deref() == Some(url.path()) => {
                self.client.get(url.clone())
            }
            Request::Exchange { .. } if url.path() == self.token => self.client.post(url.clone()),
            _ => return Err(UNAVAILABLE),
        })
    }

    pub(super) fn image(&self, url: &Url) -> Result<RequestBuilder, AuthError> {
        // Only a single, raster image filename can follow the administrator's
        // directory. Never send bearer credentials for a picture.
        let prefix = self.avatar.as_deref().ok_or(UNAVAILABLE)?;
        let leaf = url.path().strip_prefix(prefix).ok_or(UNAVAILABLE)?;
        if leaf.is_empty() || leaf.starts_with('.') || leaf.contains('/') || leaf.len() > 256 {
            return Err(UNAVAILABLE);
        }
        Ok(self.client.get(url.clone()))
    }
}

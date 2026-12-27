//! OpenID Connect transport and callback. Keep identity binding and token
//! validation in this crate, network and project administration in the host.
use crate::{Api, AuthError, Identity, IdentityConfig, handshake};
use astering_partial::object::NamedJson;
use axum::{
    Extension,
    extract::{ConnectInfo, Path, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgConnection;
use std::{
    collections::{BTreeMap, BTreeSet},
    future::Future,
    net::SocketAddr,
    pin::Pin,
    sync::{Arc, RwLock},
    time::{Duration, Instant},
};
use tokio::sync::{Mutex, Semaphore};
use url::Url;
use zeroize::Zeroizing;

mod accounts;
mod claims;
mod discovery;
use claims::Verified;
use discovery::Metadata;

type Outcome<T> = Result<T, AuthError>;
type Work<'a, T> = Pin<Box<dyn Future<Output = Outcome<T>> + Send + 'a>>;
pub const UNAVAILABLE: AuthError = AuthError::new(
    StatusCode::SERVICE_UNAVAILABLE,
    15001,
    "Identity provider unavailable.",
);
const REJECTED: AuthError = AuthError::new(
    StatusCode::BAD_REQUEST,
    15001,
    "The identity provider rejected this sign-in.",
);

/// No Debug implementation. Requests may contain both client and user secrets.
pub enum Request<'a> {
    Metadata,
    Exchange {
        client: &'a str,
        secret: &'a str,
        code: &'a str,
        redirect: &'a str,
        post: bool,
    },
    UserInfo(&'a str),
}
/// Only scheduled after sign-in commits. No bearer credentials or raw
/// identity assertions are passed to an avatar downloader.
pub struct Picture {
    pub uid: i64,
    pub first_login: bool,
    pub provider: String,
    pub subject: String,
    pub issuer: String,
    pub updated: chrono::NaiveDateTime,
    pub url: Option<Url>,
}

pub trait Host: Send + Sync {
    fn picture(&self, _picture: Picture) {}
    fn endpoints(
        &self,
        _provider: &str,
        _token: &Url,
        _jwks: &Url,
        _userinfo: Option<&Url>,
    ) -> Outcome<()> {
        Ok(())
    }
    fn fetch<'a>(
        &'a self,
        provider: &'a str,
        url: &'a Url,
        request: Request<'a>,
    ) -> Work<'a, Zeroizing<Vec<u8>>>;
    fn cleanup<'a>(&'a self, db: &'a mut PgConnection, user: i64, teams: &'a [i64])
    -> Work<'a, ()>;
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Settings {
    name: String,
    #[serde(alias = "auth_url")]
    authurl: String,
    #[serde(alias = "client_id")]
    clientid: Value,
    #[serde(alias = "client_secret")]
    clientsecret: String,
    #[serde(alias = "logout_url")]
    logouturl: String,
    scope: String,
    #[serde(alias = "email_fallback")]
    emailfallback: bool,
    #[serde(alias = "username_fallback")]
    usernamefallback: bool,
    #[serde(alias = "force_user_info")]
    forceuserinfo: bool,
    #[serde(alias = "require_availability")]
    requireavailability: bool,
    allowed_origins: Vec<String>,
}
struct Provider {
    key: String,
    settings: Settings,
    client: String,
    secret: Zeroizing<String>,
    issuer: Url,
    redirect: Url,
    origins: BTreeSet<String>,
    cache: RwLock<Option<Arc<Metadata>>>,
    rebuild: Mutex<Option<Instant>>,
}
pub(super) struct Providers {
    entries: BTreeMap<String, Provider>,
    host: Arc<dyn Host>,
    slots: Semaphore,
}

fn valid_url(raw: &str) -> Outcome<Url> {
    let u = Url::parse(raw).map_err(|_| AuthError::CONFIG)?;
    if u.scheme() != "https"
        || !matches!(u.host(), Some(url::Host::Domain(_)))
        || u.fragment().is_some()
        || !u.username().is_empty()
        || u.password().is_some()
    {
        return Err(AuthError::CONFIG);
    }
    Ok(u)
}
fn literal(raw: &Value) -> Option<String> {
    raw.as_str()
        .map(str::to_owned)
        .or_else(|| raw.as_i64().map(|n| n.to_string()))
}
fn short(raw: &str, n: usize) -> bool {
    !raw.trim().is_empty() && !raw.contains(char::is_control) && raw.len() <= n
}

impl IdentityConfig {
    /// Exact database issuer keys. Do not normalize these URLs for diagnostics,
    /// as the legacy key may differ by e.g. one trailing slash.
    pub fn openid_issuers(&self) -> impl Iterator<Item = &str> {
        self.openid
            .iter()
            .flat_map(|all| all.entries.values())
            .map(|provider| provider.settings.authurl.as_str())
    }

    pub fn set_openid(&mut self, raw: &str, host: Arc<dyn Host>) -> Outcome<()> {
        let settings: BTreeMap<String, Settings> =
            serde_json::from_str(raw).map_err(|_| AuthError::CONFIG)?;
        if settings.is_empty() || settings.len() > 32 {
            return Err(AuthError::CONFIG);
        }
        let mut entries = BTreeMap::new();
        let mut issuers = BTreeSet::new();
        for (key, mut cfg) in settings {
            let client = literal(&cfg.clientid).ok_or(AuthError::CONFIG)?;
            let secret = Zeroizing::new(std::mem::take(&mut cfg.clientsecret));
            if !short(&key, 128)
                || !key
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                || !short(&cfg.name, 128)
                || !short(&client, 1024)
                || !short(&secret, 8192)
                || cfg.allowed_origins.len() > 16
            {
                return Err(AuthError::CONFIG);
            }
            let issuer = valid_url(&cfg.authurl)?;
            if cfg.authurl.len() > 250
                || issuer.query().is_some()
                || !issuers.insert(issuer.as_str().to_owned())
            {
                return Err(AuthError::CONFIG);
            }
            if cfg.scope.is_empty() {
                cfg.scope = "openid profile email".to_owned()
            }
            if !short(&cfg.scope, 1024) || !cfg.scope.split_whitespace().any(|s| s == "openid") {
                return Err(AuthError::CONFIG);
            }
            let mut origins = BTreeSet::from([issuer.origin().ascii_serialization()]);
            for raw in &cfg.allowed_origins {
                let target = valid_url(raw)?;
                if target.path() != "/" || target.query().is_some() {
                    return Err(AuthError::CONFIG);
                }
                origins.insert(target.origin().ascii_serialization());
            }
            if !cfg.logouturl.is_empty() {
                valid_url(&cfg.logouturl)?;
            }
            let redirect = self
                .public_url
                .join(&format!("auth/openid/{key}"))
                .map_err(|_| AuthError::CONFIG)?;
            entries.insert(
                key.clone(),
                Provider {
                    settings: cfg,
                    key,
                    client,
                    secret,
                    issuer,
                    redirect,
                    origins,
                    cache: RwLock::new(None),
                    rebuild: Mutex::new(None),
                },
            );
        }
        self.openid = Some(Arc::new(Providers {
            entries,
            host,
            slots: Semaphore::new(8),
        }));
        Ok(())
    }
    pub(super) fn provider_name(&self, issuer: &str) -> String {
        match issuer {
            "local" | "ldap" => issuer.to_owned(),
            _ => self
                .openid
                .as_ref()
                .and_then(|x| x.entries.values().find(|p| p.settings.authurl == issuer))
                .map(|p| p.settings.name.clone())
                .unwrap_or_default(),
        }
    }
    pub(super) fn end_session(&self, key: &str, token: &str) -> Option<String> {
        let p = self.openid.as_ref()?.entries.get(key)?;
        let mut url = p
            .cached()
            .and_then(|m| m.end.clone())
            .or_else(|| valid_url(&p.settings.logouturl).ok())?;
        if !token.is_empty() {
            url.query_pairs_mut()
                .append_pair("id_token_hint", token)
                .append_pair("post_logout_redirect_uri", self.public_url.as_str())
                .append_pair("client_id", &p.client);
        }
        Some(url.into())
    }
}
impl Identity {
    /// Initialize once before serving. Optional providers are retried by a
    /// background worker; a required provider must be usable at startup.
    pub async fn prepare_openid(&self) -> Outcome<()> {
        let Some(all) = self.config.openid.as_ref() else {
            return Ok(());
        };
        let mut startup = tokio::task::JoinSet::new();
        for key in all.entries.keys() {
            let (all, key) = (all.clone(), key.clone());
            startup.spawn(async move {
                let provider = &all.entries[&key];
                provider.refresh(&all, false).await.is_ok()
                    || !provider.settings.requireavailability
            });
        }
        while let Some(done) = startup.join_next().await {
            if !done.unwrap_or(false) {
                return Err(UNAVAILABLE);
            }
        }
        let weak = Arc::downgrade(all);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(60)).await;
                let Some(all) = weak.upgrade() else { break };
                for provider in all.entries.values() {
                    let _ = provider.refresh(&all, false).await;
                }
            }
        });
        Ok(())
    }
    pub fn openid_info(&self) -> Value {
        let Some(all) = self.config.openid.as_ref() else {
            return json!({"enabled":false,"providers":null});
        };
        let entries:Vec<_>=all.entries.values().filter_map(|p|{
            let meta=p.cached()?;
            let s=&p.settings;
            Some(json!({"key":p.key,"client_id":p.client,"name":s.name,"auth_url":meta.authorize.as_str(),
                "logout_url":s.logouturl,"scope":s.scope,"email_fallback":s.emailfallback,
                "username_fallback":s.usernamefallback,"force_user_info":s.forceuserinfo}))
        }).collect();
        json!({"enabled":true,"providers":entries})
    }
    pub fn openid_health(&self) -> Value {
        let Some(all) = self.config.openid.as_ref() else {
            return json!({"status":"OK"});
        };
        let entries: Vec<_> = all
            .entries
            .values()
            .map(|p| json!({"key":p.key,"available":p.cached().is_some()}))
            .collect();
        let healthy = entries.iter().all(|e| e["available"] == true);
        json!({"status":if healthy{"OK"}else{"degraded"},"openid_providers":entries})
    }
}

#[derive(Deserialize)]
pub(super) struct Callback {
    code: String,
    redirect_url: String,
    #[serde(default, deserialize_with = "handshake::zero")]
    totp_passcode: String,
    nonce: Option<String>,
    // The provider configuration is authoritative, never callback input.
    #[serde(rename = "scope")]
    _scope: Option<String>,
    #[serde(flatten)]
    extra: handshake::Extra,
}
pub(super) async fn callback(
    State(api): State<Api>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Path(provider): Path<String>,
    input: Result<NamedJson<Callback>, JsonRejection>,
) -> Outcome<Response> {
    let body = handshake::document(input, api.legacy, REJECTED)?;
    handshake::validate(&body.extra, api.legacy)?;
    let all = api.config.openid.as_ref().ok_or(REJECTED)?;
    let entry = all.entries.get(&provider).ok_or(REJECTED)?;
    if !short(&body.code, 8192)
        || body.redirect_url != entry.redirect.as_str()
        || body.nonce.as_ref().is_some_and(|s| !short(s, 512))
    {
        return Err(REJECTED);
    }
    let verified = tokio::time::timeout(Duration::from_secs(30), entry.exchange(all, &body))
        .await
        .map_err(|_| UNAVAILABLE)??;
    entry
        .sign_in(&api, all, verified, body.totp_passcode, peer, &headers)
        .await
}

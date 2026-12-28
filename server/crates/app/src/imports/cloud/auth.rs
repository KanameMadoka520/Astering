//! Single-use, user-bound authorization. No code, state, access token or
//! provider response body is persisted in migration_status or tracing fields.
use super::Transport;
use super::{Client, Problem, Provider, Result, UPSTREAM, auth_header, read_body};
use crate::config::setting;
use crate::{
    Application,
    access::{AccountActor, Subject},
};
use axum::http::StatusCode;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};
use url::Url;
use uuid::Uuid;
use zeroize::Zeroizing;

const STATE: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    14019,
    "Invalid or expired migration authorization.",
);
struct Grant {
    provider: Provider,
    uid: i64,
    expires: Instant,
    verifier: Zeroizing<String>,
}
struct Config {
    provider: Provider,
    callback: Url,
    client: String,
    secret: Zeroizing<String>,
}
#[derive(Default)]
pub(crate) struct Registry {
    transport: Transport,
    pub(in crate::imports) limits: crate::imports::limits::Limits,
    providers: Vec<Config>,
    pending: Mutex<HashMap<String, Grant>>,
}
fn random() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}
impl Registry {
    pub(crate) fn load(
        public: &str,
        transport: Transport,
    ) -> std::result::Result<Self, &'static str> {
        let mut registry = Self {
            transport,
            limits: crate::imports::limits::Limits::load()?,
            ..Default::default()
        };
        let base = Url::parse(public).map_err(|_| "Invalid public URL")?;
        for provider in [Provider::Todoist, Provider::Trello, Provider::Microsoft] {
            let read = |field: &str| {
                setting(
                    &format!(
                        "MIGRATION_{}_{}",
                        provider.name().replace('-', "").to_ascii_uppercase(),
                        field
                    ),
                    "",
                )
            };
            match read("ENABLE").to_ascii_lowercase().as_str() {
                "1" | "true" => {}
                "" | "0" | "false" => continue,
                _ => return Err("Invalid migration enable setting"),
            }
            let client = read(if provider == Provider::Trello {
                "KEY"
            } else {
                "CLIENTID"
            });
            let secret = Zeroizing::new(read("CLIENTSECRET"));
            if client.is_empty()
                || client.len() > 1024
                || !client
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
                || (provider != Provider::Trello && secret.trim().is_empty())
            {
                return Err("Incomplete migration provider configuration");
            }
            let default = format!(
                "{}/migrate/{}",
                public.trim_end_matches('/'),
                provider.name()
            );
            let value = read("REDIRECTURL");
            let callback = Url::parse(if value.is_empty() { &default } else { &value })
                .map_err(|_| "Invalid migration redirect")?;
            if callback.origin() != base.origin()
                || callback.path()
                    != Url::parse(&default)
                        .map_err(|_| "Invalid service origin")?
                        .path()
                || callback.query().is_some()
                || callback.fragment().is_some()
                || callback.password().is_some()
                || !callback.username().is_empty()
                || !(callback.scheme() == "https"
                    || callback.scheme() == "http"
                        && matches!(
                            callback.host_str(),
                            Some("localhost" | "127.0.0.1" | "[::1]")
                        ))
            {
                return Err("Migration redirect must use the service callback URL");
            }
            registry.providers.push(Config {
                provider,
                client,
                secret,
                callback,
            });
        }
        Ok(registry)
    }
    pub(in crate::imports) fn names(&self) -> impl Iterator<Item = &'static str> + '_ {
        self.providers.iter().map(|p| p.provider.name())
    }
    fn lookup(&self, name: &str) -> Result<&Config> {
        self.providers
            .iter()
            .find(|p| p.provider.name() == name)
            .ok_or(super::super::MISSING)
    }
    pub(in crate::imports) fn issue(&self, name: &str, uid: i64) -> Result<String> {
        let cfg = self.lookup(name)?;
        let now = Instant::now();
        let mut pending = self.pending.lock().map_err(|_| UPSTREAM)?;
        pending.retain(|_, g| g.expires > now);
        if pending.len() >= 4096 || pending.values().filter(|g| g.uid == uid).count() >= 16 {
            return Err(Problem::Request(
                StatusCode::TOO_MANY_REQUESTS,
                0,
                "Too many pending imports.",
            ));
        }
        let state = random();
        let verifier = Zeroizing::new(random());
        let url = cfg.authorize(&state, &verifier)?;
        pending.insert(
            state,
            Grant {
                provider: cfg.provider,
                uid,
                expires: now + Duration::from_secs(600),
                verifier,
            },
        );
        Ok(url.into())
    }
    fn consume(&self, name: &str, uid: i64, state: &str) -> Result<Grant> {
        let mut pending = self.pending.lock().map_err(|_| UPSTREAM)?;
        if !pending.get(state).is_some_and(|g| {
            g.provider.name() == name && g.uid == uid && g.expires > Instant::now()
        }) {
            return Err(STATE);
        }
        pending.remove(state).ok_or(STATE)
    }
    pub(in crate::imports) async fn exchange(
        &self,
        name: &str,
        app: &Application,
        actor: &AccountActor,
        state: &str,
        code: String,
    ) -> Result<Client> {
        let cfg = self.lookup(name)?;
        let code = Zeroizing::new(code);
        if code.is_empty()
            || code.len() > 8192
            || state.len() > 256
            || code.chars().any(char::is_control)
        {
            return Err(STATE);
        }
        let grant = self.consume(name, actor.id(), state)?;
        crate::imports::check_available(app, actor).await?;
        let token = cfg.token(&code, &grant.verifier, &self.transport).await?;
        let header = auth_header(cfg.provider, &cfg.client, &token)?;
        Ok(Client::new(cfg.provider, header, self.transport.clone()))
    }
}
impl Config {
    fn authorize(&self, state: &str, verifier: &str) -> Result<Url> {
        let mut auth = Url::parse(match self.provider {
            Provider::Microsoft => "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
            Provider::Trello => "https://trello.com/1/authorize",
            Provider::Todoist => "https://app.todoist.com/oauth/authorize",
        })
        .map_err(|_| UPSTREAM)?;
        if self.provider == Provider::Trello {
            let mut callback = self.callback.clone();
            callback.query_pairs_mut().append_pair("state", state);
            auth.query_pairs_mut()
                .append_pair("expiration", "1hour")
                .append_pair("scope", "read")
                .append_pair("callback_method", "fragment")
                .append_pair("response_type", "token")
                .append_pair("name", "Astering Migration")
                .append_pair("key", &self.client)
                .append_pair("return_url", callback.as_str());
        } else {
            let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
            let mut query = auth.query_pairs_mut();
            query
                .append_pair("client_id", &self.client)
                .append_pair("redirect_uri", self.callback.as_str())
                .append_pair("response_type", "code")
                .append_pair("state", state)
                .append_pair("code_challenge", &challenge)
                .append_pair("code_challenge_method", "S256");
            if self.provider == Provider::Microsoft {
                query
                    .append_pair("scope", "Tasks.Read Tasks.Read.Shared")
                    .append_pair("response_mode", "query");
            } else {
                query.append_pair("scope", "data:read");
            }
        }
        Ok(auth)
    }
    async fn token(
        &self,
        code: &str,
        verifier: &str,
        transport: &Transport,
    ) -> Result<Zeroizing<String>> {
        let target = match self.provider {
            Provider::Trello => return Ok(Zeroizing::new(code.to_owned())),
            Provider::Microsoft => "https://login.microsoftonline.com/common/oauth2/v2.0/token",
            Provider::Todoist => "https://api.todoist.com/oauth/access_token",
        };
        let mut form = vec![
            ("client_id", self.client.as_str()),
            ("client_secret", self.secret.as_str()),
            ("code", code),
            ("redirect_uri", self.callback.as_str()),
            ("code_verifier", verifier),
            ("grant_type", "authorization_code"),
        ];
        if self.provider == Provider::Microsoft {
            form.push(("scope", "Tasks.Read Tasks.Read.Shared"))
        }
        let request = transport
            .post(Url::parse(target).map_err(|_| UPSTREAM)?)
            .await
            .ok_or(UPSTREAM)?
            .form(&form);
        #[derive(Deserialize)]
        struct Token {
            access_token: String,
        }
        let body = Zeroizing::new(read_body(request, 64 * 1024).await?);
        let credential: Token = serde_json::from_slice(&body).map_err(|_| UPSTREAM)?;
        Ok(Zeroizing::new(credential.access_token))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn registry(provider: Provider) -> Registry {
        Registry {
            providers: vec![Config {
                provider,
                client: "test".into(),
                secret: Zeroizing::new("not-in-url".into()),
                callback: "https://example.test/migrate/return".parse().unwrap(),
            }],
            ..Registry::default()
        }
    }
    #[test]
    fn transient_user_bound_authorization() {
        for p in [Provider::Microsoft, Provider::Todoist, Provider::Trello] {
            let r = registry(p);
            let url = r.issue(p.name(), 17).unwrap();
            assert!(!url.contains("not-in-url"));
            let url: Url = url.parse().unwrap();
            let q = url.query_pairs().collect::<HashMap<_, _>>();
            let state = if p == Provider::Trello {
                assert_eq!(q["expiration"], "1hour");
                Url::parse(&q["return_url"])
                    .unwrap()
                    .query_pairs()
                    .find(|(k, _)| k == "state")
                    .unwrap()
                    .1
                    .into_owned()
            } else {
                assert_eq!(q["code_challenge_method"], "S256");
                assert_eq!(q["code_challenge"].len(), 43);
                q["state"].to_string()
            };
            assert!(r.consume(p.name(), 27, &state).is_err());
            assert!(r.consume("other", 17, &state).is_err());
            let grant = r.consume(p.name(), 17, &state).unwrap();
            assert!(!url.as_str().contains(grant.verifier.as_str()));
            assert!(r.consume(p.name(), 17, &state).is_err());
        }
    }
    #[test]
    fn expired_state_cannot_be_used() {
        let r = registry(Provider::Trello);
        r.issue("trello", 1).unwrap();
        let key = {
            let mut entries = r.pending.lock().unwrap();
            let (key, g) = entries.iter_mut().next().unwrap();
            g.expires = Instant::now();
            key.clone()
        };
        assert!(r.consume("trello", 1, &key).is_err());
    }
}

#[cfg(test)]
mod wire;

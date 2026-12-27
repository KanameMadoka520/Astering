//! Provider discovery is server-configured, not a way for clients to pick an
//! arbitrary endpoint. Cache a validated document and key set atomically.
use super::*;
use jsonwebtoken::{Algorithm, jwk::Jwk};

#[derive(Deserialize)]
struct Discovery {
    issuer: String,
    authorization_endpoint: String,
    token_endpoint: String,
    jwks_uri: String,
    userinfo_endpoint: Option<String>,
    end_session_endpoint: Option<String>,
    #[serde(default)]
    token_endpoint_auth_methods_supported: Vec<String>,
    id_token_signing_alg_values_supported: Vec<String>,
}
#[derive(Deserialize)]
struct Keys {
    keys: Vec<Value>,
}
pub(super) struct Metadata {
    pub authorize: Url,
    pub token: Url,
    pub userinfo: Option<Url>,
    pub end: Option<Url>,
    pub post: bool,
    pub algorithms: Vec<Algorithm>,
    pub keys: Vec<Jwk>,
    fetched: Instant,
}
impl Providers {
    pub(super) async fn ask<T: serde::de::DeserializeOwned>(
        &self,
        provider: &str,
        url: &Url,
        request: Request<'_>,
    ) -> Outcome<T> {
        let _slot = self.slots.acquire().await.map_err(|_| UNAVAILABLE)?;
        let bytes = tokio::time::timeout(
            Duration::from_secs(12),
            self.host.fetch(provider, url, request),
        )
        .await
        .map_err(|_| UNAVAILABLE)??;
        if bytes.len() > 1024 * 1024 {
            return Err(UNAVAILABLE);
        }
        serde_json::from_slice(&bytes).map_err(|_| REJECTED)
    }
}
impl Provider {
    pub(super) fn cached(&self) -> Option<Arc<Metadata>> {
        self.cache
            .read()
            .ok()?
            .as_ref()
            .filter(|m| m.fetched.elapsed() < Duration::from_secs(900))
            .cloned()
    }
    pub(super) fn endpoint(&self, raw: &str) -> Outcome<Url> {
        let url = valid_url(raw).map_err(|_| UNAVAILABLE)?;
        if !self.origins.contains(&url.origin().ascii_serialization()) {
            return Err(UNAVAILABLE);
        }
        Ok(url)
    }
    async fn discover(&self, all: &Providers) -> Outcome<Metadata> {
        let mut url = self.issuer.clone();
        url.set_path(&format!(
            "{}/.well-known/openid-configuration",
            url.path().trim_end_matches('/')
        ));
        let data: Discovery = all.ask(&self.key, &url, Request::Metadata).await?;
        if data.issuer != self.settings.authurl {
            return Err(UNAVAILABLE);
        }
        let token = self.endpoint(&data.token_endpoint)?;
        let authorize = self.endpoint(&data.authorization_endpoint)?;
        let userinfo = data
            .userinfo_endpoint
            .as_deref()
            .map(|s| self.endpoint(s))
            .transpose()?;
        let end = data
            .end_session_endpoint
            .as_deref()
            .and_then(|s| self.endpoint(s).ok());
        let styles = &data.token_endpoint_auth_methods_supported;
        let post = !styles.is_empty() && !styles.iter().any(|s| s == "client_secret_basic");
        if post && !styles.iter().any(|s| s == "client_secret_post") {
            return Err(UNAVAILABLE);
        }
        let algorithms: Vec<Algorithm> = data
            .id_token_signing_alg_values_supported
            .iter()
            .filter_map(|s| s.parse().ok())
            .filter(|alg| !matches!(alg, Algorithm::HS256 | Algorithm::HS384 | Algorithm::HS512))
            .collect();
        if algorithms.is_empty() {
            return Err(UNAVAILABLE);
        }
        let jwks = self.endpoint(&data.jwks_uri)?;
        all.host
            .endpoints(&self.key, &token, &jwks, userinfo.as_ref())?;
        let keys: Keys = all.ask(&self.key, &jwks, Request::Metadata).await?;
        if keys.keys.len() > 128 {
            return Err(UNAVAILABLE);
        }
        let keys: Vec<Jwk> = keys
            .keys
            .into_iter()
            .filter(|v| {
                matches!(v["kty"].as_str(), Some("RSA" | "EC" | "OKP"))
                    && !v.as_object().is_some_and(|o| o.contains_key("d"))
            })
            .filter_map(|v| serde_json::from_value(v).ok())
            .collect();
        if keys.is_empty() {
            return Err(UNAVAILABLE);
        }
        Ok(Metadata {
            token,
            authorize,
            userinfo,
            end,
            post,
            algorithms,
            keys,
            fetched: Instant::now(),
        })
    }
    pub(super) async fn refresh(&self, all: &Providers, rotated: bool) -> Outcome<Arc<Metadata>> {
        if !rotated
            && let Some(p) = self.cached()
            && p.fetched.elapsed() < Duration::from_secs(300)
        {
            return Ok(p);
        }
        let mut last = self.rebuild.lock().await;
        if last.is_some_and(|at| at.elapsed() < Duration::from_secs(60)) {
            return self.cached().ok_or(UNAVAILABLE);
        }
        *last = Some(Instant::now());
        let provider = Arc::new(self.discover(all).await?);
        *self.cache.write().map_err(|_| UNAVAILABLE)? = Some(provider.clone());
        Ok(provider)
    }
}

//! Optional OAuth providers. Credential-bearing requests are built from a
//! fixed API origin. Only uncredentialed downloads can use arbitrary HTTPS
//! links, with public IP checks and pinned DNS in the shared transport.
mod auth;
mod microsoft;
mod todoist;
mod trello;
use super::sources;
use crate::Providers as Transport;
use crate::{Problem, Result};
pub(crate) use auth::Registry;
use axum::http::{
    StatusCode,
    header::{AUTHORIZATION, HeaderValue},
};
use reqwest::RequestBuilder;
use serde::de::DeserializeOwned;
use std::time::Duration;
use url::Url;
use zeroize::Zeroizing;

const UPSTREAM: Problem = Problem::Request(
    StatusCode::BAD_GATEWAY,
    14008,
    "The migration service returned an error.",
);
const LIMIT: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    14018,
    "The import has too many items or files.",
);
const MIB: usize = 1024 * 1024;
#[derive(Clone, Copy, PartialEq, Eq)]
enum Provider {
    Todoist,
    Trello,
    Microsoft,
}
impl Provider {
    fn name(self) -> &'static str {
        match self {
            Self::Microsoft => "microsoft-todo",
            Self::Todoist => "todoist",
            Self::Trello => "trello",
        }
    }
    fn base(self) -> &'static str {
        match self {
            Self::Microsoft => "https://graph.microsoft.com/v1.0/me/todo/",
            Self::Todoist => "https://api.todoist.com/api/v1/",
            Self::Trello => "https://api.trello.com/1/",
        }
    }
}
fn auth_header(provider: Provider, key: &str, token: &str) -> Result<HeaderValue> {
    if token.is_empty()
        || token.len() > 16384
        || !token
            .bytes()
            .all(|c| c.is_ascii_graphic() && !matches!(c, b'"' | b'\\'))
    {
        return Err(UPSTREAM);
    }
    let raw = Zeroizing::new(if provider == Provider::Trello {
        format!("OAuth oauth_consumer_key=\"{key}\", oauth_token=\"{token}\"")
    } else {
        format!("Bearer {token}")
    });
    let mut header = HeaderValue::from_str(&raw).map_err(|_| UPSTREAM)?;
    header.set_sensitive(true);
    Ok(header)
}

async fn read_body(req: RequestBuilder, max: usize) -> Result<Vec<u8>> {
    let mut response = req
        .timeout(crate::config::outgoing(30))
        .send()
        .await
        .map_err(|_| UPSTREAM)?;
    if !response.status().is_success() {
        return Err(match response.status() {
            StatusCode::NOT_FOUND => Problem::Request(
                StatusCode::NOT_FOUND,
                14008,
                "Migration source unavailable.",
            ),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                Problem::Request(StatusCode::UNAUTHORIZED, 14008, "Authorization failed.")
            }
            _ => UPSTREAM,
        });
    }
    if response
        .content_length()
        .is_some_and(|len| len > max as u64)
    {
        return Err(LIMIT);
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| UPSTREAM)? {
        if chunk.len() > max.saturating_sub(data.len()) {
            return Err(LIMIT);
        }
        data.extend_from_slice(&chunk)
    }
    Ok(data)
}
pub(super) struct Client {
    provider: Provider,
    bearer: HeaderValue,
    transport: Transport,
    remaining: usize,
    calls: usize,
}
impl Client {
    fn new(provider: Provider, bearer: HeaderValue, transport: Transport) -> Self {
        Self {
            provider,
            bearer,
            transport,
            remaining: 128 * MIB,
            calls: 0,
        }
    }
    pub(super) async fn load(mut self) -> Result<Vec<sources::Project>> {
        tokio::time::timeout(Duration::from_secs(3600), async {
            match self.provider {
                Provider::Todoist => todoist::load(&mut self).await,
                Provider::Microsoft => microsoft::load(&mut self).await,
                Provider::Trello => trello::load(&mut self).await,
            }
        })
        .await
        .map_err(|_| UPSTREAM)?
    }
    fn endpoint(&self, path: &str) -> Result<Url> {
        if path.is_empty()
            || path.len() > 4096
            || path.split('/').any(|p| {
                p.is_empty()
                    || p == "."
                    || p == ".."
                    || p.chars().any(|c| c.is_control() || "/\\?#%:".contains(c))
            })
        {
            return Err(UPSTREAM);
        }
        let mut u = Url::parse(self.provider.base()).map_err(|_| UPSTREAM)?;
        u.path_segments_mut()
            .map_err(|_| UPSTREAM)?
            .pop_if_empty()
            .extend(path.split('/'));
        Ok(u)
    }
    async fn json<T: DeserializeOwned>(&mut self, req: RequestBuilder) -> Result<T> {
        let data = self
            .request(req.header(AUTHORIZATION, self.bearer.clone()), 16 * MIB)
            .await?;
        serde_json::from_slice(&data).map_err(|_| UPSTREAM)
    }
    async fn request(&mut self, req: RequestBuilder, max: usize) -> Result<Vec<u8>> {
        if self.calls >= 10_000 || self.remaining == 0 {
            return Err(LIMIT);
        }
        self.calls += 1;
        let data = read_body(req, max.min(self.remaining)).await?;
        self.remaining -= data.len();
        Ok(data)
    }
    async fn get<T: DeserializeOwned>(&mut self, path: &str, query: &[(&str, &str)]) -> Result<T> {
        let url = self.endpoint(path)?;
        self.json(self.transport.get(url).await.ok_or(UPSTREAM)?.query(query))
            .await
    }
    async fn post_form<T: DeserializeOwned>(
        &mut self,
        path: &str,
        form: &[(&str, &str)],
    ) -> Result<T> {
        let url = self.endpoint(path)?;
        self.json(self.transport.post(url).await.ok_or(UPSTREAM)?.form(form))
            .await
    }
    async fn public_attachment(&mut self, address: &str) -> Result<Vec<u8>> {
        let u = Url::parse(address).map_err(|_| UPSTREAM)?;
        if u.scheme() != "https"
            || !u.username().is_empty()
            || u.password().is_some()
            || u.fragment().is_some()
        {
            return Err(UPSTREAM);
        }
        self.request(self.transport.get(u).await.ok_or(UPSTREAM)?, 32 * MIB)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixed_base_and_credentials() {
        let token = auth_header(Provider::Trello, "app", "sample").unwrap();
        assert!(token.is_sensitive());
        assert!(auth_header(Provider::Trello, "app", "bad\"x").is_err());
        let c = Client::new(Provider::Trello, token, Transport::default());
        assert_eq!(
            c.endpoint("boards/12/lists").unwrap().as_str(),
            "https://api.trello.com/1/boards/12/lists"
        );
        for path in [
            "//example.test",
            "users/../me",
            "tasks/%2f",
            "https://example.test",
            "/other",
            "a?b",
            "x#y",
            "..",
        ] {
            assert!(c.endpoint(path).is_err())
        }
    }
}

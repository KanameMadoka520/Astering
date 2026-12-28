//! External requests are restricted to provider-owned HTTPS origins. The
//! application credential never follows an image, a redirect or a view ping.
use super::*;
use astering_agent_runtime::async_trait;
use axum::http::{
    HeaderValue,
    header::{AUTHORIZATION, CONTENT_TYPE},
};
use std::time::Duration;
use tokio::{sync::OwnedSemaphorePermit, time::timeout};
use url::Url;

pub(super) const API: &str = "https://api.unsplash.com";
const IMAGE: &str = "https://images.unsplash.com";
const VIEWS: &str = "https://views.unsplash.com";
pub(super) const UPSTREAM: Problem =
    Problem::Request(StatusCode::BAD_GATEWAY, 0, "Unsplash unavailable.");
pub(super) const NOT_FOUND: Problem = Problem::Request(StatusCode::NOT_FOUND, 0, "Not Found");

fn base(value: &str) -> Result<Url> {
    Url::parse(value).map_err(|_| UPSTREAM)
}
pub(super) fn api(path: &str) -> Result<Url> {
    base(&format!("{API}/{path}"))
}
pub(super) fn id(s: &str, limit: usize) -> bool {
    !s.is_empty()
        && s.len() <= limit
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

pub(super) fn image(raw: &str) -> Result<Url> {
    let path = raw
        .split('?')
        .next()
        .and_then(|v| v.strip_prefix("https://images.unsplash.com/"))
        .ok_or(UPSTREAM)?;
    if !id(path, 256) {
        return Err(UPSTREAM);
    }
    canonical(raw, &format!("{IMAGE}/{path}"))
}
pub(super) fn download(raw: &str, photo: &str) -> Result<Url> {
    if !id(photo, 50) {
        return Err(UPSTREAM);
    }
    canonical(raw, &format!("{API}/photos/{photo}/download"))
}

// Reconstruct the path and propagate only the provider's attribution parameters.
fn canonical(raw: &str, expected: &str) -> Result<Url> {
    if raw.len() > 4096
        || raw.split('?').next() != Some(expected)
        || raw.contains('#')
        || raw.chars().any(char::is_control)
    {
        return Err(UPSTREAM);
    }
    let mut url = base(expected)?;
    for (name, value) in base(raw)?.query_pairs() {
        if matches!(name.as_ref(), "ixid" | "ixlib") {
            url.query_pairs_mut().append_pair(&name, &value);
        }
    }
    Ok(url)
}

pub(super) struct Request {
    pub(super) url: Url,
    pub(super) auth: Option<HeaderValue>,
    pub(super) limit: usize,
}
#[async_trait]
pub(super) trait Source: Send + Sync {
    async fn get(&self, request: Request) -> Result<Vec<u8>>;
}
pub(super) struct Http(pub(super) crate::Providers);
#[async_trait]
impl Source for Http {
    async fn get(&self, r: Request) -> Result<Vec<u8>> {
        let mut req = self.0.get(r.url).await.ok_or(UPSTREAM)?;
        if let Some(header) = r.auth {
            req = req.header(AUTHORIZATION, header)
        }
        let mut res = req.send().await.map_err(|_| UPSTREAM)?;
        match res.status() {
            StatusCode::NOT_FOUND => return Err(NOT_FOUND),
            StatusCode::TOO_MANY_REQUESTS => return Err(BUSY),
            code if code.is_success() => (),
            _ => return Err(UPSTREAM),
        }
        // The notification endpoints require only a successful status.
        if r.limit == 0 {
            return Ok(Vec::new());
        }
        if res.content_length().is_some_and(|len| len > r.limit as u64) {
            return Err(LARGE);
        }
        if res.headers().get(CONTENT_TYPE).is_none() {
            return Err(UPSTREAM);
        }
        let mut buf = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(|_| UPSTREAM)? {
            extend(&mut buf, &chunk, r.limit)?;
        }
        Ok(buf)
    }
}
pub(super) fn extend(buf: &mut Vec<u8>, chunk: &[u8], limit: usize) -> Result<()> {
    if chunk.len() > limit.saturating_sub(buf.len()) {
        return Err(LARGE);
    }
    buf.extend_from_slice(chunk);
    Ok(())
}

pub(super) struct Gateway {
    auth: HeaderValue,
    application: String,
    source: Arc<dyn Source>,
    queue: Semaphore,
    slots: Arc<Semaphore>,
    pings: Arc<Semaphore>,
}
pub(super) struct Payload {
    data: Vec<u8>,
    _permit: OwnedSemaphorePermit,
}
impl AsRef<[u8]> for Payload {
    fn as_ref(&self) -> &[u8] {
        &self.data
    }
}
impl Gateway {
    pub(super) fn new(
        application: String,
        token: &str,
        source: Arc<dyn Source>,
    ) -> std::result::Result<Self, &'static str> {
        if !id(&application, 128) || !id(token, 512) {
            return Err("Invalid Unsplash credentials");
        }
        let mut auth = HeaderValue::try_from(format!("Client-ID {token}"))
            .map_err(|_| "Invalid Unsplash credentials")?;
        auth.set_sensitive(true);
        Ok(Self {
            auth,
            application,
            source,
            queue: Semaphore::new(32),
            slots: Arc::new(Semaphore::new(6)),
            pings: Arc::new(Semaphore::new(16)),
        })
    }
    fn request(&self, url: Url, limit: usize) -> Result<Request> {
        if !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
            return Err(UPSTREAM);
        }
        let auth = match url.origin().ascii_serialization().as_str() {
            API => Some(self.auth.clone()),
            IMAGE | VIEWS => None,
            _ => return Err(UPSTREAM),
        };
        Ok(Request { url, auth, limit })
    }
    /// Hold a slot until downstream consumption. A slow receiver cannot turn
    /// small concurrent fetches into an unbounded queue of buffered JPEGs.
    pub(super) async fn get(&self, url: Url, limit: usize) -> Result<Payload> {
        let req = self.request(url, limit)?;
        let wait = self.queue.try_acquire().map_err(|_| BUSY)?;
        let permit = timeout(Duration::from_secs(3), self.slots.clone().acquire_owned())
            .await
            .map_err(|_| BUSY)?
            .map_err(|_| BUSY)?;
        drop(wait);
        let data = timeout(crate::config::outgoing(10), self.source.get(req))
            .await
            .map_err(|_| UPSTREAM)??;
        if data.len() > limit {
            return Err(LARGE);
        }
        Ok(Payload {
            data,
            _permit: permit,
        })
    }
    // Never block a local project read on its external, best-effort view ping.
    pub(super) fn viewed(&self, photo: &str) {
        if !id(photo, 50) {
            return;
        }
        let Ok(permit) = self.pings.clone().try_acquire_owned() else {
            return;
        };
        let Ok(mut url) = base("https://views.unsplash.com/v") else {
            return;
        };
        url.query_pairs_mut()
            .append_pair("app_id", &self.application)
            .append_pair("photo_id", photo);
        let Ok(req) = self.request(url, 0) else {
            return;
        };
        let source = self.source.clone();
        tokio::spawn(async move {
            let _slot = permit;
            if !matches!(
                timeout(crate::config::outgoing(4), source.get(req)).await,
                Ok(Ok(_))
            ) {
                tracing::debug!("Unsplash view notification failed");
            }
        });
    }
}

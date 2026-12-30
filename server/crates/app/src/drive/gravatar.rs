//! Optional public avatar service. HTTPS only, no browser requests to the
//! provider, and no caching or logging of addresses, URLs or upstream bytes.
use super::{MIB, Store, images};
use crate::config::setting;
use astering_agent_runtime::{async_trait, checked_get};
use axum::http::header;
use md5::Md5;
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    sync::{OnceCell, Semaphore},
    time::{Instant, timeout},
};
use url::Url;

const LIMIT: usize = 2 * MIB;
const BYTES: usize = 8 * MIB;
const ITEMS: usize = 128;
const INVALID: &str =
    "Set avatar.gravatarbaseurl to a public HTTPS base URL without credentials, query or fragment.";

#[async_trait]
trait Source: Sync + Send {
    async fn get(&self, url: Url) -> Option<Vec<u8>>;
}
struct Http;
#[async_trait]
impl Source for Http {
    async fn get(&self, url: Url) -> Option<Vec<u8>> {
        let mut response = checked_get(url)
            .await
            .ok()?
            .header(
                header::ACCEPT,
                "image/jpeg,image/png,image/apng,image/webp,image/gif",
            )
            .send()
            .await
            .ok()?;
        if response.status() != 200
            || response
                .content_length()
                .is_some_and(|len| len > LIMIT as u64)
        {
            return None;
        }
        let mime = response
            .headers()
            .get(header::CONTENT_TYPE)?
            .to_str()
            .ok()?
            .split(';')
            .next()?
            .trim()
            .to_ascii_lowercase();
        if !matches!(
            mime.as_str(),
            "image/jpeg" | "image/png" | "image/apng" | "image/webp" | "image/gif"
        ) {
            return None;
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            if chunk.len() > LIMIT.saturating_sub(body.len()) {
                return None;
            }
            body.extend_from_slice(&chunk);
        }
        Some(body)
    }
}

#[derive(PartialEq)]
struct Key {
    id: i64,
    width: u32,
    address: [u8; 32],
}
struct Loaded {
    expires: Instant,
    thumbnail: Option<images::Thumbnail>,
}
#[derive(Default)]
struct Cache(Mutex<VecDeque<(Key, Arc<OnceCell<Loaded>>)>>);
impl Cache {
    // Hold the lock only while manipulating a bounded set of entries.
    // In-flight requests share the same cell. Cancellation leaves it retryable.
    fn cell(&self, k: Key) -> Option<Arc<OnceCell<Loaded>>> {
        let mut entries = self.0.lock().ok()?;
        let now = Instant::now();
        entries.retain(|(_, c)| {
            c.get()
                .map_or_else(|| Arc::strong_count(c) > 1, |v| v.expires > now)
        });
        let cell = if let Some(i) = entries.iter().position(|(key, _)| key == &k) {
            entries.remove(i)?.1
        } else {
            if entries.len() >= ITEMS {
                let i = entries.iter().rposition(|(_, c)| c.initialized())?;
                entries.remove(i);
            }
            Arc::new(OnceCell::new())
        };
        entries.push_front((k, cell.clone()));
        Some(cell)
    }
    fn trim(&self) {
        let Ok(mut entries) = self.0.lock() else {
            return;
        };
        let mut available = BYTES;
        entries.retain(|(_, cell)| {
            let Some(thumbnail) = cell.get().and_then(|v| v.thumbnail.as_ref()) else {
                return true;
            };
            if let Some(remaining) = available.checked_sub(thumbnail.data.len()) {
                available = remaining;
                true
            } else {
                false
            }
        });
    }
}

pub(super) struct Provider {
    base: Url,
    lifetime: Duration,
    source: Arc<dyn Source>,
    cache: Cache,
    slots: Semaphore,
    waiters: Semaphore,
}
impl Provider {
    pub(super) fn configured() -> Result<Option<Self>, &'static str> {
        let enabled = match std::env::var("ASTERING_AVATAR_NETWORK").as_deref() {
            Err(std::env::VarError::NotPresent) | Ok("0" | "false") => false,
            Ok("1" | "true") => true,
            _ => return Err("Expected ASTERING_AVATAR_NETWORK=0 or 1"),
        };
        let lifetime = setting("AVATAR_GRAVATAREXPIRATION", "3600")
            .parse::<u64>()
            .ok()
            .filter(|n| *n <= 31_536_000)
            .ok_or("Set avatar.gravatarexpiration in seconds between 0 and 31536000.")?;
        let candidate = Self::new(
            &setting("AVATAR_GRAVATARBASEURL", "https://www.gravatar.com"),
            Duration::from_secs(lifetime),
            Arc::new(Http),
        )?;
        Ok(enabled.then_some(candidate))
    }
    fn new(raw: &str, lifetime: Duration, source: Arc<dyn Source>) -> Result<Self, &'static str> {
        if raw.len() > 2048
            || raw.contains('\\')
            || raw.chars().any(|c| c.is_control() || c.is_whitespace())
        {
            return Err(INVALID);
        }
        let base = Url::parse(raw.trim_end_matches('/')).map_err(|_| INVALID)?;
        if base.scheme() != "https"
            || base.domain().is_none()
            || !base.username().is_empty()
            || base.password().is_some()
            || base.query().is_some()
            || base.fragment().is_some()
        {
            return Err(INVALID);
        }
        Ok(Self {
            base,
            lifetime,
            source,
            cache: Cache::default(),
            slots: Semaphore::new(4),
            waiters: Semaphore::new(24),
        })
    }
    async fn load(&self, store: &Store, address: &str, width: u32) -> Option<images::Thumbnail> {
        let _slot = self.slots.acquire().await.ok()?;
        let mut url = self.base.clone();
        // This is the public Gravatar identifier expected by .81 mirrors. It
        // is never a credential, access decision, cache validator or log field.
        let id = hex::encode(Md5::digest(address.as_bytes()));
        url.path_segments_mut()
            .ok()?
            .pop_if_empty()
            .push("avatar")
            .push(&id);
        url.query_pairs_mut()
            .append_pair("s", &width.to_string())
            .append_pair("d", "mp");
        let bytes = self.source.get(url).await?;
        if bytes.is_empty() || bytes.len() > LIMIT {
            return None;
        }
        images::external_avatar(store, bytes, width).await.ok()
    }
    pub(super) async fn picture(
        &self,
        store: &Store,
        id: i64,
        email: &str,
        width: u32,
    ) -> Option<images::Thumbnail> {
        let _wait = self.waiters.try_acquire().ok()?;
        let address = zeroize::Zeroizing::new(email.to_lowercase());
        let key = Key {
            id,
            width,
            address: Sha256::digest(address.as_bytes()).into(),
        };
        let cell = self.cache.cell(key)?;
        let thumbnail = timeout(
            Duration::from_secs(6),
            cell.get_or_init(|| async {
                let thumbnail = timeout(
                    crate::config::outgoing(5),
                    self.load(store, &address, width),
                )
                .await
                .ok()
                .flatten();
                let ttl = if thumbnail.is_some() {
                    self.lifetime
                } else {
                    self.lifetime.min(Duration::from_secs(5))
                };
                Loaded {
                    expires: Instant::now() + ttl,
                    thumbnail,
                }
            }),
        )
        .await
        .ok()?
        .thumbnail
        .clone();
        self.cache.trim();
        thumbnail
    }
}

#[cfg(test)]
mod tests;

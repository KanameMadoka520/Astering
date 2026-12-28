//! Public HTTPS hops use the checked outbound policy. A site-specific
//! binding can only use generated Planka endpoints and never redirects. Do not
//! forward credentials to object storage, including subsequent redirects.
use super::*;
use astering_agent_runtime::{checked_get, checked_planka_logout, checked_post};
use reqwest::{
    Url,
    header::{HeaderMap, HeaderValue, LOCATION},
};
use serde::de::DeserializeOwned;
use std::time::Duration;
use zeroize::Zeroizing;

const MAX_JSON: usize = 4 << 20;
const MAX_ALL: usize = 128 << 20;
const MAX_FILES: usize = 64 << 20;
const MAX_RECORDS: usize = 50_000;
const CALLS: usize = 2_000;
pub(super) const BAD: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    14203,
    "Enter a Planka URL and token or login credentials.",
);
const CREDENTIALS: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    14201,
    "Planka rejected these credentials.",
);
const NO_API: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    14204,
    "The Planka API could not be reached.",
);
const STEP: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    14202,
    "Planka needs an additional login step. Use a token instead.",
);

pub(super) struct Client {
    pub(super) private: Option<astering_agent_runtime::trusted_planka::Connection>,
    pub(super) user: String,
    root: Url,
    calls: usize,
    decoded: usize,
    downloaded: usize,
    count: usize,
    auth: Option<HeaderValue>,
    cookie: Option<HeaderValue>,
    api_key: bool,
    owned: Option<Owned>,
    #[cfg(test)]
    pub(super) fixture: Option<super::tests::Server>,
}
struct Owned {
    private: Option<astering_agent_runtime::trusted_planka::Connection>,
    endpoint: Url,
    auth: HeaderValue,
}
async fn close(session: Owned) {
    let _ = tokio::time::timeout(crate::config::outgoing(8), async {
        let close = match session.private {
            Some(client) => client.logout(session.endpoint),
            None => checked_planka_logout(session.endpoint).await,
        };
        if let Ok(request) = close {
            let _ = request.header("authorization", session.auth).send().await;
        }
    })
    .await;
}
impl Drop for Client {
    fn drop(&mut self) {
        #[cfg(test)]
        if self.fixture.is_some() {
            return;
        }
        if let Some(session) = self.owned.take()
            && let Ok(rt) = tokio::runtime::Handle::try_current()
        {
            rt.spawn(close(session));
        }
    }
}

fn protected(value: &str) -> Result<HeaderValue> {
    let mut value = HeaderValue::from_str(value).map_err(|_| BAD)?;
    value.set_sensitive(true);
    Ok(value)
}
struct Reply {
    status: StatusCode,
    data: Vec<u8>,
}
impl Client {
    pub(super) fn new(raw: &str) -> Result<Self> {
        let mut root = Url::parse(raw.trim()).map_err(|_| BAD)?;
        if root.scheme() != "https"
            || root.host_str().is_none()
            || !root.username().is_empty()
            || root.password().is_some()
            || root.fragment().is_some()
            || root.query().is_some()
            || raw.len() > 4096
        {
            return Err(BAD);
        }
        let path = root.path().trim_end_matches('/');
        let path = path
            .strip_suffix("/api")
            .unwrap_or(path)
            .trim_end_matches('/')
            .to_owned();
        root.set_path(&path);
        Ok(Self {
            user: String::new(),
            private: None,
            root,
            calls: 0,
            decoded: 0,
            downloaded: 0,
            count: 0,
            auth: None,
            cookie: None,
            api_key: false,
            owned: None,
            #[cfg(test)]
            fixture: None,
        })
    }
    fn endpoint(&self, parts: &[&str]) -> Result<Url> {
        let mut url = self.root.clone();
        let mut seg = url.path_segments_mut().map_err(|_| BAD)?;
        seg.pop_if_empty();
        for part in parts {
            if matches!(*part, "" | "." | "..")
                || part.len() > 1024
                || part.contains(['\\', '/', '\0'])
            {
                return Err(invalid());
            }
            seg.push(part);
        }
        drop(seg);
        Ok(url)
    }
    fn headers(&self, send: bool, file: bool) -> HeaderMap {
        let mut headers = HeaderMap::new();
        if !file {
            headers.insert("accept", HeaderValue::from_static("application/json"));
        }
        if send && let Some(auth) = self.auth.as_ref() {
            if self.api_key {
                headers.insert("x-api-key", auth.clone());
            } else if file {
                if let Some(token) = &self.cookie {
                    headers.insert("cookie", token.clone());
                }
            } else {
                headers.insert("authorization", auth.clone());
            }
        }
        headers
    }
    pub(super) fn record(&mut self, n: usize) -> Result<()> {
        self.count = self.count.saturating_add(n);
        if self.count > MAX_RECORDS {
            return Err(limit());
        }
        Ok(())
    }
    async fn fetch(
        &mut self,
        mut url: Url,
        mut post: Option<Vec<u8>>,
        file: bool,
    ) -> Result<Reply> {
        let mut trusted = true;
        let mut retries = 0;
        for _ in 0..10 {
            if self.calls >= CALLS {
                return Err(limit());
            }
            self.calls += 1;
            let is_post = post.is_some();
            let headers = self.headers(trusted, file);
            let remaining = if file {
                MAX_FILES - self.downloaded
            } else {
                MAX_JSON.min(MAX_ALL - self.decoded)
            };
            #[cfg(test)]
            if let Some(server) = &self.fixture {
                // No requests leave the process in fixture tests.
                let (status, data) = server.reply(&url, &headers, post.as_deref())?;
                if data.len() > remaining {
                    return Err(limit());
                }
                if file {
                    self.downloaded += data.len();
                } else {
                    self.decoded += data.len();
                }
                return Ok(Reply { status, data });
            }
            let request = if let Some(body) = post.take() {
                match &self.private {
                    Some(client) => client.login(url.clone()),
                    None => checked_post(url.clone()).await,
                }
                .map_err(|_| NO_API)?
                .header("content-type", "application/json")
                .body(body)
            } else {
                match &self.private {
                    Some(client) => client.read(url.clone(), file),
                    None => checked_get(url.clone()).await,
                }
                .map_err(|_| NO_API)?
            };
            let mut response = request
                .headers(headers)
                .timeout(crate::config::outgoing(30))
                .send()
                .await
                .map_err(|_| NO_API)?;
            let status = response.status();
            if status.is_redirection() && self.private.is_some() {
                return Err(NO_API);
            }
            if status.is_redirection() && !is_post {
                let location = response
                    .headers()
                    .get(LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .ok_or(NO_API)?;
                (url, trusted) = redirect(&self.root, &url, location, file, trusted)?;
                continue;
            }
            if status.is_server_error() && !is_post && retries < 2 {
                retries += 1;
                tokio::time::sleep(Duration::from_millis(100 * retries)).await;
                continue;
            }
            if response
                .content_length()
                .is_some_and(|len| len > remaining as u64)
            {
                return Err(limit());
            }
            let mut data = Vec::new();
            while let Some(chunk) = response.chunk().await.map_err(|_| NO_API)? {
                if chunk.len() > remaining - data.len() {
                    return Err(limit());
                }
                data.extend_from_slice(&chunk);
                if file {
                    self.downloaded += chunk.len();
                } else {
                    self.decoded += chunk.len();
                }
            }
            return Ok(Reply { status, data });
        }
        Err(NO_API)
    }
    fn bearer(&mut self, token: &str) -> Result<()> {
        if token.is_empty() || token.len() > 16384 || token.contains([';', '\r', '\n']) {
            return Err(CREDENTIALS);
        }
        self.api_key = false;
        self.auth = Some(protected(&format!("Bearer {token}"))?);
        self.cookie = Some(protected(&format!("accessToken={token}"))?);
        Ok(())
    }
    async fn probe(&mut self) -> Result<()> {
        #[derive(Deserialize)]
        struct Me {
            item: Who,
        }
        #[derive(Deserialize)]
        struct Who {
            id: String,
        }
        let reply = self
            .fetch(self.endpoint(&["api", "users", "me"])?, None, false)
            .await?;
        if reply.status == StatusCode::UNAUTHORIZED {
            return Err(CREDENTIALS);
        }
        if reply.status != StatusCode::OK {
            return Err(NO_API);
        }
        let me: Me = serde_json::from_slice(&reply.data).map_err(|_| NO_API)?;
        if me.item.id.is_empty() {
            return Err(NO_API);
        }
        self.user = me.item.id;
        Ok(())
    }
    pub(super) async fn login(&mut self, config: &Planka) -> Result<()> {
        if !config.token.is_empty() {
            if config.token.len() > 16384 {
                return Err(BAD);
            }
            self.auth = Some(protected(&config.token)?);
            self.api_key = true;
            match self.probe().await {
                Err(Problem::Request(_, 14201, _)) => self.bearer(&config.token)?,
                result => return result,
            }
        } else {
            if config.username.is_empty()
                || config.password.is_empty()
                || config.username.len() > 1024
                || config.password.len() > 16384
            {
                return Err(BAD);
            }
            #[derive(serde::Serialize)]
            struct Login<'a> {
                #[serde(rename = "emailOrUsername")]
                name: &'a str,
                password: &'a str,
            }
            #[derive(Deserialize, Default)]
            #[serde(default)]
            struct Session {
                step: String,
                item: String,
            }
            let body = serde_json::to_vec(&Login {
                name: &config.username,
                password: &config.password,
            })
            .map_err(|_| BAD)?;
            let reply = self
                .fetch(self.endpoint(&["api", "access-tokens"])?, Some(body), false)
                .await?;
            let data = Zeroizing::new(reply.data);
            let session: Session = serde_json::from_slice(&data).unwrap_or_default();
            if !session.step.is_empty() {
                return Err(STEP);
            }
            if reply.status != StatusCode::OK {
                return Err(CREDENTIALS);
            }
            self.bearer(&Zeroizing::new(session.item))?;
            self.owned = Some(Owned {
                private: self.private.clone(),
                endpoint: self.endpoint(&["api", "access-tokens", "me"])?,
                auth: self.auth.clone().ok_or(CREDENTIALS)?,
            });
        }
        self.probe().await
    }
    pub(super) async fn logout(&mut self) {
        if let Some(session) = self.owned.take() {
            #[cfg(test)]
            if let Some(server) = &self.fixture {
                server.logout(&session.endpoint);
                return;
            }
            close(session).await;
        }
    }
    pub(super) async fn get<T: DeserializeOwned>(
        &mut self,
        parts: &[&str],
        query: &[(&str, &str)],
    ) -> Result<T> {
        let mut url = self.endpoint(parts)?;
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query);
        }
        let reply = self.fetch(url, None, false).await?;
        match reply.status {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(CREDENTIALS),
            s if s.is_success() => serde_json::from_slice(&reply.data).map_err(|_| invalid()),
            _ => Err(NO_API),
        }
    }
    pub(super) async fn download(&mut self, id: &str, name: &str) -> Result<Vec<u8>> {
        let url = self.endpoint(&["attachments", id, "download", name])?;
        let reply = self.fetch(url, None, true).await?;
        if !reply.status.is_success() {
            return Err(NO_API);
        }
        Ok(reply.data)
    }
}

pub(super) fn redirect(
    root: &Url,
    url: &Url,
    location: &str,
    file: bool,
    trusted: bool,
) -> Result<(Url, bool)> {
    let next = url.join(location).map_err(|_| NO_API)?;
    let same = next.origin() == root.origin();
    if next.scheme() != "https"
        || !next.username().is_empty()
        || next.password().is_some()
        || (!same && !file)
    {
        return Err(NO_API);
    }
    Ok((next, trusted && same))
}

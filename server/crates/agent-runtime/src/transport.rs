use crate::{
    Answer, Definition, Failure, Message, Result, Usage,
    protocol::{Decoder, body},
};
use async_trait::async_trait;
use reqwest::{Client, Url, header::HeaderValue};
use std::{
    net::IpAddr,
    time::{Duration, Instant},
};
use zeroize::Zeroizing;
mod search;
pub use search::{SearchProvider, SearchReport, Source, validate as validate_query};
const MAX: usize = 32 * 1024 * 1024;

/// Objective metadata from a model response, including responses rejected
/// before a complete message was returned.
pub struct ResponseDiagnostics {
    pub usage: Usage,
    pub stop_reason: Option<&'static str>,
    pub streaming: bool,
    pub first_text_ms: Option<u64>,
    pub duration_ms: u64,
    pub http_status: u16,
}

/// Non-serializable. The key is never included in an endpoint or error.
pub struct Provider {
    pub(crate) protocol: String,
    pub(crate) model: String,
    pub(crate) max_output_tokens: u64,
    pub(crate) streaming: bool,
    pub(crate) output_field: String,
    secret: Zeroizing<String>,
    url: Url,
    private: Option<Client>,
    display: String,
}
impl Provider {
    /// Use a different credential at the same resolved request destination.
    pub fn with_credential(&self, secret: String) -> Self {
        Self {
            protocol: self.protocol.clone(),
            model: self.model.clone(),
            max_output_tokens: self.max_output_tokens,
            streaming: self.streaming,
            output_field: self.output_field.clone(),
            secret: Zeroizing::new(secret),
            url: self.url.clone(),
            private: self.private.clone(),
            display: self.display.clone(),
        }
    }

    pub fn new(
        base: &str,
        protocol: &str,
        model: &str,
        secret: String,
        streaming: bool,
    ) -> Result<Self> {
        let secret = Zeroizing::new(secret);
        if model.trim().is_empty() || model.len() > 600 {
            return Err(Failure::Invalid);
        }
        let mut url = Url::parse(base).map_err(|_| Failure::Destination)?;
        if url.scheme() != "https"
            || url.host_str().is_none()
            || url.query().is_some()
            || url.fragment().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err(Failure::Destination);
        }
        let gem = model.strip_prefix("models/").unwrap_or(model);
        let suffix = match protocol {
            "openai-chat" => "chat/completions".to_owned(),
            "openai-responses" => "responses".to_owned(),
            "anthropic" => "messages".to_owned(),
            "gemini"
                if gem
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
                    && !gem.is_empty() =>
            {
                format!(
                    "models/{gem}:{}",
                    if streaming {
                        "streamGenerateContent"
                    } else {
                        "generateContent"
                    }
                )
            }
            _ => return Err(Failure::Invalid),
        };
        let path = format!("{}/{}", url.path().trim_end_matches('/'), suffix);
        url.set_path(&path);
        if protocol == "gemini" && streaming {
            url.set_query(Some("alt=sse"))
        }
        let field = if url.host_str() == Some("api.deepseek.com") {
            "max_tokens"
        } else {
            "max_completion_tokens"
        };
        Ok(Self {
            private: None,
            protocol: protocol.into(),
            model: model.into(),
            streaming,
            secret,
            display: url.to_string(),
            url,
            max_output_tokens: 0,
            output_field: field.into(),
        })
    }
    pub fn routed(mut self, route: crate::trusted_models::ModelRoute<'_>) -> Result<Self> {
        if self.private.is_some() {
            return Err(Failure::Destination);
        }
        self.private = route.client(&self.url, &self.protocol, false)?;
        Ok(self)
    }
    async fn client(&self) -> Result<Client> {
        match &self.private {
            Some(client) => Ok(client.clone()),
            None => checked_client(&self.url).await,
        }
    }
    pub fn shared(mut self, id: uuid::Uuid) -> Self {
        self.display = format!("shared:{id}");
        self
    }
    pub fn capacity(mut self, max: u64, field: &str) -> Result<Self> {
        if max > 9_007_199_254_740_991 {
            return Err(Failure::Invalid);
        }
        if !field.is_empty() {
            if !matches!(field, "max_tokens" | "max_completion_tokens") {
                return Err(Failure::Invalid);
            }
            self.output_field = field.into()
        }
        self.max_output_tokens = if self.protocol == "anthropic" && max == 0 {
            128000
        } else {
            max
        };
        Ok(self)
    }
    pub fn endpoint(&self) -> &str {
        &self.display
    }
    pub fn model(&self) -> &str {
        &self.model
    }
    pub fn protocol(&self) -> &str {
        &self.protocol
    }
    pub fn streaming(&self) -> bool {
        self.streaming
    }
    pub fn max_output(&self) -> u64 {
        self.max_output_tokens
    }
}

#[async_trait]
pub trait Gateway: Send + Sync {
    /// An isolated gateway must never start model discovery on the network.
    async fn models(
        &self,
        _base: &str,
        _protocol: &str,
        _key: String,
    ) -> Result<serde_json::Value> {
        Err(Failure::Unavailable)
    }
    /// Mock gateways cannot accidentally reach a configured upstream.
    async fn routed_models(
        &self,
        route: crate::trusted_models::ModelRoute<'_>,
        base: &str,
        protocol: &str,
        key: String,
    ) -> Result<serde_json::Value> {
        if route.is_private() {
            return Err(Failure::Unavailable);
        }
        self.models(base, protocol, key).await
    }
    /// Download only after a domain has established provenance and permission.
    /// No implicit network traffic in isolated or mock gateways.
    async fn public_picture(&self, _url: Url) -> Result<Vec<u8>> {
        Err(Failure::Unavailable)
    }
    async fn mcp(&self, _endpoint: crate::mcp::Endpoint) -> Result<Box<dyn crate::mcp::Peer>> {
        Err(Failure::Unavailable)
    }
    /// Mock gateways never fall through to an external search service.
    async fn search(&self, _p: &SearchProvider, _query: &str) -> Result<SearchReport> {
        Err(Failure::Unavailable)
    }
    async fn request(
        &self,
        p: &Provider,
        messages: &[Message],
        tools: &[Definition],
        delta: &mut (dyn FnMut(&str) + Send),
    ) -> Result<Answer>;
    /// Insert request-scoped evidence without retaining it in the checkpoint.
    async fn request_with_evidence(
        &self,
        p: &Provider,
        messages: &[Message],
        evidence: &Message,
        tools: &[Definition],
        delta: &mut (dyn FnMut(&str) + Send),
    ) -> Result<Answer> {
        let messages: Vec<_> = outbound_messages(messages, evidence).cloned().collect();
        self.request(p, &messages, tools, delta).await
    }
    async fn request_with_diagnostics(
        &self,
        p: &Provider,
        messages: &[Message],
        delta: &mut (dyn FnMut(&str) + Send),
    ) -> (Result<Answer>, Option<ResponseDiagnostics>) {
        (self.request(p, messages, &[], delta).await, None)
    }
}
// Keep the receipt next to the historical summary and before current instructions.
fn outbound_messages<'a>(
    messages: &'a [Message],
    evidence: &'a Message,
) -> impl Iterator<Item = &'a Message> {
    let (prefix, tail) = messages.split_at(2.min(messages.len()));
    prefix.iter().chain(std::iter::once(evidence)).chain(tail)
}

/// Validate the entire answer set and force the connector to use only that
/// pinned set. Redirects, system proxies and implicit HTTP retries are off.
pub struct Network;
#[async_trait]
impl Gateway for Network {
    async fn routed_models(
        &self,
        route: crate::trusted_models::ModelRoute<'_>,
        base: &str,
        protocol: &str,
        key: String,
    ) -> Result<serde_json::Value> {
        crate::discovery::routed(base, protocol, key, Some(route)).await
    }
    async fn models(&self, base: &str, protocol: &str, key: String) -> Result<serde_json::Value> {
        crate::list_models(base, protocol, key).await
    }
    async fn public_picture(&self, url: Url) -> Result<Vec<u8>> {
        if url.scheme() != "https"
            || url.domain().is_none()
            || url.port().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(Failure::Destination);
        }
        let client = checked_client(&url).await?;
        let mut response = client
            .get(url)
            .timeout(Duration::from_secs(12))
            .header(
                "Accept",
                "image/png,image/apng,image/jpeg,image/webp,image/gif",
            )
            .send()
            .await
            .map_err(|_| Failure::Transport)?;
        if response.status() != reqwest::StatusCode::OK {
            return Err(Failure::Http(response.status().as_u16()));
        }
        let mime = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .split(';')
            .next()
            .unwrap_or_default()
            .trim();
        if !matches!(
            mime,
            "image/png"
                | "image/apng"
                | "image/jpeg"
                | "image/webp"
                | "image/gif"
                | "application/octet-stream"
        ) {
            return Err(Failure::Malformed);
        }
        const MAX: usize = 8 * 1024 * 1024;
        if response.content_length().is_some_and(|n| n > MAX as u64) {
            return Err(Failure::Oversize);
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| Failure::Interrupted)? {
            if chunk.len() > MAX - bytes.len() {
                return Err(Failure::Oversize);
            }
            bytes.extend_from_slice(&chunk);
        }
        if bytes.is_empty() {
            return Err(Failure::Malformed);
        }
        Ok(bytes)
    }
    async fn mcp(&self, endpoint: crate::mcp::Endpoint) -> Result<Box<dyn crate::mcp::Peer>> {
        crate::mcp::open(endpoint).await
    }
    async fn search(&self, p: &SearchProvider, query: &str) -> Result<SearchReport> {
        p.search(query).await
    }
    async fn request(
        &self,
        p: &Provider,
        messages: &[Message],
        tools: &[Definition],
        delta: &mut (dyn FnMut(&str) + Send),
    ) -> Result<Answer> {
        let client = p.client().await?;
        send(&client, p, p.url.clone(), messages, tools, delta, None).await
    }
    async fn request_with_evidence(
        &self,
        p: &Provider,
        messages: &[Message],
        evidence: &Message,
        tools: &[Definition],
        delta: &mut (dyn FnMut(&str) + Send),
    ) -> Result<Answer> {
        let client = p.client().await?;
        let json = body(p, outbound_messages(messages, evidence), tools)?;
        wire(&client, p, p.url.clone(), json, delta, None, None).await
    }
    async fn request_with_diagnostics(
        &self,
        p: &Provider,
        messages: &[Message],
        delta: &mut (dyn FnMut(&str) + Send),
    ) -> (Result<Answer>, Option<ResponseDiagnostics>) {
        let client = match p.client().await {
            Ok(client) => client,
            Err(error) => return (Err(error), None),
        };
        let mut diagnostics = None;
        let result = send(
            &client,
            p,
            p.url.clone(),
            messages,
            &[],
            delta,
            Some(&mut diagnostics),
        )
        .await;
        (result, diagnostics)
    }
}

pub(crate) async fn addresses(url: &Url) -> Result<Vec<std::net::SocketAddr>> {
    if !matches!(url.scheme(), "https" | "wss")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(Failure::Destination);
    }
    pinned_addresses(url).await
}

async fn pinned_addresses(url: &Url) -> Result<Vec<std::net::SocketAddr>> {
    let host = url.host_str().ok_or(Failure::Destination)?;
    let port = url.port_or_known_default().ok_or(Failure::Destination)?;
    let addresses = tokio::time::timeout(
        Duration::from_secs(10),
        tokio::net::lookup_host((host, port)),
    )
    .await
    .map_err(|_| Failure::Transport)?
    .map_err(|_| Failure::Transport)?
    .collect::<Vec<_>>();
    if addresses.is_empty() || addresses.iter().any(|a| !public(a.ip())) {
        return Err(Failure::Destination);
    }
    Ok(addresses)
}

/// Build a single GET pinned to the validated HTTPS destination. Callers
/// must first apply their own origin, path, credential and payload policies.
/// Never return a reusable client that could be pointed to a different host.
pub async fn checked_get(url: Url) -> Result<reqwest::RequestBuilder> {
    if url.scheme() != "https" {
        return Err(Failure::Destination);
    }
    Ok(checked_client(&url).await?.get(url))
}

/// POST to one fixed HTTPS destination using the same address and redirect policy.
pub async fn checked_post(url: Url) -> Result<reqwest::RequestBuilder> {
    if url.scheme() != "https" {
        return Err(Failure::Destination);
    }
    Ok(checked_client(&url).await?.post(url))
}

/// Only for releasing a Planka login created by this import. The caller
/// must verify the exact original origin before adding the session header.
pub async fn checked_planka_logout(url: Url) -> Result<reqwest::RequestBuilder> {
    if url.scheme() != "https"
        || url.query().is_some()
        || !url.path().ends_with("/api/access-tokens/me")
    {
        return Err(Failure::Destination);
    }
    Ok(checked_client(&url).await?.delete(url))
}

/// Legacy webhooks alone can explicitly opt into public HTTP. This path
/// never returns a general-purpose client and is not used by model adapters.
pub async fn webhook_request(url: Url, allow_http: bool) -> Result<reqwest::RequestBuilder> {
    if url.scheme() == "https" {
        return checked_post(url).await;
    }
    if !allow_http
        || url.scheme() != "http"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(Failure::Destination);
    }
    let resolved = pinned_addresses(&url).await?;
    let host = url.host_str().ok_or(Failure::Destination)?;
    let client = builder()
        .resolve_to_addrs(host, &resolved)
        .build()
        .map_err(|_| Failure::Transport)?;
    Ok(client.post(url))
}

pub(crate) async fn checked_client(url: &Url) -> Result<Client> {
    let resolved = addresses(url).await?;
    let host = url.host_str().ok_or(Failure::Destination)?;
    builder()
        .https_only(true)
        .resolve_to_addrs(host, &resolved)
        .build()
        .map_err(|_| Failure::Transport)
}

pub(crate) fn builder() -> reqwest::ClientBuilder {
    Client::builder()
        .no_proxy()
        .retry(reqwest::retry::never())
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
}
fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let [a, b, c, _] = v.octets();
            !(v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_documentation()
                || a == 0
                || a >= 224
                || (a == 100 && (64..128).contains(&b))
                || (a == 192 && ((b == 0 && c == 0) || (b == 88 && c == 99)))
                || (a == 198 && (18..=19).contains(&b)))
        }
        IpAddr::V6(v) => {
            let [a, b, ..] = v.segments();
            (0x2000..0x4000).contains(&a)
                && a != 0x2002
                && !(a == 0x2001 && (b < 0x200 || b == 0xdb8))
                && !(a == 0x3fff && b < 0x1000)
        }
    }
}

pub(crate) fn authorize(
    mut req: reqwest::RequestBuilder,
    protocol: &str,
    secret: &str,
) -> Result<reqwest::RequestBuilder> {
    if !secret.is_empty() {
        let (header, key) = match protocol {
            "anthropic" => {
                req = req.header("anthropic-version", "2023-06-01");
                ("x-api-key", HeaderValue::from_str(secret))
            }
            "gemini" => ("x-goog-api-key", HeaderValue::from_str(secret)),
            _ => (
                "authorization",
                HeaderValue::from_str(&format!("Bearer {}", secret)),
            ),
        };
        let mut key = key.map_err(|_| Failure::Invalid)?;
        key.set_sensitive(true);
        req = req.header(header, key);
    }
    Ok(req)
}

async fn send(
    client: &Client,
    p: &Provider,
    url: Url,
    messages: &[Message],
    tools: &[Definition],
    delta: &mut (dyn FnMut(&str) + Send),
    diagnostics: Option<&mut Option<ResponseDiagnostics>>,
) -> Result<Answer> {
    let json = body(p, messages, tools)?;
    wire(client, p, url, json, delta, None, diagnostics).await
}

async fn wire(
    client: &Client,
    p: &Provider,
    url: Url,
    body: serde_json::Value,
    delta: &mut (dyn FnMut(&str) + Send),
    mut evidence: Option<&mut search::Evidence>,
    diagnostics: Option<&mut Option<ResponseDiagnostics>>,
) -> Result<Answer> {
    let started = Instant::now();
    let req = authorize(client.post(url), &p.protocol, &p.secret)?;
    let mut res = req
        .json(&body)
        .send()
        .await
        .map_err(|_| Failure::Transport)?;
    drop(body);
    let status = res.status().as_u16();
    let stream = res
        .headers()
        .get("content-type")
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.split(';').next())
        .is_some_and(|s| s.trim().eq_ignore_ascii_case("text/event-stream"));
    let mut decoder = Decoder::new(diagnostics.is_some());
    let result = decode_response(
        &mut res,
        p,
        &mut decoder,
        delta,
        evidence.as_deref_mut(),
        stream,
        started,
    )
    .await;
    if let Some(record) = diagnostics {
        *record = Some(ResponseDiagnostics {
            usage: decoder.answer.usage,
            stop_reason: decoder.answer.diagnostic_stop(),
            streaming: stream,
            first_text_ms: decoder.answer.first_text_ms,
            duration_ms: started.elapsed().as_millis() as u64,
            http_status: status,
        });
    }
    result?;
    let mut a = decoder.finish(p, stream, evidence.is_some_and(|e| e.verified))?;
    a.duration_ms = started.elapsed().as_millis() as u64;
    a.http_status = status;
    Ok(a)
}

async fn decode_response(
    res: &mut reqwest::Response,
    p: &Provider,
    decoder: &mut Decoder,
    delta: &mut (dyn FnMut(&str) + Send),
    mut evidence: Option<&mut search::Evidence>,
    stream: bool,
    started: Instant,
) -> Result<()> {
    if !res.status().is_success() {
        let status = res.status().as_u16();
        // Inspect only bounded rejection data. Never surface the provider
        // body, which may contain parts of the prompt or the submitted key.
        if matches!(status, 400 | 403 | 413 | 422)
            && let Ok(Some(v)) =
                tokio::time::timeout(Duration::from_secs(2), rejection_body(res)).await
        {
            let code = v["error"]["code"].as_str().unwrap_or_default();
            if matches!(status, 400 | 403 | 422)
                && [code, v["error"]["type"].as_str().unwrap_or_default()]
                    .iter()
                    .any(|value| {
                        matches!(
                            *value,
                            "invalid_api_key" | "credit_balance_exhausted" | "insufficient_quota"
                        )
                    })
            {
                return Err(Failure::Credential(status));
            }
            let text = v["error"]["message"]
                .as_str()
                .unwrap_or_default()
                .to_ascii_lowercase();
            // Some vision APIs use 400/422 for the same pre-generation
            // rejection as 413. Do not retry generic validation failures.
            if matches!(status, 400 | 422)
                && (matches!(
                    code,
                    "too_many_images"
                        | "image_count_exceeded"
                        | "image_too_large"
                        | "request_too_large"
                        | "payload_too_large"
                        | "max_images_exceeded"
                ) || [
                    "too many images",
                    "maximum number of images",
                    "image count exceeds",
                    "request body too large",
                    "request payload size exceeds",
                    "image is too large",
                    "图片数量超过",
                    "图片数量超出",
                    "图片过多",
                    "请求体过大",
                ]
                .iter()
                .any(|message| text.contains(message)))
            {
                return Err(Failure::Http(413));
            }
            if status != 403
                && (matches!(
                    code,
                    "context_length_exceeded" | "context_window_exceeded" | "input_too_long"
                ) || [
                    "maximum context length",
                    "input token count exceeds",
                    "context window exceeded",
                    "prompt is too long",
                ]
                .iter()
                .any(|message| text.contains(message)))
            {
                return Err(Failure::Context);
            }
        }
        return Err(Failure::Http(status));
    }
    let mut limit_trailer_deadline = None;
    let result = async {
        let mut total = 0;
        let mut raw = Vec::new();
        let mut event = Vec::new();
        loop {
            let next = match limit_trailer_deadline {
                Some(deadline) => tokio::time::timeout_at(deadline, res.chunk())
                    .await
                    .map_err(|_| Failure::Limit)?,
                None => res.chunk().await,
            };
            let Some(bytes) = next.map_err(|_| Failure::Interrupted)? else {
                break;
            };
            total += bytes.len();
            if total > MAX {
                return Err(Failure::Oversize);
            }
            if !stream {
                raw.extend_from_slice(&bytes);
                continue;
            }
            for part in bytes.split_inclusive(|b| *b == b'\n') {
                raw.extend_from_slice(part);
                if raw.last() != Some(&b'\n') {
                    continue;
                }
                raw.pop();
                if raw.last() == Some(&b'\r') {
                    raw.pop();
                }
                if raw.is_empty() && !event.is_empty() {
                    event.pop();
                    if event == b"[DONE]" {
                        if p.protocol == "openai-chat" {
                            decoder.complete = true;
                        }
                        if limit_trailer_deadline.is_some() {
                            break;
                        }
                    } else {
                        let value =
                            serde_json::from_slice(&event).map_err(|_| Failure::Malformed)?;
                        if limit_trailer_deadline.is_some() {
                            decoder.chat_usage_trailer(&value);
                            event.clear();
                            continue;
                        }
                        if let Some(obs) = evidence.as_mut() {
                            obs.observe(&p.protocol, &value)?;
                            // Server search inputs never belong to application tool calls.
                            if p.protocol == "anthropic"
                                && value["delta"]["type"] == "input_json_delta"
                            {
                                event.clear();
                                raw.clear();
                                continue;
                            }
                        }
                        let n = decoder.answer.message.content.len();
                        match decoder.parse(&p.protocol, value, true) {
                            Err(Failure::Limit)
                                if p.protocol == "openai-chat" && decoder.observes_failure() =>
                            {
                                limit_trailer_deadline =
                                    Some(tokio::time::Instant::now() + Duration::from_secs(1));
                                event.clear();
                                continue;
                            }
                            result => result?,
                        }
                        if decoder.answer.message.content.len() > n {
                            decoder
                                .answer
                                .first_text_ms
                                .get_or_insert(started.elapsed().as_millis() as u64);
                            if let Some(part) = decoder.answer.message.content.get(n..) {
                                delta(part)
                            }
                        }
                    }
                    event.clear();
                } else if let Some(data) = raw.strip_prefix(b"data:") {
                    event.extend_from_slice(data.strip_prefix(b" ").unwrap_or(data));
                    event.push(b'\n');
                }
                raw.clear();
            }
            if decoder.complete && p.protocol != "gemini" {
                break;
            }
        }
        if !stream {
            let value = serde_json::from_slice(&raw).map_err(|_| Failure::Malformed)?;
            if let Some(obs) = evidence.as_mut() {
                obs.observe(&p.protocol, &value)?
            }
            decoder.parse(&p.protocol, value, false)?;
        }
        Ok(())
    }
    .await;
    if limit_trailer_deadline.is_some() {
        return Err(Failure::Limit);
    }
    result
}

async fn rejection_body(res: &mut reqwest::Response) -> Option<serde_json::Value> {
    let mut reason = Vec::new();
    while let Some(chunk) = res.chunk().await.ok()? {
        if chunk.len() > 16384 - reason.len() {
            return None;
        }
        reason.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&reason).ok()
}

/// Parse one operator-supplied root for one private HTTPS client only.
pub fn private_root_certificate(raw: &str) -> Result<reqwest::Certificate> {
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
mod tests;

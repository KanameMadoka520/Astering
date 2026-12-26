use super::*;
use crate::transport::authorize;
use reqwest::{Client, RequestBuilder, Response, header::HeaderValue};
use std::time::Duration;

struct Stream {
    response: Response,
    buf: Vec<u8>,
    scan: usize,
}
impl Stream {
    fn new(response: Response) -> Result<Self> {
        if !is_sse(&response) {
            return Err(Failure::Malformed);
        }
        Ok(Self {
            response,
            buf: vec![],
            scan: 0,
        })
    }
    async fn next(&mut self) -> Result<(String, String)> {
        let mut size = 0;
        let mut kind = "message".to_owned();
        let mut data = String::new();
        loop {
            if let Some(end) = self.buf[self.scan..].iter().position(|b| *b == b'\n') {
                let line = &self.buf[self.scan..self.scan + end];
                self.scan += end + 1;
                size += end + 1;
                if size > LIMIT {
                    return Err(Failure::Oversize);
                }
                let line = std::str::from_utf8(line)
                    .map_err(|_| Failure::Malformed)?
                    .trim_end_matches('\r');
                if line.is_empty() {
                    if !data.is_empty() {
                        data.pop();
                        return Ok((kind, data));
                    }
                    kind = "message".into()
                } else if let Some(d) = line.strip_prefix("data:") {
                    data.push_str(d.strip_prefix(' ').unwrap_or(d));
                    data.push('\n')
                } else if let Some(k) = line.strip_prefix("event:") {
                    kind = k.trim().into()
                }
                continue;
            }
            if self.scan > 0 {
                self.buf.drain(..self.scan);
                self.scan = 0
            }
            let chunk = self
                .response
                .chunk()
                .await
                .map_err(|_| Failure::Transport)?
                .ok_or(Failure::Interrupted)?;
            if self.buf.len() + chunk.len() > LIMIT {
                return Err(Failure::Oversize);
            }
            self.buf.extend_from_slice(&chunk)
        }
    }
    async fn reply(&mut self, id: u64) -> Result<Value> {
        for _ in 0..64 {
            let (kind, data) = self.next().await?;
            if !matches!(kind.as_str(), "message" | "") {
                continue;
            }
            let v: Value = serde_json::from_str(&data).map_err(|_| Failure::Malformed)?;
            if v.get("id").is_none()
                && v["method"]
                    .as_str()
                    .is_some_and(|s| s.starts_with("notifications/"))
            {
                continue;
            }
            return result(id, v);
        }
        Err(Failure::Oversize)
    }
}
fn is_sse(r: &Response) -> bool {
    r.headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(';').next())
        .is_some_and(|s| s.trim().eq_ignore_ascii_case("text/event-stream"))
}
fn result(id: u64, mut v: Value) -> Result<Value> {
    if v["jsonrpc"] != "2.0"
        || v["id"] != id
        || !v["result"].is_object()
        || v.get("method").is_some()
        || v.get("error").is_some()
    {
        return Err(Failure::Malformed);
    }
    Ok(v["result"].take())
}
async fn parse(id: u64, mut response: Response) -> Result<Value> {
    if is_sse(&response) {
        return Stream::new(response)?.reply(id).await;
    }
    let mut bytes = Vec::new();
    while let Some(b) = response.chunk().await.map_err(|_| Failure::Transport)? {
        if bytes.len() + b.len() > LIMIT {
            return Err(Failure::Oversize);
        }
        bytes.extend_from_slice(&b)
    }
    result(
        id,
        serde_json::from_slice(&bytes).map_err(|_| Failure::Malformed)?,
    )
}
pub(super) struct Session {
    pub endpoint: Endpoint,
    pub name: String,
    pub version: String,
    client: Client,
    url: Url,
    protocol: String,
    session: Option<HeaderValue>,
    events: Option<Stream>,
    next: u64,
}
impl Session {
    pub async fn new(endpoint: Endpoint, client: Client) -> Result<Self> {
        let mut s = Self {
            url: endpoint.url.clone(),
            endpoint,
            client,
            name: String::new(),
            version: String::new(),
            protocol: String::new(),
            session: None,
            events: None,
            next: 0,
        };
        if s.endpoint.legacy {
            s.endpoint.validate().await?;
            let r = authorize(s.client.get(s.url.clone()), "mcp", &s.endpoint.key)?
                .header("Accept", "text/event-stream")
                .send()
                .await
                .map_err(|_| Failure::Transport)?;
            if !r.status().is_success() {
                return Err(Failure::Http(r.status().as_u16()));
            }
            let mut events = Stream::new(r)?;
            let (kind, data) = events.next().await?;
            if kind != "endpoint" || data.len() > 4096 {
                return Err(Failure::Malformed);
            }
            let url = s.url.join(&data).map_err(|_| Failure::Destination)?;
            if url.origin() != s.url.origin()
                || !url.username().is_empty()
                || url.password().is_some()
                || url.fragment().is_some()
            {
                return Err(Failure::Destination);
            }
            s.events = Some(events);
            s.url = url
        }
        let info=s.rpc("initialize",json!({"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"Astering","version":"3.0"}})).await?;
        let version = info["protocolVersion"].as_str().ok_or(Failure::Malformed)?;
        if !matches!(
            version,
            "2025-11-25" | "2025-06-18" | "2025-03-26" | "2024-11-05"
        ) {
            return Err(Failure::Malformed);
        }
        s.protocol = version.into();
        let field = |key: &str| {
            info["serverInfo"][key]
                .as_str()
                .filter(|v| v.len() <= 1024)
                .map(|v| v.replace(s.endpoint.key.as_str(), "[redacted]"))
                .ok_or(Failure::Malformed)
        };
        s.name = field("name")?;
        s.version = field("version")?;
        let notify = json!({"jsonrpc":"2.0","method":"notifications/initialized"});
        s.post(notify).await?;
        Ok(s)
    }
    fn auth(&self, req: RequestBuilder) -> Result<RequestBuilder> {
        let mut req = authorize(req, "mcp", &self.endpoint.key)?
            .header("accept", "application/json, text/event-stream");
        if !self.protocol.is_empty() {
            req = req.header("MCP-Protocol-Version", self.protocol.as_str())
        }
        if let Some(session) = &self.session {
            req = req.header("MCP-Session-Id", session)
        }
        Ok(req)
    }
    async fn post(&self, v: Value) -> Result<Response> {
        self.endpoint.validate().await?;
        let r = self
            .auth(self.client.post(self.url.clone()))?
            .json(&v)
            .send()
            .await
            .map_err(|_| Failure::Transport)?;
        if !r.status().is_success() {
            return Err(Failure::Http(r.status().as_u16()));
        }
        Ok(r)
    }
    pub async fn rpc(&mut self, method: &str, params: Value) -> Result<Value> {
        self.next += 1;
        let id = self.next;
        let r = self
            .post(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
            .await?;
        if let Some(stream) = &mut self.events {
            return stream.reply(id).await;
        }
        if let Some(session) = r.headers().get("mcp-session-id") {
            if session.is_empty()
                || session.len() > 2048
                || !session.as_bytes().iter().all(|b| b.is_ascii_graphic())
            {
                return Err(Failure::Malformed);
            }
            if method == "initialize" {
                let mut header = session.clone();
                header.set_sensitive(true);
                self.session = Some(header)
            } else if self.session.as_ref() != Some(session) {
                return Err(Failure::Malformed);
            }
        }
        parse(id, r).await
    }
    pub async fn shutdown(&mut self) {
        if self.session.is_some()
            && self.endpoint.validate().await.is_ok()
            && let Ok(req) = self.auth(self.client.delete(self.url.clone()))
        {
            self.session = None;
            let _ = req.timeout(Duration::from_secs(2)).send().await;
        }
    }
}

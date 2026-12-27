//! Remote MCP client. Trust, credentials, tool discovery and grants are
//! account-owned in the host. A Peer is short-lived and scoped to one
//! prepare, execute or test. Nothing reconnects or replays tools/call.
mod private;
mod schema;
mod transport;
use crate::{Failure, Result};
use async_trait::async_trait;
pub use private::PrivateRoute;
use reqwest::Url;
pub use schema::validate;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use zeroize::Zeroizing;

const LIMIT: usize = 4 * 1024 * 1024;
#[async_trait]
pub trait Authorization: Send + Sync {
    async fn current(&self) -> bool;
}
pub struct Endpoint {
    private: Option<std::net::SocketAddr>,
    guard: Option<std::sync::Arc<dyn Authorization>>,
    url: Url,
    key: Zeroizing<String>,
    legacy: bool,
}
impl Endpoint {
    pub fn new(url: &str, key: String, legacy: bool) -> Result<Self> {
        let key = Zeroizing::new(key);
        let url = Url::parse(url).map_err(|_| Failure::Destination)?;
        if url.scheme() != "https"
            || url.host_str().is_none()
            || url.query().is_some()
            || url.fragment().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
            || key.trim().is_empty()
            || key.len() > 8192
            || key.contains(['\r', '\n'])
        {
            return Err(Failure::Invalid);
        }
        Ok(Self {
            url,
            key,
            legacy,
            guard: None,
            private: None,
        })
    }
    pub fn guarded(mut self, permission: impl Authorization + 'static) -> Self {
        self.guard = Some(std::sync::Arc::new(permission));
        self
    }
    async fn validate(&self) -> Result<()> {
        if let Some(policy) = &self.guard
            && !policy.current().await
        {
            return Err(Failure::Unavailable);
        }
        Ok(())
    }
    pub fn url(&self) -> &str {
        self.url.as_str()
    }
}

#[async_trait]
pub trait Peer: Send {
    fn info(&self) -> (&str, &str);
    async fn catalog(&mut self) -> Result<Vec<Value>>;
    async fn call(&mut self, name: &str, arguments: &Value) -> Result<Value>;
    async fn close(&mut self) {}
}

pub(crate) async fn open(endpoint: Endpoint) -> Result<Box<dyn Peer>> {
    let client = if let Some(address) = endpoint.private {
        // There is no public resolver fallback for a bound endpoint. The URL
        // still carries the original domain for TLS verification and SNI.
        endpoint.validate().await?;
        let domain = endpoint.url.domain().ok_or(Failure::Destination)?;
        crate::transport::builder()
            .https_only(true)
            .resolve(domain, address)
            .build()
            .map_err(|_| Failure::Transport)?
    } else {
        crate::transport::checked_client(&endpoint.url).await?
    };
    Ok(Box::new(transport::Session::new(endpoint, client).await?))
}
fn redact(value: &mut Value, key: &str) -> Result<()> {
    match value {
        Value::String(s) if s.contains(key) => *s = s.replace(key, "[redacted]"),
        Value::Object(o) => {
            if o.keys().any(|k| k.contains(key)) {
                return Err(Failure::Invalid);
            }
            for v in o.values_mut() {
                redact(v, key)?
            }
        }
        Value::Array(a) => {
            for v in a {
                redact(v, key)?
            }
        }
        Value::Number(n)
            if n.as_f64()
                .is_none_or(|v| v.abs() >= 9_007_199_254_740_992.0) =>
        {
            return Err(Failure::Invalid);
        }
        _ => (),
    }
    Ok(())
}
#[async_trait]
impl Peer for transport::Session {
    fn info(&self) -> (&str, &str) {
        (&self.name, &self.version)
    }
    async fn catalog(&mut self) -> Result<Vec<Value>> {
        let mut tools = vec![];
        let mut params = json!({});
        let mut seen = BTreeSet::new();
        let mut bytes = 0;
        for _ in 0..20 {
            let page = self.rpc("tools/list", params).await?;
            for tool in page["tools"].as_array().ok_or(Failure::Invalid)? {
                let name = tool["name"].as_str().ok_or(Failure::Invalid)?;
                if name.contains(self.endpoint.key.as_str())
                    || name.is_empty()
                    || name.len() > 128
                    || !name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
                    || tools.len() >= 100
                    || !seen.insert(name.to_owned())
                {
                    return Err(Failure::Invalid);
                }
                let mut tool = json!({"name":name,"inputSchema":tool["inputSchema"],"outputSchema":tool["outputSchema"],"description":tool["description"].as_str().unwrap_or_default()});
                redact(&mut tool, &self.endpoint.key)?;
                bytes += tool.to_string().len();
                if bytes > LIMIT
                    || tool["description"].as_str().unwrap_or_default().len() > 16000
                    || tool["inputSchema"]["type"] != "object"
                    || tool["inputSchema"].to_string().len() > 65536
                {
                    return Err(Failure::Oversize);
                }
                tools.push(tool)
            }
            let cursor = match &page["nextCursor"] {
                Value::Null => return Ok(tools),
                Value::String(cursor) if cursor.is_empty() => return Ok(tools),
                Value::String(cursor) if cursor.len() <= 4096 => cursor,
                _ => return Err(Failure::Invalid),
            };
            if !seen.insert(format!("cursor:{cursor}")) {
                return Err(Failure::Invalid);
            }
            params = json!({"cursor":cursor});
        }
        Err(Failure::Oversize)
    }
    async fn call(&mut self, name: &str, arguments: &Value) -> Result<Value> {
        let data = self
            .rpc("tools/call", json!({"name":name,"arguments":arguments}))
            .await?;
        let mut content = if data["structuredContent"].is_null() {
            let texts: Vec<_> = data["content"]
                .as_array()
                .ok_or(Failure::Invalid)?
                .iter()
                .map(|v| {
                    if v["type"] == "text" && v["text"].is_string() {
                        json!({"type":"text","text":v["text"]})
                    } else {
                        json!({"type":"unsupported_non_text"})
                    }
                })
                .collect();
            Value::Array(texts)
        } else {
            data["structuredContent"].clone()
        };
        redact(&mut content, &self.endpoint.key)?;
        if content.to_string().len() > LIMIT {
            return Err(Failure::Oversize);
        }
        if !data["isError"].is_null() && !data["isError"].is_boolean() {
            return Err(Failure::Invalid);
        }
        Ok(
            json!({"source":"external_mcp","untrusted":true,"success":data["isError"]!=true,"result":content}),
        )
    }
    async fn close(&mut self) {
        self.shutdown().await
    }
}

#[cfg(test)]
mod tests;

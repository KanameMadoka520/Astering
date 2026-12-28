//! Draft model discovery. One validated origin, one pinned DNS result per
//! request, no upstream-provided links or redirects, bounded page and byte count.
use crate::{Failure, Result, transport};
use reqwest::{Client, Url};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use zeroize::Zeroizing;

pub async fn list_models(base: &str, protocol: &str, key: String) -> Result<Value> {
    routed(base, protocol, key, None).await
}

pub(crate) async fn routed(
    base: &str,
    protocol: &str,
    key: String,
    route: Option<crate::trusted_models::ModelRoute<'_>>,
) -> Result<Value> {
    let key = Zeroizing::new(key);
    let mut url = Url::parse(base).map_err(|_| Failure::Destination)?;
    if url.scheme() != "https"
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(Failure::Destination);
    }
    let deepseek = protocol == "anthropic"
        && url.host_str() == Some("api.deepseek.com")
        && url.port().is_none();
    url.set_path(&if deepseek {
        "/models".to_owned()
    } else {
        format!("{}/models", url.path().trim_end_matches('/'))
    });
    let pinned = route
        .map(|binding| binding.client(&url, protocol, true))
        .transpose()?
        .flatten();
    let client = match pinned {
        Some(client) => client,
        None => transport::checked_client(&url).await?,
    };
    page(
        &client,
        url,
        if deepseek { "openai-chat" } else { protocol },
        &key,
    )
    .await
}

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn positive(v: &Value, alternate: &Value) -> u64 {
    let n = v.as_i64().unwrap_or_default();
    let n = if n == 0 {
        alternate.as_i64().unwrap_or_default()
    } else {
        n
    };
    n.clamp(0, 9_007_199_254_740_991) as u64
}
fn parse_entry(m: &Value, gemini: bool) -> Option<(String, Value)> {
    let (id, name, context, output) = if gemini {
        let full = text(m, "name");
        (
            full.strip_prefix("models/").unwrap_or(full),
            text(m, "displayName"),
            positive(&m["inputTokenLimit"], &Value::Null),
            positive(&m["outputTokenLimit"], &Value::Null),
        )
    } else {
        (
            text(m, "id"),
            text(m, "name"),
            positive(&m["context_window"], &m["context_length"]),
            positive(
                &m["max_output_tokens"],
                &m["top_provider"]["max_completion_tokens"],
            ),
        )
    };
    if id.trim().is_empty()
        || id.len() > 1024
        || name.len() > 2048
        || id.contains(char::is_control)
        || name.contains(char::is_control)
    {
        return None;
    }
    let list = m["input_modalities"]
        .as_array()
        .filter(|v| !v.is_empty())
        .or_else(|| m["architecture"]["input_modalities"].as_array());
    let accepted: Vec<_> = ["text", "image"]
        .into_iter()
        .filter(|t| list.is_some_and(|v| v.iter().any(|k| k == t)))
        .collect();
    Some((
        id.into(),
        json!({"id":id,"name":name,"context_window":context,"max_output_tokens":output,"input_types":accepted}),
    ))
}
async fn page(client: &Client, endpoint: Url, protocol: &str, secret: &str) -> Result<Value> {
    let mut cursor = String::new();
    let mut cursors = BTreeSet::new();
    let mut choices = BTreeMap::new();
    let mut remaining = 4 * 1024 * 1024usize;
    let mut truncated = false;
    for page in 0..10 {
        let mut url = endpoint.clone();
        let fields = match protocol {
            "anthropic" => Some(("limit", "after_id")),
            "gemini" => Some(("pageSize", "pageToken")),
            _ => None,
        };
        if let Some((limit, after)) = fields {
            let mut query = url.query_pairs_mut();
            query.append_pair(limit, "100");
            if !cursor.is_empty() {
                query.append_pair(after, &cursor);
            }
        }
        let mut response = transport::authorize(client.get(url), protocol, secret)?
            .send()
            .await
            .map_err(|_| Failure::Transport)?;
        if !response.status().is_success() {
            return Err(Failure::Http(response.status().as_u16()));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| Failure::Interrupted)? {
            remaining = remaining
                .checked_sub(chunk.len())
                .ok_or(Failure::Oversize)?;
            bytes.extend_from_slice(&chunk);
        }
        let body: Value = serde_json::from_slice(&bytes).map_err(|_| Failure::Malformed)?;
        if !body["data"].is_array() && !body["models"].is_array() {
            return Err(Failure::Malformed);
        }
        for name in ["data", "models"] {
            for model in body[name].as_array().into_iter().flatten() {
                if let Some((id, row)) = parse_entry(model, name == "models") {
                    if !secret.is_empty()
                        && (id.contains(secret) || text(&row, "name").contains(secret))
                    {
                        return Err(Failure::Malformed);
                    }
                    choices.insert(id, row);
                    if choices.len() > 10000 {
                        return Err(Failure::Oversize);
                    }
                }
            }
        }
        cursor = if body["has_more"] == true {
            text(&body, "last_id")
        } else {
            text(&body, "nextPageToken")
        }
        .into();
        if cursor.is_empty() {
            break;
        }
        if fields.is_none() || page == 9 || cursor.len() > 4096 || !cursors.insert(cursor.clone()) {
            truncated = true;
            break;
        }
    }
    let models: Vec<_> = choices.keys().collect();
    let details: Vec<_> = choices.values().collect();
    Ok(
        json!({"endpoint":endpoint.as_str(),"models":models,"details":details,"truncated":truncated}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Json, Router,
        http::{HeaderMap, StatusCode, Uri},
        routing::get,
    };
    #[tokio::test]
    async fn local_catalog() {
        async fn response(uri: Uri, headers: HeaderMap) -> Json<Value> {
            let value = match uri.path() {
                "/a" => {
                    assert_eq!(headers["x-api-key"], "fixture-secret");
                    assert_eq!(headers["anthropic-version"], "2023-06-01");
                    match uri.query().unwrap() {
                        "limit=100" => {
                            json!({"data":[{"id":"z","context_length":4096,"architecture":{"input_modalities":["video","image","text"]}}],"has_more":true,"last_id":"a&b"})
                        }
                        "limit=100&after_id=a%26b" => {
                            json!({"data":[{"id":"a","top_provider":{"max_completion_tokens":100}}],"has_more":true,"last_id":"a&b"})
                        }
                        _ => unreachable!(),
                    }
                }
                "/g" => {
                    assert_eq!(headers["x-goog-api-key"], "fixture-secret");
                    assert_eq!(uri.query(), Some("pageSize=100"));
                    json!({"models":[{"name":"models/pro","displayName":"Pro","inputTokenLimit":100}]})
                }
                "/bad" => json!({"data":[{"id":"echo:fixture-secret"}]}),
                _ => {
                    assert_eq!(headers["authorization"], "Bearer fixture-secret");
                    json!({"data":[{"id":"short","name":"Small"}]})
                }
            };
            Json(value)
        }
        let tcp = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", tcp.local_addr().unwrap());
        let app = Router::new()
            .route("/fail", get(|| async { StatusCode::FORBIDDEN }))
            .fallback(response);
        let task = tokio::spawn(async move { axum::serve(tcp, app).await.unwrap() });
        let client = Client::builder().no_proxy().build().unwrap();
        let run = |path: &str, p: &'static str| {
            page(
                &client,
                Url::parse(&format!("{base}/{path}")).unwrap(),
                p,
                "fixture-secret",
            )
        };
        let a = run("a", "anthropic").await.unwrap();
        assert_eq!(a["models"], json!(["a", "z"]));
        assert_eq!(a["truncated"], true);
        assert_eq!(a["details"][1]["input_types"], json!(["text", "image"]));
        assert_eq!(a["details"][0]["max_output_tokens"], 100);
        assert_eq!(run("g", "gemini").await.unwrap()["models"][0], "pro");
        assert_eq!(run("o", "openai-chat").await.unwrap()["models"][0], "short");
        assert_eq!(
            run("fail", "openai-responses").await,
            Err(Failure::Http(403))
        );
        assert_eq!(run("bad", "openai-chat").await, Err(Failure::Malformed));
        task.abort();
    }
}

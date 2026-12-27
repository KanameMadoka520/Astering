//! .81 AutoPatch wire formats. Each handler applies the document to its own
//! editable projection *after* loading and authorizing the row in a transaction.
//! Never forward the original headers or make a second HTTP request.
use axum::{
    Json,
    response::{IntoResponse, Response},
};
use axum::{
    body::Bytes,
    extract::{FromRequest, Request},
    http::{StatusCode, header},
};
use serde_json::{Map, Value};

type Result<T> = std::result::Result<T, Rejection>;

#[derive(Debug)]
pub struct Rejection(pub StatusCode);
impl Rejection {
    fn invalid() -> Self {
        Self(StatusCode::UNPROCESSABLE_ENTITY)
    }
}
impl IntoResponse for Rejection {
    fn into_response(self) -> Response {
        let status = self.0;
        (status,[(header::CONTENT_TYPE,"application/problem+json")],
         Json(serde_json::json!({"status":status.as_u16(),"title":status.canonical_reason().unwrap_or("Error"),"detail":"Invalid partial update."}))).into_response()
    }
}
pub struct Document<const LIMIT: usize = MAX_EDITS>(pub Value);

pub const MAX_EDITS: usize = 64;

impl<S: Send + Sync, const LIMIT: usize> FromRequest<S> for Document<LIMIT> {
    type Rejection = Rejection;
    async fn from_request(req: Request, state: &S) -> Result<Self> {
        let media = req
            .headers()
            .get(header::CONTENT_TYPE)
            .map(|s| s.to_str().map_err(|_| Rejection::invalid()))
            .transpose()?
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        let data = Bytes::from_request(req, state)
            .await
            .map_err(|err| Rejection(err.status()))?;
        decode(&media, &data, LIMIT.min(128)).map(Self)
    }
}

fn decode(media: &str, data: &[u8], limit: usize) -> Result<Value> {
    let doc: Value = match media {
        "application/merge-patch+shorthand" => {
            shorthand(std::str::from_utf8(data).map_err(|_| Rejection::invalid())?)?
        }
        ""
        | "application/json"
        | "application/json-patch+json"
        | "application/merge-patch+json" => {
            serde_json::from_slice(data).map_err(|_| Rejection::invalid())?
        }
        _ => {
            return Err(Rejection(StatusCode::UNSUPPORTED_MEDIA_TYPE));
        }
    };
    match &doc {
        // Keep accepting arrays sent as application/json by existing clients.
        Value::Array(a) if media != "application/merge-patch+json" && a.len() <= limit => {
            for item in a {
                if !item["path"].is_string() {
                    return Err(Rejection::invalid());
                }
                match item["op"].as_str() {
                    Some("add" | "test" | "replace") if item.get("value").is_some() => {}
                    Some("copy" | "move") if item["from"].is_string() => {}
                    Some("remove") => {}
                    _ => return Err(Rejection::invalid()),
                }
            }
        }
        Value::Object(o) if media != "application/json-patch+json" && o.len() <= limit => {}
        _ => return Err(Rejection::invalid()),
    }
    Ok(doc)
}

// Flat shorthand: bare UTF-8 words, JSON-quoted strings (including commas,
// escapes or numeric strings), numbers and booleans. Never interpret keys
// as paths here. Refuse ambiguous syntax rather than writing a partial edit.
fn shorthand(raw: &str) -> Result<Value> {
    if let Ok(doc @ Value::Object(_)) = serde_json::from_str(raw) {
        return Ok(doc);
    }
    let input = raw
        .trim()
        .strip_prefix('{')
        .and_then(|s| s.strip_suffix('}'))
        .ok_or_else(Rejection::invalid)?;
    let mut result = Map::new();
    let mut rest = input.trim_start();
    while !rest.is_empty() {
        let (key, tail) = rest.split_once(':').ok_or_else(Rejection::invalid)?;
        let key = key.trim();
        if key.is_empty()
            || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
            || result.len() >= MAX_EDITS
        {
            return Err(Rejection::invalid());
        }
        let tail = tail.trim_start();
        let value = if tail.starts_with('"') {
            let mut stream = serde_json::Deserializer::from_str(tail).into_iter::<String>();
            let s = stream
                .next()
                .and_then(|i| i.ok())
                .ok_or_else(Rejection::invalid)?;
            rest = tail[stream.byte_offset()..].trim_start();
            Value::String(s)
        } else {
            let end = tail.find(',').unwrap_or(tail.len());
            let token = tail[..end].trim();
            if token.is_empty() || token.contains(['[', ']', '{', '}', '"', '\\']) {
                return Err(Rejection::invalid());
            }
            rest = &tail[end..];
            serde_json::from_str(token).unwrap_or_else(|_| Value::String(token.to_owned()))
        };
        if result.insert(key.to_string(), value).is_some() {
            return Err(Rejection::invalid());
        }
        if rest.is_empty() {
            break;
        }
        rest = rest
            .strip_prefix(',')
            .ok_or_else(Rejection::invalid)?
            .trim_start();
        if rest.is_empty() {
            return Err(Rejection::invalid());
        }
    }
    Ok(Value::Object(result))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn typed_shorthand_and_validation() {
        let parse = |media: &str, bytes: &[u8]| decode(media, bytes, MAX_EDITS);
        let media = "application/merge-patch+shorthand";
        assert_eq!(
            parse(
                media,
                r#"{title: "北海, 岛屿", revision: 3, enabled: true, description: 本期计划}"#
                    .as_bytes()
            )
            .unwrap(),
            json!({"title":"北海, 岛屿","revision":3,"enabled":true,"description":"本期计划"})
        );
        for bad in [
            "title:no braces",
            "{a:1,a:2}",
            "{a:1,}",
            "{t: \"x\"extra}",
            "{items[]: 1}",
            "{task.title: x}",
        ] {
            assert!(parse(media, bad.as_bytes()).is_err())
        }
        assert!(parse("application/json-patch+json", br#"{"title":"x"}"#).is_err());
        assert!(parse("application/merge-patch+json", b"[]").is_err());
        assert!(parse("application/json", br#"[{"op":"replace","path":"/name"}]"#).is_err());
        assert!(parse("text/plain", b"{}").is_err());
        let long = vec![json!({"op":"remove","path":"/x"}); 65];
        assert!(parse("application/json", &serde_json::to_vec(&long).unwrap()).is_err());
        assert!(decode("application/json", &serde_json::to_vec(&long).unwrap(), 128).is_ok())
    }
}

/// Apply a bounded sequence to a private, already filtered settings document.
/// The caller publishes only the returned value. Check both ends of a
/// move/copy before evaluation, including reads from a test operation.
pub fn apply_settings(
    mut fields: Value,
    edits: Value,
    max_bytes: usize,
    allow: impl Fn(&str) -> bool,
) -> Result<Value> {
    let list = edits
        .as_array()
        .filter(|l| l.len() <= 128)
        .ok_or_else(Rejection::invalid)?;
    for item in list {
        let checked = |name: &str| -> Result<()> {
            let path = item[name].as_str().ok_or_else(Rejection::invalid)?;
            if !path.starts_with('/')
                || path.len() > 2048
                || path.matches('/').count() > 48
                || !allow(path)
            {
                return Err(Rejection::invalid());
            }
            Ok(())
        };
        checked("path")?;
        if matches!(item["op"].as_str(), Some("move" | "copy")) {
            checked("from")?
        }
    }
    let changes =
        serde_json::from_value::<json_patch::Patch>(edits).map_err(|_| Rejection::invalid())?;
    for op in changes.0 {
        json_patch::patch_unsafe(&mut fields, &[op]).map_err(|_| Rejection::invalid())?;
        // A copy may otherwise double the persisted document on each step.
        // Test recursion depth before serializing attacker-selected structures.
        if !bounded(&fields, 96)
            || serde_json::to_vec(&fields)
                .map_err(|_| Rejection::invalid())?
                .len()
                > max_bytes
        {
            return Err(Rejection::invalid());
        }
    }
    Ok(fields)
}

fn bounded(value: &Value, remaining: u32) -> bool {
    if remaining == 0 {
        return false;
    }
    match value {
        Value::Array(a) => a.iter().all(|v| bounded(v, remaining - 1)),
        Value::Object(o) => o.values().all(|v| bounded(v, remaining - 1)),
        _ => true,
    }
}

#[cfg(test)]
mod settings_tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn both_ends_protected_and_size_enforced() {
        let small = json!({"ok":{"text":"1234567890"},"locked":true});
        let allowed = |s: &str| s.starts_with("/ok/");
        for edit in [
            json!({"op":"test","path":"/locked","value":true}),
            json!({"op":"copy","from":"/locked","path":"/ok/b"}),
            json!({"op":"move","from":"/ok/text","path":"/locked"}),
            json!({"op":"copy","from":"","path":"/ok/b"}),
        ] {
            assert!(apply_settings(small.clone(), json!([edit]), 512, allowed).is_err())
        }
        let edit = json!([{"op":"copy","from":"/ok/text","path":"/ok/b"}]);
        assert!(apply_settings(small.clone(), edit.clone(), 50, allowed).is_err());
        assert_eq!(
            apply_settings(small, edit, 512, allowed).unwrap()["ok"]["b"],
            "1234567890"
        )
    }
}

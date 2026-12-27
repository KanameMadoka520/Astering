//! .81 AutoPatch wire formats. Each handler applies the document to its own
//! editable projection *after* loading and authorizing the row in a transaction.
//! Never forward the original headers or make a second HTTP request.
use crate::{Problem, Result, mutations::Op};
use axum::{
    body::Bytes,
    extract::{FromRequest, Request},
    http::{StatusCode, header},
};
use serde_json::{Map, Value};

pub(crate) struct Document(pub Value);
pub(crate) struct Edits(pub Vec<Op>);
const MAX_EDITS: usize = 64;

impl<S: Send + Sync> FromRequest<S> for Document {
    type Rejection = Problem;
    async fn from_request(req: Request, state: &S) -> Result<Self> {
        let media = req
            .headers()
            .get(header::CONTENT_TYPE)
            .map(|s| s.to_str().map_err(|_| Problem::invalid()))
            .transpose()?
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        let data = Bytes::from_request(req, state)
            .await
            .map_err(|err| Problem::Request(err.status(), 0, "Cannot read patch data"))?;
        parse(&media, &data).map(Self)
    }
}

fn parse(media: &str, data: &[u8]) -> Result<Value> {
    let doc: Value = match media {
        "application/merge-patch+shorthand" => {
            shorthand(std::str::from_utf8(data).map_err(|_| Problem::invalid())?)?
        }
        ""
        | "application/json"
        | "application/json-patch+json"
        | "application/merge-patch+json" => {
            serde_json::from_slice(data).map_err(|_| Problem::invalid())?
        }
        _ => {
            return Err(Problem::Request(
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                0,
                "Unsupported patch format",
            ));
        }
    };
    match &doc {
        // Keep accepting arrays sent as application/json by existing clients.
        Value::Array(a) if media != "application/merge-patch+json" && a.len() <= MAX_EDITS => {
            for item in a {
                if !item["path"].is_string() {
                    return Err(Problem::invalid());
                }
                match item["op"].as_str() {
                    Some("add" | "test" | "replace") if item.get("value").is_some() => {}
                    Some("copy" | "move") if item["from"].is_string() => {}
                    Some("remove") => {}
                    _ => return Err(Problem::invalid()),
                }
            }
        }
        Value::Object(o) if media != "application/json-patch+json" && o.len() <= MAX_EDITS => {}
        _ => return Err(Problem::invalid()),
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
        .ok_or_else(Problem::invalid)?;
    let mut result = Map::new();
    let mut rest = input.trim_start();
    while !rest.is_empty() {
        let (key, tail) = rest.split_once(':').ok_or_else(Problem::invalid)?;
        let key = key.trim();
        if key.is_empty()
            || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
            || result.len() >= MAX_EDITS
        {
            return Err(Problem::invalid());
        }
        let tail = tail.trim_start();
        let value = if tail.starts_with('"') {
            let mut stream = serde_json::Deserializer::from_str(tail).into_iter::<String>();
            let s = stream
                .next()
                .and_then(|i| i.ok())
                .ok_or_else(Problem::invalid)?;
            rest = tail[stream.byte_offset()..].trim_start();
            Value::String(s)
        } else {
            let end = tail.find(',').unwrap_or(tail.len());
            let token = tail[..end].trim();
            if token.is_empty() || token.contains(['[', ']', '{', '}', '"', '\\']) {
                return Err(Problem::invalid());
            }
            rest = &tail[end..];
            serde_json::from_str(token).unwrap_or_else(|_| Value::String(token.to_owned()))
        };
        if result.insert(key.to_string(), value).is_some() {
            return Err(Problem::invalid());
        }
        if rest.is_empty() {
            break;
        }
        rest = rest
            .strip_prefix(',')
            .ok_or_else(Problem::invalid)?
            .trim_start();
        if rest.is_empty() {
            return Err(Problem::invalid());
        }
    }
    Ok(Value::Object(result))
}

impl<S: Send + Sync> FromRequest<S> for Edits {
    type Rejection = Problem;
    async fn from_request(req: Request, state: &S) -> Result<Self> {
        let Document(value) = Document::from_request(req, state).await?;
        match value {
            Value::Object(o) => o
                .into_iter()
                .map(|(key, value)| {
                    // An object member is a literal key, never a JSON pointer.
                    if key.is_empty() || key.contains(['/', '~']) {
                        return Err(Problem::invalid());
                    }
                    Ok(Op {
                        op: "replace".into(),
                        path: format!("/{key}"),
                        value,
                    })
                })
                .collect::<Result<_>>()
                .map(Self),
            _ => serde_json::from_value(value)
                .map(Self)
                .map_err(|_| Problem::invalid()),
        }
    }
}

fn key(path: &Value) -> Result<&str> {
    path.as_str()
        .and_then(|p| p.strip_prefix('/'))
        .filter(|p| !p.is_empty() && !p.contains(['/', '~']))
        .ok_or_else(Problem::invalid)
}

/// The initial object is both the current state and the complete writable
/// allow-list. A copy can only read a scalar in that same projection.
pub(crate) fn scalar(fields: Value, doc: Value) -> Result<Value> {
    let mut next = fields.clone();
    if let Value::Object(changes) = &doc {
        if changes
            .iter()
            .any(|(k, v)| fields.get(k).is_none() || v.is_array() || v.is_object())
        {
            return Err(Problem::invalid());
        }
        json_patch::merge(&mut next, &doc);
    } else {
        let ops = doc
            .as_array()
            .filter(|a| a.len() <= MAX_EDITS)
            .ok_or_else(Problem::invalid)?;
        for item in ops {
            let name = key(&item["path"])?;
            if fields.get(name).is_none() {
                return Err(Problem::invalid());
            }
            let map = next.as_object_mut().ok_or_else(Problem::invalid)?;
            let op = item["op"].as_str().ok_or_else(Problem::invalid)?;
            let value = match op {
                "test" if map.get(name) == item.get("value") && map.contains_key(name) => continue,
                "test" => return Err(Problem::conflict()),
                "remove" => {
                    map.remove(name).ok_or_else(Problem::invalid)?;
                    continue;
                }
                "move" | "copy" => {
                    let from = key(&item["from"])?;
                    if op == "move" {
                        map.remove(from)
                    } else {
                        map.get(from).cloned()
                    }
                    .ok_or_else(Problem::invalid)?
                }
                "replace" if !map.contains_key(name) => return Err(Problem::invalid()),
                "add" | "replace" => item.get("value").ok_or_else(Problem::invalid)?.clone(),
                _ => return Err(Problem::invalid()),
            };
            if value.is_object() || value.is_array() {
                return Err(Problem::invalid());
            }
            map.insert(name.into(), value);
        }
    }
    if fields == next {
        return Err(Problem::unchanged());
    }
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn typed_shorthand_and_validation() {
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
        assert!(parse("application/json", &serde_json::to_vec(&long).unwrap()).is_err())
    }

    #[test]
    fn source_and_destination_stay_in_projection() {
        let input = json!({"title":"a","description":"b","enabled":false});
        let moved=scalar(input.clone(),json!([{"op":"copy","from":"/title","path":"/description"},{"op":"move","from":"/title","path":"/enabled"}])).unwrap();
        assert_eq!(moved, json!({"description":"a","enabled":"a"}));
        for patch in [
            json!({"id":10}),
            json!({"title":{"id":10}}),
            json!([{"op":"move","from":"/title","path":"/owner"}]),
            json!([{"op":"copy","from":"/owner","path":"/title"}]),
            json!([{"op":"copy","from":"","path":"/title"}]),
            json!([{"op":"add","path":"/title/child","value":10}]),
            json!([{"op":"remove","path":"/title"},{"op":"replace","path":"/title","value":"x"}]),
        ] {
            assert!(scalar(input.clone(), patch).is_err())
        }
        assert!(matches!(
            scalar(input.clone(), json!({"title":"a"})),
            Err(Problem::Request(StatusCode::NOT_MODIFIED, ..))
        ));
        assert!(
            scalar(input, json!({"title":null}))
                .unwrap()
                .get("title")
                .is_none()
        )
    }
}

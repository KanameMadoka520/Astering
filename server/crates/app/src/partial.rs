//! Keep field selection in the domain, never mutate an unfiltered record.
use crate::{Problem, Result, mutations::Op};
pub(crate) use astering_partial::Document;
use astering_partial::MAX_EDITS;
use axum::extract::{FromRequest, Request};
use serde_json::Value;
pub(crate) struct Edits(pub Vec<Op>);

impl FromRequest<crate::Application> for Edits {
    type Rejection = Problem;
    async fn from_request(req: Request, state: &crate::Application) -> Result<Self> {
        let explicit = req
            .headers()
            .get(axum::http::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next())
            .is_some_and(|media| {
                media
                    .trim()
                    .eq_ignore_ascii_case("application/json-patch+json")
            });
        let crate::markup::Patch(value) = crate::markup::Patch::from_request(req, state).await?;
        Self::decode(value, explicit)
    }
}

impl Edits {
    fn decode(value: Value, explicit: bool) -> Result<Self> {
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
            // Old JSON-only clients may send an array of typed values. Do
            // not expand that compatibility format to silently clear fields.
            // RFC 6902 requests and merge objects can explicitly reset them.
            Value::Array(ref ops)
                if !explicit
                    && ops.iter().any(|op| {
                        matches!(op["op"].as_str(), Some("add" | "replace"))
                            && op["value"].is_null()
                    }) =>
            {
                Err(Problem::invalid())
            }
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
    use axum::http::StatusCode;
    use serde_json::json;
    #[test]
    fn short_array_cannot_clear_recurrence_by_accident() {
        let clear = json!([{"op":"replace","path":"/repeat_after","value":null}]);
        assert!(Edits::decode(clear.clone(), false).is_err());
        assert!(Edits::decode(clear, true).is_ok());
        assert!(Edits::decode(json!({"repeat_after":null}), false).is_ok());
        assert!(
            Edits::decode(
                json!([{"op":"test","path":"/due_date","value":null}]),
                false
            )
            .is_ok()
        );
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

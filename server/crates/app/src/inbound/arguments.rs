use super::Operation;
use axum::{
    body::Body,
    http::{HeaderMap, Request, header},
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

type Answer<T> = Result<T, &'static str>;

pub(super) fn validate(schema: &Value, value: &Value) -> Answer<()> {
    if let Some(kinds) = schema.get("type") {
        let matches = |kind: &Value| match kind.as_str() {
            Some("array") => value.is_array(),
            Some("object") => value.is_object(),
            Some("boolean") => value.is_boolean(),
            Some("string") => value.is_string(),
            Some("number") => value.is_number(),
            Some("integer") => value.is_i64() || value.is_u64(),
            Some("null") => value.is_null(),
            _ => false,
        };
        if !kinds
            .as_array()
            .map(|options| options.iter().any(matches))
            .unwrap_or_else(|| matches(kinds))
        {
            return Err("Invalid argument type");
        }
    }
    if let Some(choices) = schema["enum"].as_array()
        && !choices.contains(value)
    {
        return Err("Unsupported argument value");
    }
    if let Some(map) = value.as_object() {
        for name in schema["required"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            if !map.contains_key(name) {
                return Err("Required argument is missing");
            }
        }
        for (k, v) in map {
            if let Some(rule) = schema["properties"].get(k) {
                validate(rule, v)?
            } else if schema["additionalProperties"] == false {
                return Err("Unknown argument");
            }
        }
    }
    if let Some(items) = value.as_array() {
        if items.len() > 10_000 || items.len() < (schema["minItems"].as_u64().unwrap_or(0) as usize)
        {
            return Err("Invalid argument count");
        }
        if let Some(rule) = schema.get("items") {
            for item in items {
                validate(rule, item)?
            }
        }
    }
    Ok(())
}

#[derive(Default)]
pub(super) struct Fields(BTreeMap<String, Option<Fields>>);
impl Fields {
    fn parse(value: &Value) -> Answer<Self> {
        let mut tree = Self::default();
        for path in value.as_array().ok_or("Expected field names")? {
            let path = path.as_str().ok_or("Invalid field path")?;
            if path.len() > 256 || path.split('.').count() > 16 {
                return Err("Field path too deep");
            }
            let mut here = &mut tree;
            let mut parts = path.split('.').peekable();
            while let Some(part) = parts.next() {
                if part.is_empty() {
                    return Err("Invalid field path");
                }
                let target = here
                    .0
                    .entry(part.into())
                    .or_insert_with(|| Some(Self::default()));
                if parts.peek().is_none() {
                    *target = None;
                    break;
                }
                let Some(next) = target else { break };
                here = next;
            }
        }
        Ok(tree)
    }
    fn apply(&self, data: &mut Value) {
        match data {
            Value::Array(values) => {
                for v in values {
                    self.apply(v)
                }
            }
            Value::Object(map) => map.retain(|name, v| match self.0.get(name) {
                Some(Some(sub)) => {
                    sub.apply(v);
                    true
                }
                Some(None) => true,
                None => false,
            }),
            _ => {}
        }
    }
    pub(super) fn apply_response(&self, v: &mut Value) {
        if v.get("total_pages").is_some() && v["items"].is_array() {
            self.apply(&mut v["items"])
        } else {
            self.apply(v)
        }
    }
}

fn scalar(v: &Value) -> Answer<String> {
    match v {
        Value::String(s) => Ok(s.clone()),
        Value::Number(_) | Value::Bool(_) => Ok(v.to_string()),
        _ => Err("Expected scalar argument"),
    }
}

pub(super) fn prepare(
    op: &Operation,
    args: &Value,
    headers: &HeaderMap,
) -> Answer<(Request<Body>, Option<Fields>)> {
    validate(&op.schema, args)?;
    let args = args.as_object().ok_or("Expected arguments object")?;
    let mut path = format!("/api/v2{}", op.path);
    let mut body = json!({});
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    let mut fields = None;
    for (name, value) in args {
        if op.schema["properties"].get(name).is_none() {
            return Err("Unknown argument");
        }
        let placeholder = format!("{{{name}}}");
        if name == "fields" {
            fields = Some(Fields::parse(value)?);
        } else if path.contains(&placeholder) {
            let text = scalar(value)?;
            if text.is_empty()
                || text.len() > 512
                || matches!(text.as_str(), "." | "..")
                || text.contains(['/', '\\', '%', '?', '#'])
                || text.chars().any(char::is_control)
                || (name == "entitykind" && !matches!(text.as_str(), "tasks" | "comments"))
            {
                return Err("Invalid path argument");
            }
            path = path.replace(
                &placeholder,
                &percent_encoding::utf8_percent_encode(&text, percent_encoding::NON_ALPHANUMERIC)
                    .to_string(),
            );
        } else if let Some(explode) = op.query.get(name) {
            if let Some(values) = value.as_array() {
                let strings = values.iter().map(scalar).collect::<Answer<Vec<_>>>()?;
                if *explode {
                    for s in strings {
                        query.append_pair(name, &s);
                    }
                } else {
                    query.append_pair(name, &strings.join(","));
                }
            } else {
                query.append_pair(name, &scalar(value)?);
            }
        } else if op.body {
            body[name] = value.clone()
        } else {
            return Err("Unexpected body parameter");
        }
    }
    if path.contains(['{', '}']) {
        return Err("Missing path argument");
    }
    let query = query.finish();
    if !query.is_empty() {
        path.push('?');
        path.push_str(&query)
    }
    if path.len() > 16384 {
        return Err("Query too long");
    }
    let auth = headers
        .get(header::AUTHORIZATION)
        .ok_or("Missing authorization")?;
    let mut request = Request::builder()
        .method(op.method.as_str())
        .uri(path)
        .header(header::AUTHORIZATION, auth.clone())
        .header(header::ACCEPT, "application/json");
    let payload = if op.body {
        // .81 exposes partial updates as flat arguments. Convert just the
        // supplied top-level properties to our JSON Patch contract.
        let ct = if op.method == "PATCH" {
            let Value::Object(map) = body else {
                return Err("Invalid patch");
            };
            let mut ops = Vec::with_capacity(map.len());
            for (field, v) in map {
                if field.contains(['/', '~']) {
                    return Err("Invalid field name");
                }
                ops.push(json!({"op":"replace","path":format!("/{field}"),"value":v}));
            }
            if ops.is_empty() {
                return Err("No changes requested");
            }
            body = Value::Array(ops);
            "application/json-patch+json"
        } else {
            "application/json"
        };
        request = request.header(header::CONTENT_TYPE, ct);
        Body::from(body.to_string())
    } else {
        Body::empty()
    };
    Ok((
        request
            .body(payload)
            .map_err(|_| "Invalid request parameters")?,
        fields,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn projections_retain_envelope_and_respect_ancestors() {
        let mut value = json!({"items":[{"id":7,"labels":[{"id":2,"title":"b"}],"owner":{"name":"x","id":9}}],"total_pages":1});
        let fields = Fields::parse(&json!([
            "id",
            "labels.title",
            "owner.id",
            "owner",
            "owner.name"
        ]))
        .unwrap();
        fields.apply_response(&mut value);
        assert_eq!(
            value,
            json!({"items":[{"id":7,"labels":[{"title":"b"}],"owner":{"name":"x","id":9}}],"total_pages":1})
        );
    }
    #[test]
    fn catalog_has_no_private_management_tools() {
        let ops = &super::super::CATALOG.operations;
        assert_eq!(ops.len(), 81);
        for op in ops {
            assert!(op.path.starts_with('/') && !op.path.contains(".."));
            // The one team role operation is a scoped project-management
            // action in .81. It must never resolve to system administration.
            if op.path.contains("/admin") {
                assert_eq!(op.path, "/teams/{team}/members/{user}/admin");
                assert_eq!(op.method, "POST");
                assert_eq!(op.group, "teams");
                assert_eq!(op.grant, "members_admin");
            }
            for denied in [
                "/tokens",
                "/mcp",
                "/webhooks",
                "/user/",
                "/login",
                "/shares",
            ] {
                assert!(!op.path.contains(denied), "unexpected route {}", op.path)
            }
        }
    }
}

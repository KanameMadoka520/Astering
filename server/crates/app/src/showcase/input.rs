//! .81 treats omitted scalar properties and explicit nulls as Go zero values.
//! Keep those input defaults out of the stored document decoder. In particular,
//! never infer additional available weekdays when migrating a published page.
use super::{Draft, INVALID, Problem, Result, Value, slug_valid};
use crate::object::NamedJson;
use axum::{
    extract::{FromRequest, Request},
    http::header,
    response::{IntoResponse, Response},
};
use serde_json::json;

pub(super) struct Form(pub Draft);

impl<S: Send + Sync> FromRequest<S> for Form {
    type Rejection = Response;

    async fn from_request(req: Request, state: &S) -> std::result::Result<Self, Response> {
        if !req.headers().contains_key(header::CONTENT_TYPE)
            && !req.headers().contains_key(header::TRANSFER_ENCODING)
            && req
                .headers()
                .get(header::CONTENT_LENGTH)
                .is_none_or(|v| v == "0")
        {
            return Err(INVALID.into_response());
        }
        let NamedJson(body) = NamedJson::<Value>::from_request(req, state)
            .await
            .map_err(IntoResponse::into_response)?;
        decode(body).map(Form).map_err(IntoResponse::into_response)
    }
}

fn decode(mut body: Value) -> Result<Draft> {
    let fields = body.as_object_mut().ok_or_else(Problem::invalid)?;
    fields.remove("$schema");
    for key in ["slug", "format", "days", "end_hour"] {
        if fields.get(key).is_none_or(Value::is_null) {
            return Err(INVALID);
        }
    }
    for (name, value) in [
        ("title", json!("")),
        ("intro", json!("")),
        ("content", json!("")),
        ("custom_layout", json!(false)),
        ("start_hour", json!(0)),
    ] {
        if fields.get(name).is_none_or(Value::is_null) {
            fields.insert(name.into(), value);
        }
    }
    if let Some(days) = fields.get("weekdays").and_then(Value::as_array) {
        if days.len() > 7 {
            return Err(Problem::invalid());
        }
        if days
            .iter()
            .any(|d| d.as_i64().is_some_and(|n| !(0..=6).contains(&n)))
        {
            return Err(INVALID);
        }
    }
    for (name, max) in [("projects", 20), ("tasks", 500)] {
        let Some(list) = fields.get_mut(name).and_then(Value::as_array_mut) else {
            continue;
        };
        if list.len() > max {
            return Err(Problem::invalid());
        }
        for item in list {
            let rule = item.as_object_mut().ok_or_else(Problem::invalid)?;
            if rule
                .get("id")
                .is_some_and(|id| id.as_i64().is_some_and(|v| v < 1))
            {
                return Err(Problem::invalid());
            }
            if rule.get("alias").is_none_or(Value::is_null) {
                rule.insert("alias".into(), json!(""));
            }
            if name == "projects" {
                if ["id", "mode"]
                    .iter()
                    .any(|k| rule.get(*k).is_none_or(Value::is_null))
                {
                    return Err(INVALID);
                }
            } else {
                // Inert .81 task overrides have ID 0 and never match a task.
                if rule.get("id").is_none_or(Value::is_null) {
                    rule.insert("id".into(), json!(0));
                }
                if rule.get("hidden").is_none_or(Value::is_null) {
                    rule.insert("hidden".into(), json!(false));
                }
            }
        }
    }
    let draft: Draft = serde_json::from_value(body).map_err(|_| Problem::invalid())?;
    if !slug_valid(&draft.slug)
        || !(1..=31).contains(&draft.days)
        || draft.start_hour > 23
        || !(1..=24).contains(&draft.end_hour)
        || !matches!(draft.format.as_str(), "markdown" | "html")
        || draft.content.chars().count() > 80_000
        || draft.title.chars().count() > 100
        || draft.intro.chars().count() > 500
        || draft
            .projects
            .iter()
            .flatten()
            .any(|p| p.alias.chars().count() > 100)
        || draft
            .tasks
            .iter()
            .flatten()
            .any(|t| t.alias.chars().count() > 200)
    {
        return Err(Problem::invalid());
    }
    Ok(draft)
}

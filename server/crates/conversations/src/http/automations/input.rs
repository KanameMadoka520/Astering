//! The .81 automation endpoints use the normal page parameters, not the
//! conversation scope filter. Keep schema failures private and structured.
use super::*;
use axum::extract::FromRequest;

pub(super) struct AutomationPath<const N: usize>(pub [Uuid; N]);
impl<const N: usize> FromRequestParts<Api> for AutomationPath<N> {
    type Rejection = Response;
    async fn from_request_parts(
        parts: &mut Parts,
        api: &Api,
    ) -> std::result::Result<Self, Self::Rejection> {
        let Path(values) = Path::<Vec<String>>::from_request_parts(parts, api)
            .await
            .map_err(|_| api.invalid())?;
        if values.len() != N {
            return Err(api.invalid());
        }
        let mut ids = [Uuid::nil(); N];
        for (id, value) in ids.iter_mut().zip(values) {
            *id = Uuid::parse_str(&value).map_err(|_| api.invalid())?;
            // The UUID parser also accepts uppercase, compact and braced forms.
            // .81 looks up the original string and only stores canonical keys.
            if id.to_string() != value {
                return Err(Fault::Missing.reply(api));
            }
        }
        Ok(Self(ids))
    }
}

pub(super) struct PageQuery(pub ListQuery);
impl FromRequestParts<Api> for PageQuery {
    type Rejection = Response;
    async fn from_request_parts(
        parts: &mut Parts,
        api: &Api,
    ) -> std::result::Result<Self, Self::Rejection> {
        page(
            parts.uri.query().unwrap_or_default(),
            api.directory.0.max_page,
        )
        .map(Self)
        .ok_or_else(|| api.invalid())
    }
}

fn page(raw: &str, max: usize) -> Option<ListQuery> {
    let first = |key: &str| {
        url::form_urlencoded::parse(raw.as_bytes())
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
            .unwrap_or_default()
    };
    let positive = |key, default| {
        let v = first(key);
        if v.is_empty() {
            return Some(default);
        }
        v.parse::<i64>()
            .ok()
            .filter(|n| *n > 0)
            .and_then(|n| usize::try_from(n).ok())
    };
    Some(ListQuery {
        page: positive("page", 1)?,
        per_page: positive("per_page", max)?.min(max),
        q: first("q").into_owned(),
        ..Default::default()
    })
}

pub(super) struct Input<T>(pub T);
impl<T: serde::de::DeserializeOwned + Send> FromRequest<Api> for Input<T> {
    type Rejection = Response;
    async fn from_request(
        req: axum::extract::Request,
        api: &Api,
    ) -> std::result::Result<Self, Self::Rejection> {
        match NamedJson::<T>::from_request(req, api).await {
            Ok(NamedJson(input)) => Ok(Self(input)),
            Err(e) if e.status() == StatusCode::UNPROCESSABLE_ENTITY => Err(api.invalid()),
            Err(e) => Err(e.into_response()),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Revision {
    pub expected_revision: i64,
    #[serde(rename = "$schema", default)]
    _schema: Option<serde::de::IgnoredAny>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    pub request_id: String,
    #[serde(rename = "$schema", default)]
    _schema: Option<serde::de::IgnoredAny>,
}

pub(super) fn parse_body(mut value: Value, update: bool) -> Result<(Spec, Option<i64>)> {
    let obj = value.as_object_mut().ok_or(Fault::Invalid)?;
    obj.remove("$schema");
    if obj.get("max_runtime_seconds").is_some_and(Value::is_null) {
        obj.remove("max_runtime_seconds");
    }
    let explicit_runtime = obj.contains_key("max_runtime_seconds");
    let explicit_time = obj.get("schedule").and_then(|v| v.get("time")).is_some();
    let rev = if update {
        Some(
            obj.remove("expected_revision")
                .and_then(|v| v.as_i64())
                .filter(|n| *n > 0)
                .ok_or(Fault::Invalid)?,
        )
    } else {
        None
    };
    if obj.keys().any(|k| {
        !matches!(
            k.as_str(),
            "title"
                | "prompt"
                | "kind"
                | "enabled"
                | "timezone"
                | "schedule"
                | "options"
                | "max_runtime_seconds"
                | "notify_on_success"
                | "notify_on_failure"
        )
    }) {
        return Err(Fault::Invalid);
    }
    if !obj.get("schedule").is_some_and(Value::is_object)
        || obj
            .get("options")
            .is_some_and(|value| !value.is_null() && !super::super::named_options(value))
    {
        return Err(Fault::Invalid);
    }
    if let Some(fields) = obj.get("options").and_then(Value::as_object)
        && [
            "mode",
            "approval",
            "allow_delete",
            "project_id",
            "connection_id",
            "max_rounds",
            "max_operations",
            "timeout_seconds",
            "token_budget",
            "mcp_server_ids",
            "write_project_ids",
        ]
        .iter()
        .any(|k| !fields.contains_key(*k))
    {
        return Err(Fault::Invalid);
    }
    // Schema constraints are 422s. Cross-field policy and recurrence
    // semantics are checked separately by the model (400).
    let spec: Spec = serde_json::from_value(value).map_err(|_| Fault::Invalid)?;
    if !(1..=120).contains(&spec.title.chars().count())
        || !(1..=12000).contains(&spec.prompt.chars().count())
        || !(1..=80).contains(&spec.timezone.chars().count())
        || (explicit_runtime && !(60..=86400).contains(&spec.max_runtime_seconds))
        || !spec.schedule.valid_shape(explicit_time)
        || spec.options.as_ref().is_some_and(|o| {
            o.mcp_server_ids.len() > 20
                || o.write_project_ids.len() > 50
                || o.connection_id.chars().count() > 80
                || o.project_id < 0
                || !(1..=40).contains(&o.max_rounds)
                || !(1..=100).contains(&o.max_operations)
                || !(1..=600).contains(&o.timeout_seconds)
                || o.token_budget > 1_000_000
        })
    {
        return Err(Fault::Invalid);
    }
    Ok((spec, rev))
}
#[cfg(test)]
mod tests {
    use super::*;
    use astering_partial::object::Object;

    #[test]
    fn prohibit_implicit_runs_and_deletions_with_mixed_commands() {
        let command = r#"{"expected_revision":1,"request_id":"manual-0123"}"#;
        assert!(serde_json::from_str::<Object<Revision>>(command).is_err());
        assert!(serde_json::from_str::<Object<Request>>(command).is_err());
        assert!(
            serde_json::from_str::<Object<Revision>>(r#"{"expected_revision":1,"user_id":4}"#)
                .is_err()
        );
        assert!(
            serde_json::from_str::<Object<Request>>(r#"{"request_id":"manual-0123","owner":4}"#)
                .is_err()
        );
        assert!(
            serde_json::from_str::<Object<Request>>(
                r#"{"request_id":"manual-0123","$schema":"url"}"#
            )
            .is_ok()
        );
    }

    #[test]
    fn automation_page_matches_legacy_defaults_and_precedence() {
        let query = page("page=&page=3&per_page=3000&q=%E6%98%9F+A&scope=unknown", 50).unwrap();
        assert_eq!(
            (query.page, query.per_page, query.q.as_str()),
            (1, 50, "星 A")
        );
        assert_eq!(page("page=2&per_page=", 50).unwrap().offset(), 50);
        for bad in [
            "page=0",
            "per_page=0",
            "page=abc",
            "page=-1",
            "per_page=13a",
        ] {
            assert!(page(bad, 50).is_none());
        }
    }

    #[test]
    fn explicit_zero_runtime_is_not_an_omitted_default() {
        let mut plan = json!({
            "title": "Sample", "prompt": "Local", "kind": "reminder", "enabled": false,
            "timezone": "UTC", "schedule": {"kind":"weekly","time":"05:15","weekdays":[1,4]},
            "notify_on_success": true, "notify_on_failure": true
        });
        for runtime in [json!(null), json!(60), json!(86400)] {
            plan["max_runtime_seconds"] = runtime;
            assert!(parse_body(plan.clone(), false).is_ok());
        }
        for runtime in [0, 59, 86401] {
            plan["max_runtime_seconds"] = json!(runtime);
            assert!(parse_body(plan.clone(), false).is_err());
        }
        plan["max_runtime_seconds"] = json!(60);
        for schedule in [
            json!({"kind":"weekly","time":"05:15","weekdays":[1,1]}),
            json!({"kind":"daily","time":"5:15"}),
            json!({"kind":"interval","time":"","interval_minutes":5}),
            json!({"kind":"interval","interval_minutes":525601}),
            json!({"kind":"yearly","day":32,"month":13,"time":"10:00"}),
        ] {
            plan["schedule"] = schedule;
            assert!(parse_body(plan.clone(), false).is_err());
        }
    }
}

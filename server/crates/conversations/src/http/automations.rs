//! Durable private schedules. Admission, execution and notification are
//! distinct steps; no database lock spans a call to a provider.
use super::{
    Api, Directory, Extension, ListQuery, NamedJson, Owner, Path, Principal, Query, Response,
    Router, State, StatusCode,
};
use crate::{Error, Files};
use axum::{
    extract::{DefaultBodyLimit, FromRequestParts},
    http::request::Parts,
    response::IntoResponse,
    routing::{get, post},
};
use chrono::Utc;
use model::{Book, Plan, Spec};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;
mod model;
mod schedule;
mod scheduler;
mod store;
pub(crate) use scheduler::Jobs;
type Actor = Extension<(Owner, Principal)>;
type Result<T> = std::result::Result<T, Fault>;

#[derive(Debug, PartialEq, Eq)]
enum Fault {
    Invalid,
    Missing,
    Changed,
    Expired,
    Busy,
    Limit,
    Storage,
    Forbidden,
}
impl From<Error> for Fault {
    fn from(e: Error) -> Self {
        match e {
            Error::Forbidden => Self::Forbidden,
            Error::Limit => Self::Limit,
            Error::Busy => Self::Busy,
            _ => Self::Storage,
        }
    }
}
impl Fault {
    fn reply(self, a: &Api) -> Response {
        let (code, message) = match self {
            Self::Invalid => (StatusCode::BAD_REQUEST, "automation_invalid"),
            Self::Missing => (StatusCode::NOT_FOUND, "automation_not_found"),
            Self::Changed => (StatusCode::CONFLICT, "automation_changed"),
            Self::Expired => (StatusCode::CONFLICT, "automation_run_receipt_expired"),
            Self::Busy => (StatusCode::CONFLICT, "automation_running_or_scheduler_busy"),
            Self::Limit => (StatusCode::CONFLICT, "automation_limit"),
            Self::Storage => (
                StatusCode::SERVICE_UNAVAILABLE,
                "automation_storage_unavailable",
            ),
            Self::Forbidden => (StatusCode::FORBIDDEN, "automation_human_session_required"),
        };
        a.failure(code, message)
    }
}

// The .81 UUID formats are input constraints. Preserve the authenticated
// validation response on malformed IDs, including nested receipt IDs. Never
// return Axum's plain-text extractor errors or echo the path.
struct AutomationPath<T>(T);
impl<T: serde::de::DeserializeOwned + Send> FromRequestParts<Api> for AutomationPath<T> {
    type Rejection = Response;
    async fn from_request_parts(
        parts: &mut Parts,
        api: &Api,
    ) -> std::result::Result<Self, Self::Rejection> {
        Path::<T>::from_request_parts(parts, api)
            .await
            .map(|Path(path)| Self(path))
            .map_err(|_| api.invalid())
    }
}

pub(super) fn routes() -> Router<Api> {
    Router::new()
        .route("/ai/automations", get(list).post(create))
        .route("/ai/automations/{id}", get(read).put(update).delete(remove))
        .route("/ai/automations/{id}/run", post(run))
        .route("/ai/automations/{id}/runs", get(history))
        .route("/ai/automations/{id}/runs/{run}", get(receipt))
        .layer(DefaultBodyLimit::max(128 * 1024))
}
fn parse_body(mut value: Value, update: bool) -> Result<(Spec, Option<i64>)> {
    let obj = value.as_object_mut().ok_or(Fault::Invalid)?;
    obj.remove("$schema");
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
            .is_some_and(|value| !value.is_null() && !super::named_options(value))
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
    Ok((
        serde_json::from_value(value).map_err(|_| Fault::Invalid)?,
        rev,
    ))
}
async fn create(
    State(api): State<Api>,
    actor: Actor,
    NamedJson(raw): NamedJson<Value>,
) -> Response {
    save(api, actor, None, raw).await
}
async fn update(
    State(api): State<Api>,
    actor: Actor,
    AutomationPath(id): AutomationPath<Uuid>,
    NamedJson(raw): NamedJson<Value>,
) -> Response {
    save(api, actor, Some(id), raw).await
}
async fn save(
    api: Api,
    Extension((owner, principal)): Actor,
    id: Option<Uuid>,
    raw: Value,
) -> Response {
    let Ok((spec, revision)) = parse_body(raw, id.is_some()) else {
        return api.invalid();
    };
    let result = store::access(&api, owner, Some(principal), true, move |book| {
        book.save(spec, id.zip(revision), Utc::now())
    })
    .await;
    match result {
        Ok(v) if id.is_none() => api.created("Automation", v),
        Ok(v) => api.success("Automation", v),
        Err(e) => e.reply(&api),
    }
}
#[derive(Deserialize)]
struct Revision {
    expected_revision: i64,
}
async fn remove(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    AutomationPath(id): AutomationPath<Uuid>,
    NamedJson(input): NamedJson<Revision>,
) -> Response {
    if input.expected_revision < 1 {
        return api.invalid();
    }
    match store::access(&api, owner, Some(principal), true, move |book| {
        book.remove(id, input.expected_revision)
    })
    .await
    {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => e.reply(&api),
    }
}

fn paginated<T: Serialize>(
    api: &Api,
    kind: &str,
    input: Result<Vec<T>>,
    mut q: ListQuery,
) -> Response {
    let max = api.directory.0.max_page;
    if q.per_page == 0 {
        q.per_page = max
    }
    if q.page == 0 || q.per_page > max {
        return api.invalid();
    }
    let rows = match input {
        Ok(rows) => rows,
        Err(e) => return e.reply(api),
    };
    let total = rows.len();
    let first = total.min(q.offset());
    api.success(kind,json!({"items":&rows[first..total.min(first.saturating_add(q.per_page))],
        "total":total,"page":q.page,"per_page":q.per_page,"total_pages":total.div_ceil(q.per_page)}))
}
async fn list(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    Query(q): Query<ListQuery>,
) -> Response {
    let term = q.q.to_lowercase();
    let result = store::access(&api, owner, Some(principal), false, move |book| {
        let mut plans: Vec<Plan> = book
            .items
            .iter()
            .filter(|entry| term.is_empty() || entry.plan.spec.title.to_lowercase().contains(&term))
            .map(|entry| entry.plan.clone())
            .collect();
        plans.sort_by_key(|p| (std::cmp::Reverse(p.created), p.id));
        Ok(plans)
    })
    .await;
    paginated(&api, "PaginatedAutomation", result, q)
}
async fn read(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    AutomationPath(id): AutomationPath<Uuid>,
) -> Response {
    match store::access(&api, owner, Some(principal), false, move |book| {
        Ok(book.entry(id)?.plan.clone())
    })
    .await
    {
        Ok(plan) => api.success("Automation", plan),
        Err(e) => e.reply(&api),
    }
}
async fn history(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    AutomationPath(id): AutomationPath<Uuid>,
    Query(q): Query<ListQuery>,
) -> Response {
    let result = store::access(&api, owner, Some(principal), false, move |book| {
        Ok(book.entry(id)?.runs.iter().rev().cloned().collect())
    })
    .await;
    paginated(&api, "PaginatedAutomationRun", result, q)
}
async fn receipt(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    AutomationPath((id, key)): AutomationPath<(Uuid, Uuid)>,
) -> Response {
    match store::access(&api, owner, Some(principal), false, move |book| {
        book.entry(id)?
            .runs
            .iter()
            .find(|row| row.id == key)
            .cloned()
            .ok_or(Fault::Missing)
    })
    .await
    {
        Ok(v) => api.success("AutomationRun", v),
        Err(e) => e.reply(&api),
    }
}
#[derive(Deserialize)]
struct Request {
    request_id: String,
}
async fn run(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    AutomationPath(id): AutomationPath<Uuid>,
    NamedJson(input): NamedJson<Request>,
) -> Response {
    if !(8..=80).contains(&input.request_id.len()) {
        return api.invalid();
    }
    // Keep an admitted job alive even when its caller goes away.
    let task = tokio::spawn(scheduler::launch(
        api.clone(),
        owner,
        id,
        Some((principal, input.request_id)),
    ));
    match task.await.unwrap_or(Err(Fault::Storage)) {
        Ok(row) => api.created("AutomationRun", row),
        Err(e) => e.reply(&api),
    }
}

pub(crate) fn check_archive(raw: &[u8]) -> crate::Result<(usize, usize)> {
    let book: Book = serde_json::from_slice(raw)?;
    book.check().map_err(|_| Error::InvalidRecord)?;
    let running = book
        .items
        .iter()
        .flat_map(|i| &i.runs)
        .filter(|r| r.status == "running")
        .count();
    Ok((book.items.len(), running))
}

#[cfg(test)]
mod shape_tests {
    use super::*;
    use astering_partial::object::Object;

    #[test]
    fn automation_commands_and_nested_records_require_names() {
        let mut plan = json!({
            "title": "Sample", "prompt": "Local", "kind": "reminder", "enabled": false,
            "timezone": "UTC", "schedule": {"kind":"weekly","time":"05:15","weekdays":[1,4]},
            "notify_on_success": true, "notify_on_failure": true
        });
        assert!(parse_body(plan.clone(), false).is_ok());
        plan["options"] = json!([]);
        assert!(parse_body(plan.clone(), false).is_err());
        plan["options"] = Value::Null;
        plan["schedule"] = json!(["weekly", "", "05:15", [1, 4]]);
        assert!(parse_body(plan, false).is_err());
        assert!(serde_json::from_str::<Object<Revision>>("[1]").is_err());
        assert!(serde_json::from_str::<Object<Request>>(r#"["request-id"]"#).is_err());
    }
}

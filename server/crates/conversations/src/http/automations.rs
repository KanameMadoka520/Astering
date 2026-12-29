//! Durable private schedules. Admission, execution and notification are
//! distinct steps; no database lock spans a call to a provider.
use super::{
    Api, Directory, Extension, ListQuery, NamedJson, Owner, Path, Principal, Response, Router,
    State, StatusCode,
};
use crate::{Error, Files};
use axum::{
    extract::{DefaultBodyLimit, FromRequestParts},
    http::request::Parts,
    response::IntoResponse,
    routing::{get, post},
};
use chrono::Utc;
use input::{AutomationPath, Input, PageQuery, Request, Revision, parse_body};
use model::{Book, Plan, Spec};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;
mod input;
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
    CreationChanged,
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
            Self::CreationChanged => (StatusCode::CONFLICT, "automation_creation_changed"),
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

pub(super) fn routes() -> Router<Api> {
    Router::new()
        .route("/ai/automations", get(list).post(create))
        .route(
            "/ai/automations/with-receipt",
            astering_identity::confirmed_post(create),
        )
        .route("/ai/automations/{id}", get(read).put(update).delete(remove))
        .route("/ai/automations/{id}/run", post(run))
        .route("/ai/automations/{id}/runs", get(history))
        .route("/ai/automations/{id}/runs/{run}", get(receipt))
        .layer(DefaultBodyLimit::max(128 * 1024))
}
async fn create(
    State(api): State<Api>,
    actor: Actor,
    headers: axum::http::HeaderMap,
    Input(raw): Input<Value>,
) -> Response {
    let Ok(key) = astering_identity::creation_key(&headers) else {
        return api.invalid();
    };
    save(api, actor, None, key, raw).await
}
async fn update(
    State(api): State<Api>,
    actor: Actor,
    AutomationPath([id]): AutomationPath<1>,
    Input(raw): Input<Value>,
) -> Response {
    save(api, actor, Some(id), None, raw).await
}
async fn save(
    api: Api,
    Extension((owner, principal)): Actor,
    id: Option<Uuid>,
    key: Option<Uuid>,
    raw: Value,
) -> Response {
    let Ok((spec, revision)) = parse_body(raw, id.is_some()) else {
        return api.invalid();
    };
    let result = store::access(
        &api,
        owner,
        Some(principal),
        store::Mode::Write,
        move |book| match key {
            Some(request) => book.create_once(spec, request, Utc::now()),
            None => book.save(spec, id.zip(revision), Utc::now()),
        },
    )
    .await;
    match result {
        Ok(v) if id.is_none() => api.created("Automation", v),
        Ok(v) => api.success("Automation", v),
        Err(e) => e.reply(&api),
    }
}
async fn remove(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    AutomationPath([id]): AutomationPath<1>,
    Input(input): Input<Revision>,
) -> Response {
    if input.expected_revision < 1 {
        return api.invalid();
    }
    match store::access(
        &api,
        owner,
        Some(principal),
        store::Mode::Write,
        move |book| book.remove(id, input.expected_revision),
    )
    .await
    {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => e.reply(&api),
    }
}

fn paginated<T: Serialize>(api: &Api, kind: &str, input: Result<Vec<T>>, q: ListQuery) -> Response {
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
    PageQuery(q): PageQuery,
) -> Response {
    let term = q.q.to_lowercase();
    let result = store::access(
        &api,
        owner,
        Some(principal),
        store::Mode::Read,
        move |book| {
            let mut plans: Vec<Plan> = book
                .items
                .iter()
                .filter(|entry| {
                    term.is_empty() || entry.plan.spec.title.to_lowercase().contains(&term)
                })
                .map(|entry| entry.plan.clone())
                .collect();
            plans.sort_by_key(|p| (std::cmp::Reverse(p.created), p.id));
            Ok(plans)
        },
    )
    .await;
    paginated(&api, "PaginatedAutomation", result, q)
}
async fn read(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    AutomationPath([id]): AutomationPath<1>,
) -> Response {
    match store::access(
        &api,
        owner,
        Some(principal),
        store::Mode::Read,
        move |book| Ok(book.entry(id)?.plan.clone()),
    )
    .await
    {
        Ok(plan) => api.success("Automation", plan),
        Err(e) => e.reply(&api),
    }
}
async fn history(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    AutomationPath([id]): AutomationPath<1>,
    PageQuery(q): PageQuery,
) -> Response {
    let result = store::access(
        &api,
        owner,
        Some(principal),
        store::Mode::Read,
        move |book| Ok(book.entry(id)?.runs.iter().rev().cloned().collect()),
    )
    .await;
    paginated(&api, "PaginatedAutomationRun", result, q)
}
async fn receipt(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    AutomationPath([id, key]): AutomationPath<2>,
) -> Response {
    match store::access(
        &api,
        owner,
        Some(principal),
        store::Mode::Read,
        move |book| {
            book.entry(id)?
                .runs
                .iter()
                .find(|row| row.id == key)
                .cloned()
                .ok_or(Fault::Missing)
        },
    )
    .await
    {
        Ok(v) => api.success("AutomationRun", v),
        Err(e) => e.reply(&api),
    }
}
async fn run(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    AutomationPath([id]): AutomationPath<1>,
    Input(input): Input<Request>,
) -> Response {
    if !(8..=80).contains(&input.request_id.chars().count()) {
        return api.invalid();
    }
    // Keep an admitted job alive even when its caller goes away.
    let task = tokio::spawn(scheduler::launch(
        api.clone(),
        owner,
        id,
        Some((principal, input)),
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
    fn a_manual_run_can_pin_the_plan_seen_before_a_retry() {
        let decode = |revision: Value| {
            serde_json::from_value::<Request>(json!({
                "request_id": "retry-key",
                "plan_revision": revision,
            }))
        };
        let old = serde_json::from_value::<Request>(json!({"request_id":"retry-key"})).unwrap();
        assert_eq!(old.plan_revision, None);
        assert_eq!(decode(json!(7)).unwrap().plan_revision, Some(7));
        for invalid in [Value::Null, json!(0), json!(-1), json!(1.5), json!("1")] {
            assert!(decode(invalid).is_err());
        }
    }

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

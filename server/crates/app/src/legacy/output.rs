use super::{Result, catalog};
use axum::{
    Json,
    body::to_bytes,
    http::{HeaderMap, Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
const INTERNAL: StatusCode = StatusCode::INTERNAL_SERVER_ERROR;

pub(super) fn failure(status: StatusCode) -> Response {
    (
        status,
        Json(json!({"code":0,"message":status.canonical_reason().unwrap_or("Error")})),
    )
        .into_response()
}
fn same_path(pattern: &str, other: &str) -> bool {
    let mut actual = other.split('/');
    pattern.split('/').all(|p| {
        actual
            .next()
            .is_some_and(|s| p == s || p.starts_with(':') && s.starts_with(':'))
    }) && actual.next().is_none()
}
fn list_routes(value: &mut Value) {
    let Some(groups) = value.as_object_mut() else {
        return;
    };
    for actions in groups.values_mut().filter_map(Value::as_object_mut) {
        for item in actions.values_mut() {
            let Some(path) = item["path"]
                .as_str()
                .and_then(|s| s.strip_prefix("/api/v2"))
            else {
                continue;
            };
            let method = item["method"].as_str().unwrap_or("");
            if let Some((verb, legacy, _)) = catalog::ROUTES
                .iter()
                .find(|(_, pattern, now)| now.as_str() == method && same_path(pattern, path))
            {
                *item = json!({"method":verb.as_str(),"path":format!("/api/v1{legacy}")})
            }
        }
    }
}

fn pagination(headers: &mut HeaderMap, count: usize, pages: i64) {
    headers.insert("x-pagination-total-pages", pages.into());
    headers.insert("x-pagination-result-count", count.into());
    headers.insert(
        header::ACCESS_CONTROL_EXPOSE_HEADERS,
        header::HeaderValue::from_static("x-pagination-total-pages, x-pagination-result-count"),
    );
}

fn shape(
    pattern: &str,
    method: &Method,
    data: &mut Value,
    headers: &mut HeaderMap,
    reaction_page: Option<i64>,
) -> Result<()> {
    if pattern == "/routes" {
        list_routes(data);
        return Ok(());
    }
    if pattern == "/user/export" && data.is_null() {
        *data = json!({});
        return Ok(());
    }
    // A reaction map has arbitrary text keys, including "items" and
    // "max_permission". Never interpret it as a v2 resource envelope.
    if let Some(size) = reaction_page {
        let n = data.as_object().ok_or(INTERNAL)?.len();
        pagination(headers, n, n.div_ceil(size as usize) as i64);
        if n == 0 {
            *data = Value::Null;
        }
        return Ok(());
    }
    let Some(obj) = data.as_object_mut() else {
        return Ok(());
    };
    obj.remove("$schema");
    if *method == Method::GET && obj.contains_key("items") && obj.contains_key("total_pages") {
        let mut items = obj.remove("items").unwrap_or(Value::Null);
        if items.is_null() {
            items = json!([])
        }
        let entries = items.as_array().ok_or(INTERNAL)?;
        if !matches!(
            pattern,
            "/users" | "/projects/:project/projectusers" | "/user/settings/webhooks"
        ) {
            // .81 appends filter pseudo-projects after recording the result
            // count. A Favorites entry (-1) is included in that count.
            let count = if pattern == "/projects" {
                entries
                    .iter()
                    .filter(|e| e["id"].as_i64().is_some_and(|id| id >= -1))
                    .count()
            } else {
                entries.len()
            };
            let pages = if count == 0 {
                0
            } else {
                obj["total_pages"].as_i64().ok_or(INTERNAL)?
            };
            pagination(headers, count, pages);
        }
        if pattern == "/users" && entries.is_empty() {
            items = Value::Null
        }
        *data = items;
    } else if *method == Method::GET
        && let Some(n) = obj.get("max_permission").and_then(Value::as_i64)
    {
        if pattern != "/projects/:project" {
            obj.remove("max_permission");
        }
        headers.insert("x-max-permission", n.into());
        headers.insert(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "x-max-permission".parse().map_err(|_| INTERNAL)?,
        );
    }
    Ok(())
}

pub(super) async fn adapt(
    pattern: &str,
    method: &Method,
    response: Response,
    reaction_page: Option<i64>,
) -> Result<Response> {
    let status = response.status();
    if (status == StatusCode::NO_CONTENT && *method == Method::DELETE)
        || (status == StatusCode::OK
            && *method == Method::POST
            && pattern == "/:entitykind/:entityid/reactions/delete")
    {
        return Ok(Json(json!({"message":"Successfully deleted."})).into_response());
    }
    let json_body = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|s| s.to_str().ok())
        .is_some_and(|s| {
            matches!(
                s.split(';').next(),
                Some("application/json" | "application/problem+json")
            )
        });
    if !json_body {
        if status.is_client_error() || status.is_server_error() {
            return Ok(failure(status));
        }
        return Ok(response);
    }
    let (mut parts, body) = response.into_parts();
    let bytes = to_bytes(body, 32 * 1024 * 1024)
        .await
        .map_err(|_| INTERNAL)?;
    let mut value: Value = serde_json::from_slice(&bytes).map_err(|_| INTERNAL)?;
    drop(bytes);
    if status.is_success() {
        shape(
            pattern,
            method,
            &mut value,
            &mut parts.headers,
            reaction_page,
        )?;
    } else {
        let message = value["detail"]
            .as_str()
            .or_else(|| value["message"].as_str())
            .or_else(|| status.canonical_reason())
            .unwrap_or("Error");
        value = if *method == Method::GET
            && (matches!(
                pattern,
                "/projects/:project/background" | "/projects/:project/projectusers"
            ) && matches!(status, StatusCode::NOT_FOUND | StatusCode::FORBIDDEN)
                || pattern.starts_with("/admin/") && status == StatusCode::NOT_FOUND)
        {
            json!({"message":message})
        } else {
            json!({"code":value["code"].as_i64().unwrap_or_default(),"message":message})
        }
    }
    for key in [
        header::CONTENT_LENGTH,
        header::ETAG,
        header::CONTENT_TYPE,
        header::TRANSFER_ENCODING,
    ] {
        parts.headers.remove(key);
    }
    let mut result = (status, Json(value)).into_response();
    result.headers_mut().extend(parts.headers);
    Ok(result)
}

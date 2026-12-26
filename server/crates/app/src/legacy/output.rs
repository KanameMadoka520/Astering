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

fn shape(pattern: &str, method: &Method, data: &mut Value, headers: &mut HeaderMap) -> Result<()> {
    if pattern == "/routes" {
        list_routes(data);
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
            let mut count = entries.len();
            if pattern == "/projects" && entries.iter().any(|e| e["id"].as_i64() == Some(-1)) {
                count = count.saturating_sub(1)
            }
            let pages = if count == 0 {
                0
            } else {
                obj["total_pages"].as_i64().ok_or(INTERNAL)?
            };
            headers.insert("x-pagination-total-pages", pages.into());
            headers.insert("x-pagination-result-count", count.into());
            headers.insert(
                header::ACCESS_CONTROL_EXPOSE_HEADERS,
                "x-pagination-total-pages, x-pagination-result-count"
                    .parse()
                    .map_err(|_| INTERNAL)?,
            );
        }
        if pattern == "/users" && entries.is_empty() {
            items = Value::Null
        }
        *data = items;
    } else if *method == Method::GET
        && let Some(n) = obj.get("max_permission").and_then(Value::as_i64)
    {
        headers.insert("x-max-permission", n.into());
        headers.insert(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "x-max-permission".parse().map_err(|_| INTERNAL)?,
        );
    }
    Ok(())
}

pub(super) async fn adapt(pattern: &str, method: &Method, response: Response) -> Result<Response> {
    let status = response.status();
    if status == StatusCode::NO_CONTENT && *method == Method::DELETE {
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
        shape(pattern, method, &mut value, &mut parts.headers)?;
    } else {
        let message = value["detail"]
            .as_str()
            .or_else(|| value["message"].as_str())
            .or_else(|| status.canonical_reason())
            .unwrap_or("Error");
        value = json!({"code":value["code"].as_i64().unwrap_or_default(),"message":message})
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

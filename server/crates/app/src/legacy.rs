//! Old clients continue to use their existing paths and methods. Explicit
//! translation makes one in-process dispatch through the normal permission
//! extractors. No inner address, HTTP method or authority is client-selectable.
mod catalog;
mod output;

use axum::{
    Router,
    body::{Body, to_bytes},
    extract::{ConnectInfo, Request},
    http::{Method, StatusCode, header},
    response::Response,
    routing::{MethodFilter, on},
};
use serde_json::Value;
use std::{net::SocketAddr, sync::Arc};
use tower::ServiceExt;
use url::form_urlencoded;

/// In v1 a view collection can be grouped, unlike the flat v2 collection.
#[derive(Clone, Copy)]
pub(crate) struct ViewCollection;

/// The v1 project member lookup has a separate grant from v2 users_search.
/// Only the in-process v1 dispatcher can set this marker.
#[derive(Clone, Copy)]
pub(crate) struct ProjectUsers;

/// Only the v1 adapter may select Echo's more permissive reaction payload.
#[derive(Clone, Copy)]
pub(crate) struct ReactionWrite;

/// v1 clients may include non-model fields on comment creation and editing.
#[derive(Clone, Copy)]
pub(crate) struct CommentWrite;

/// v1 uploads return 200. Its download route also serves preview_size.
#[derive(Clone, Copy)]
pub(crate) struct TaskAttachment;

/// Only the v1 avatar endpoint treats nonpositive sizes as its default.
#[derive(Clone, Copy)]
pub(crate) struct AvatarRead;

/// v1 subscribes with PUT and uses Echo's binding errors.
#[derive(Clone, Copy)]
pub(crate) struct SubscriptionWrite;

pub(super) fn routes(inner: Router, max: u32) -> Router {
    let api = Arc::new(Router::new().nest("/api/v2", inner));
    let mut router = Router::new();
    for (method, pattern, verb) in catalog::ROUTES {
        if crate::features::comment_path(pattern) && !crate::features::comments() {
            continue;
        }
        let mask = MethodFilter::try_from(method.clone()).expect("standard legacy method");
        let ready = api.clone();
        let route = pattern
            .split('/')
            .enumerate()
            .map(|(i, s)| {
                if s.starts_with(':') {
                    format!("{{p{i}}}")
                } else {
                    s.to_owned()
                }
            })
            .collect::<Vec<_>>()
            .join("/");
        router = router.route(
            &route,
            on(mask, move |request: Request| {
                let inner = ready.clone();
                async move {
                    match dispatch(&inner, pattern, verb.clone(), request, max).await {
                        Ok(response) => response,
                        Err(status) => output::failure(status),
                    }
                }
            }),
        );
    }
    router
}
type Result<T> = std::result::Result<T, StatusCode>;
const BAD: StatusCode = StatusCode::BAD_REQUEST;

fn path_for(pattern: &str, path: &str) -> Result<String> {
    let mut pieces = path.split('/');
    for part in pattern.split('/') {
        let raw = pieces.next().ok_or(BAD)?;
        if !part.starts_with(':') {
            if raw != part {
                return Err(BAD);
            }
            continue;
        }
        if raw.is_empty() || raw.len() > 1024 || raw == "." || raw == ".." || raw.contains('\\') {
            return Err(BAD);
        }
        let valid = match part {
            ":entitykind" => matches!(raw, "tasks" | "comments"),
            ":project" if pattern.ends_with("by-index/:index") => {
                raw.len() <= 32
                    && raw
                        .bytes()
                        .all(|v| v.is_ascii_alphanumeric() || matches!(v, b'-' | b'_'))
            }
            ":username" | ":image" | ":relationKind" | ":entity" => true,
            ":entityID" if pattern == "/subscriptions/:entity/:entityID" => true,

            ":user"
                if pattern.starts_with("/teams/")
                    || pattern == "/projects/:project/users/:user" =>
            {
                true
            }
            _ => raw.parse::<i64>().is_ok(),
        };
        if !valid {
            return Err(BAD);
        }
    }
    if pieces.next().is_some() {
        return Err(BAD);
    }
    Ok(match pattern {
        "/projects/:project/projectusers" => {
            format!("{}/users/search", path.trim_end_matches("/projectusers"))
        }
        "/user/settings/avatar/upload" => "/user/settings/avatar".into(),
        _ => path.to_owned(),
    })
}

fn query(raw: &str) -> Result<String> {
    if raw.len() > 32768 {
        return Err(BAD);
    }
    let mut params = form_urlencoded::Serializer::new(String::new());
    for (k, v) in form_urlencoded::parse(raw.as_bytes()) {
        let name = match k.as_ref() {
            "s" => "q",
            "sort_by[]" => "sort_by",
            "order_by[]" => "order_by",
            "expand[]" => "expand",
            "page" | "per_page" if v.is_empty() || v == "0" => continue,
            other => other,
        };
        params.append_pair(name, &v);
    }
    Ok(params.finish())
}

// v1 Echo accepts extra fields. Only writable fields cross into a strict
// v2 handler, so a client cannot set a creator, issuer, member list or key.
fn writable(pattern: &str) -> Option<&'static [&'static str]> {
    Some(match pattern {
        "/projects/:project/backgrounds/unsplash" => &["id", "url", "thumb", "blur_hash", "info"],
        "/projects" | "/projects/:project" => &[
            "title",
            "identifier",
            "description",
            "hex_color",
            "is_favorite",
            "is_archived",
            "parent_project_id",
            "position",
        ],
        "/teams" | "/teams/:team" => &["name", "description", "is_public"],
        "/teams/:team/members" => &["username", "admin"],
        "/projects/:project/users" | "/projects/:project/users/:user" => {
            &["username", "permission"]
        }
        "/projects/:project/teams" | "/projects/:project/teams/:team" => &["team_id", "permission"],
        _ => return None,
    })
}

async fn dispatch(
    api: &Router,
    pattern: &str,
    method: Method,
    request: Request,
    max: u32,
) -> Result<Response> {
    let (parts, mut body) = request.into_parts();
    let path = path_for(pattern, parts.uri.path())?;
    let raw = parts.uri.query().unwrap_or("");
    let query = if pattern == "/backgrounds/unsplash/search" {
        // Echo handled this route separately from standard paginated lists.
        if raw.len() > 32768 {
            return Err(BAD);
        }
        let mut params = form_urlencoded::Serializer::new(String::new());
        for (key, value) in form_urlencoded::parse(raw.as_bytes()) {
            match key.as_ref() {
                "s" => params.append_pair("q", &value),
                "p" if value.is_empty() || value.parse::<i64>().is_ok() => {
                    params.append_pair("page", &value)
                }
                "p" => return Err(BAD),
                _ => continue,
            };
        }
        params.finish()
    } else {
        query(raw)?
    };
    let reaction_page =
        if pattern == "/:entitykind/:entityid/reactions" && parts.method == Method::GET {
            Some(
                crate::query::Page::parse(Some(&query), max)
                    .map_err(|_| BAD)?
                    .size,
            )
        } else {
            None
        };
    let mut target = format!("/api/v2{path}");
    if !query.is_empty() {
        target.push('?');
        target.push_str(&query)
    }
    let mut headers = parts.headers;
    headers.remove("x-astering-catalog");
    if let Some(writable) = writable(pattern)
        && matches!(method, Method::POST | Method::PUT)
        && headers
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|s| {
                s.split(';')
                    .next()
                    .is_some_and(|s| s.trim().eq_ignore_ascii_case("application/json"))
            })
    {
        // The old client posts the entire record, including computed fields.
        let data = to_bytes(body, 2 * 1024 * 1024)
            .await
            .map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)?;
        let mut fields: Value = serde_json::from_slice(&data).map_err(|_| BAD)?;
        let object = fields.as_object_mut().ok_or(BAD)?;
        object.retain(|k, _| writable.contains(&k.as_str()));
        body = Body::from(serde_json::to_vec(&fields).map_err(|_| BAD)?);
        headers.remove(header::CONTENT_LENGTH);
    }
    // Start with an un-routed request. Never pass along a matched path,
    // authentication extension, extracted parameters or a caller-selected URI.
    let mut next = Request::builder()
        .method(method)
        .uri(target)
        .body(body)
        .map_err(|_| BAD)?;
    *next.headers_mut() = headers;
    if matches!(
        pattern,
        "/projects/:project/views/:view/tasks" | "/projects/:project/views"
    ) {
        next.extensions_mut().insert(ViewCollection);
    } else if pattern == "/projects/:project/projectusers" {
        next.extensions_mut().insert(ProjectUsers);
    } else if pattern == "/avatar/:username" {
        next.extensions_mut().insert(AvatarRead);
    } else if pattern == "/subscriptions/:entity/:entityID" {
        next.extensions_mut().insert(SubscriptionWrite);
    } else if pattern == "/user/settings/avatar/upload" {
        // This endpoint always cropped and re-encoded the submitted image.
        next.headers_mut().remove("x-vikunja-image-mode");
    } else if matches!(
        (pattern, &parts.method),
        ("/tasks/:task/attachments", &Method::PUT)
            | ("/tasks/:task/attachments/:attachment", &Method::GET)
    ) {
        next.extensions_mut().insert(TaskAttachment);
    } else if matches!(
        (pattern, &parts.method),
        ("/tasks/:task/comments", &Method::PUT)
            | ("/tasks/:task/comments/:commentid", &Method::POST)
    ) {
        next.extensions_mut().insert(CommentWrite);
    } else if matches!(
        (pattern, &parts.method),
        ("/:entitykind/:entityid/reactions", &Method::PUT)
            | ("/:entitykind/:entityid/reactions/delete", &Method::POST)
    ) {
        next.extensions_mut().insert(ReactionWrite);
    }
    if let Some(peer) = parts.extensions.get::<ConnectInfo<SocketAddr>>() {
        next.extensions_mut().insert(*peer);
    }
    let response = api.clone().oneshot(next).await.expect("infallible router");
    output::adapt(pattern, &parts.method, response, reaction_page).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn static_dispatch_and_boundary() {
        assert_eq!(
            path_for(
                "/projects/:project/projectusers",
                "/projects/12/projectusers"
            )
            .unwrap(),
            "/projects/12/users/search"
        );
        for name in ["editor", "search", "%E6%9E%97"] {
            let path = format!("/projects/42/users/{name}");
            assert_eq!(
                path_for("/projects/:project/users/:user", &path).unwrap(),
                path
            );
        }
        assert!(
            path_for(
                "/tasks/:projecttask/assignees/:user",
                "/tasks/1/assignees/not-a-number"
            )
            .is_err()
        );
        assert!(path_for("/tasks/:projecttask", "/tasks/calendar").is_err());
        assert!(path_for("/:entitykind/:entityid/reactions", "/notes/2/reactions").is_err());
        assert!(path_for("/projects/:project", "/projects/8/other").is_err());
        assert_eq!(
            query("s=%E8%8C%B6%2Btest&sort_by[]=id&order_by[]=desc&page=0&per_page=").unwrap(),
            "q=%E8%8C%B6%2Btest&sort_by=id&order_by=desc"
        );
    }
}

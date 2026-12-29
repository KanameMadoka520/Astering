//! The same explicit table drives authorization, issuance and discovery.
//! Only matched Axum patterns count. Never derive authority by URL prefix,
//! resource name, arbitrary path parameter, or a method on a sibling route.
use crate::{Application, Result};
use astering_identity::{ApiKey, AuthError, Permissions};
use axum::{extract::MatchedPath, http::request::Parts};
use serde_json::{Value, json};

pub(super) type Scope = (&'static str, &'static str, &'static str, &'static str);
fn all() -> impl Iterator<Item = &'static Scope> {
    ROUTES
        .iter()
        .chain(super::project_scopes::ROUTES)
        .chain(super::task_scopes::ROUTES)
        .chain(super::team_scopes::ROUTES)
        .chain(super::personal_scopes::ROUTES)
}
const ROUTES: &[Scope] = &[
    ("time_entries", "read_all", "GET", "/time-entries"),
    ("time_entries", "create", "POST", "/time-entries"),
    ("time_entries", "read_one", "GET", "/time-entries/{id}"),
    ("time_entries", "update", "PUT", "/time-entries/{id}"),
    ("time_entries", "delete", "DELETE", "/time-entries/{id}"),
    (
        "time_entries",
        "timer_stop",
        "POST",
        "/time-entries/timer/stop",
    ),
    ("tasks", "time_entries", "GET", "/tasks/{task}/time-entries"),
    (
        "projects",
        "time_entries",
        "GET",
        "/projects/{project}/time-entries",
    ),
    ("projects", "create", "POST", "/projects"),
    ("projects", "update", "PUT", "/projects/{project}"),
    (
        "projects",
        "duplicate",
        "POST",
        "/projects/{project}/duplicate",
    ),
    ("filters", "read_one", "GET", "/filters/{filter}"),
    ("filters", "create", "POST", "/filters"),
    ("filters", "update", "PUT", "/filters/{filter}"),
    ("filters", "delete", "DELETE", "/filters/{filter}"),
    ("other", "routes", "GET", "/routes"),
    ("notifications", "read_all", "GET", "/notifications"),
    ("notifications", "update", "PUT", "/notifications/{id}"),
    ("notifications", "delete", "DELETE", "/notifications"),
    (
        "notifications",
        "mark_all_as_read",
        "POST",
        "/notifications",
    ),
    ("feeds", "access", "GET", "/notifications.atom"),
    (
        "client",
        "notifications_snapshot",
        "GET",
        "/client/notifications/snapshot",
    ),
    ("projects", "read_all", "GET", "/projects"),
    (
        "projects",
        "versions_restore",
        "POST",
        "/projects/{project}/versions/{version}/restore",
    ),
    (
        "projects",
        "versions_preview",
        "GET",
        "/projects/{project}/versions/{version}/preview",
    ),
    (
        "projects_versions",
        "read_all",
        "GET",
        "/projects/{project}/versions",
    ),
    (
        "projects_versions",
        "create",
        "POST",
        "/projects/{project}/versions",
    ),
    (
        "projects_versions",
        "read_one",
        "GET",
        "/projects/{project}/versions/{version}",
    ),
    (
        "projects_versions",
        "delete",
        "DELETE",
        "/projects/{project}/versions/{version}",
    ),
    (
        "projects_versions_entities",
        "read_all",
        "GET",
        "/projects/{project}/versions/{version}/entities",
    ),
    (
        "projects_versions_entities",
        "read_one",
        "GET",
        "/projects/{project}/versions/{version}/entities/{kind}/{entity}",
    ),
    (
        "projects_versions_files",
        "read_one",
        "GET",
        "/projects/{project}/versions/{version}/files/{file}",
    ),
    (
        "projects",
        "versions_schedule",
        "GET",
        "/projects/{project}/versions/schedule",
    ),
    (
        "projects",
        "versions_schedule_update",
        "PUT",
        "/projects/{project}/versions/schedule",
    ),
    (
        "projects_views",
        "create",
        "POST",
        "/projects/{project}/views",
    ),
    (
        "projects_views",
        "update",
        "PUT",
        "/projects/{project}/views/{view}",
    ),
    (
        "projects_views",
        "delete",
        "DELETE",
        "/projects/{project}/views/{view}",
    ),
    (
        "projects",
        "views_buckets_delete",
        "DELETE",
        "/projects/{project}/views/{view}/buckets/{bucket}",
    ),
    ("projects", "read_one", "GET", "/projects/{project}"),
    ("projects", "delete", "DELETE", "/projects/{project}"),
    (
        "projects",
        "background",
        "GET",
        "/projects/{project}/background",
    ),
    (
        "projects_views",
        "read_all",
        "GET",
        "/projects/{project}/views",
    ),
    (
        "projects_views",
        "read_one",
        "GET",
        "/projects/{project}/views/{view}",
    ),
    (
        "projects_views_tasks",
        "read_all",
        "GET",
        "/projects/{project}/views/{view}/tasks",
    ),
    (
        "projects",
        "tasks_by_index",
        "GET",
        "/projects/{project}/tasks/by-index/{index}",
    ),
    (
        "projects",
        "views_buckets",
        "GET",
        "/projects/{project}/views/{view}/buckets",
    ),
    (
        "projects",
        "views_buckets_create",
        "POST",
        "/projects/{project}/views/{view}/buckets",
    ),
    (
        "projects",
        "views_buckets_update",
        "PUT",
        "/projects/{project}/views/{view}/buckets/{bucket}",
    ),
    (
        "projects",
        "views_buckets_tasks",
        "GET",
        "/projects/{project}/views/{view}/buckets/tasks",
    ),
    (
        "projects",
        "views_buckets_tasks_update",
        "PUT",
        "/projects/{project}/views/{view}/buckets/{bucket}/tasks",
    ),
    ("tasks", "calendar", "GET", "/tasks/calendar"),
    ("reactions", "read_all", "GET", "/tasks/{task}/reactions"),
    (
        "reactions",
        "read_all",
        "GET",
        "/comments/{comment}/reactions",
    ),
    ("tasks", "read_all", "GET", "/tasks"),
    ("tasks", "read_all", "GET", "/projects/{project}/tasks"),
    ("tasks", "create", "POST", "/projects/{project}/tasks"),
    (
        "tasks",
        "create_bulk",
        "POST",
        "/projects/{project}/tasks/bulk",
    ),
    ("tasks", "delete", "DELETE", "/tasks/{task}"),
    ("tasks", "read_one", "GET", "/tasks/{task}"),
    ("tasks", "update", "PATCH", "/tasks/{task}"),
    ("tasks", "update", "PUT", "/tasks/{task}"),
    ("tasks", "update_bulk", "PUT", "/tasks/bulk"),
    ("tasks", "position", "PUT", "/tasks/{task}/position"),
    (
        "tasks",
        "repeat_buckets",
        "GET",
        "/tasks/{task}/repeat-buckets/{view}",
    ),
    (
        "tasks",
        "repeat_buckets_update",
        "PUT",
        "/tasks/{task}/repeat-buckets/{view}",
    ),
    (
        "tasks_assignees",
        "read_all",
        "GET",
        "/tasks/{task}/assignees",
    ),
    (
        "tasks_assignees",
        "create",
        "POST",
        "/tasks/{task}/assignees",
    ),
    (
        "tasks_assignees",
        "delete",
        "DELETE",
        "/tasks/{task}/assignees/{user}",
    ),
    (
        "tasks_assignees",
        "update_bulk",
        "PUT",
        "/tasks/{task}/assignees/bulk",
    ),
    (
        "tasks_attachments",
        "read_all",
        "GET",
        "/tasks/{task}/attachments",
    ),
    (
        "tasks_attachments",
        "read_one",
        "GET",
        "/tasks/{task}/attachments/{attachment}",
    ),
    (
        "tasks_attachments",
        "create",
        "POST",
        "/tasks/{task}/attachments",
    ),
    (
        "tasks_attachments",
        "delete",
        "DELETE",
        "/tasks/{task}/attachments/{attachment}",
    ),
    (
        "tasks",
        "attachments_preview",
        "GET",
        "/tasks/{task}/attachments/{attachment}/preview",
    ),
    (
        "tasks_comments",
        "read_all",
        "GET",
        "/tasks/{task}/comments",
    ),
    ("tasks_comments", "create", "POST", "/tasks/{task}/comments"),
    (
        "tasks_comments",
        "read_one",
        "GET",
        "/tasks/{task}/comments/{commentid}",
    ),
    (
        "tasks_comments",
        "update",
        "PUT",
        "/tasks/{task}/comments/{commentid}",
    ),
    (
        "tasks_comments",
        "delete",
        "DELETE",
        "/tasks/{task}/comments/{commentid}",
    ),
];

fn enabled(app: &Application, scope: &Scope) -> bool {
    if crate::features::comment_path(scope.3) && !app.0.features.comments {
        return false;
    }
    match (scope.0, scope.1) {
        ("tasks_attachments", _) | ("tasks", "attachments_preview") | ("drive", "files_attach") => {
            app.0.drive.attachments
        }
        ("projects_webhooks" | "webhooks", _) => crate::webhooks::enabled(),
        ("projects_shares", _) => app.0.auth.links_enabled(),
        ("drive", "files_cover") | ("projects", "backgrounds_upload") => {
            app.0.drive.background_upload
        }
        ("projects", "background" | "background_delete") => app.0.drive.backgrounds_enabled(),
        _ => true,
    }
}

// Preserve .81 dormant permission strings across renewals. A valid grant
// still has to pass Tracking on the actual endpoint. Never advertise dormant
// scopes to /routes or MCP.
fn visible(app: &Application, scope: &Scope) -> bool {
    enabled(app, scope)
        && (!matches!(
            (scope.0, scope.1),
            ("time_entries", _) | ("tasks" | "projects", "time_entries")
        ) || app.0.auth.time_tracking_enabled())
}

pub(super) fn catalog(app: &Application) -> Value {
    let mut out = json!({});
    for (group, action, method, pattern) in all().filter(|s| visible(app, s)) {
        if out[group][action].is_null() {
            let path = format!("/api/v2{}", pattern.replace('{', ":").replace('}', ""));
            out[group][action] = json!({"method":method,"path":path});
        }
    }
    out["projects"]["projectusers"] = json!({
        "method":"GET","path":"/api/v1/projects/:project/projectusers"
    });
    out["mcp"]["access"] = json!({"method":"ANY","path":"/api/v2/mcp"});
    if app.0.auth.calendar_enabled() {
        out["caldav"]["access"] = json!({"method":"ANY","path":"/dav/*"});
    }
    out
}

pub(super) fn valid(app: &Application, permissions: &Permissions) -> bool {
    permissions.iter().all(|(stored, actions)| {
        let group = stored.replace('-', "_");
        actions.iter().all(|action| {
            if (group == "projects" && action == "projectusers")
                || (group == "mcp" && action == "access")
            {
                return true;
            }
            if group == "caldav" && action == "access" {
                return app.0.auth.calendar_enabled();
            }
            all().any(|scope| scope.0 == group && scope.1 == action && enabled(app, scope))
        })
    })
}

// .81 autopatch grants the replacement scope to the corresponding partial
// update on these resources. A PUT-only endpoint (bulk, position, uploads,
// etc.) never implies PATCH. Explicit PATCH rows use their own exact entry.
fn accepts(scope: &Scope, method: &str) -> bool {
    scope.2 == method
        || (method == "PATCH"
            && scope.2 == "PUT"
            && matches!(
                (scope.0, scope.1),
                (
                    "time_entries"
                        | "projects"
                        | "filters"
                        | "projects_views"
                        | "tasks_comments"
                        | "teams"
                        | "compass_entries"
                        | "compass_spaces",
                    "update"
                ) | ("projects", "versions_schedule_update")
                    | ("tasks", "repeat_buckets_update")
            ))
}

/// Only static operations with a registered route and the matching scope
/// may be advertised. Path parameter *names* differ between .81 and Axum.
pub(crate) fn registered(
    app: &Application,
    group: &str,
    grant: &str,
    method: &str,
    pattern: &str,
) -> bool {
    all().any(|scope| {
        scope.0 == group
            && scope.1 == grant
            && visible(app, scope)
            && accepts(scope, method)
            && scope.3.split('/').count() == pattern.split('/').count()
            && scope.3.split('/').zip(pattern.split('/')).all(|(a, b)| {
                a == b
                    || (a.starts_with('{') && b.starts_with('{'))
                    || (b == "{entitykind}" && matches!(a, "tasks" | "comments"))
            })
    })
}

fn expansion_allowed(key: &ApiKey, query: &str) -> bool {
    url::form_urlencoded::parse(query.as_bytes())
        .filter(|(k, _)| k == "expand")
        .all(|(_, value)| {
            value.split(',').all(|field| match field {
                "comments" | "comment_count" => key.allows("tasks_comments", "read_all"),
                "reactions" => key.allows("reactions", "read_all"),
                "time_entries_count" => key.allows("time_entries", "read_all"),
                "subtasks" | "buckets" | "is_unread" | "" => true,
                _ => false,
            })
        })
}

fn matched(method: &str, path: &str) -> Option<&'static Scope> {
    let route = match (method, path.strip_prefix("/api/v2")?) {
        ("POST", "/projects/{project}/tasks/with-receipt") => "/projects/{project}/tasks",
        ("POST", "/projects/{project}/tasks/bulk/with-receipt") => "/projects/{project}/tasks/bulk",
        // GET is directory search. Writes target the literal account "search".
        ("PUT" | "DELETE", "/projects/{project}/users/search") => {
            "/projects/{project}/users/{username}"
        }
        (_, route) => route,
    };
    all().find(|scope| scope.3 == route && accepts(scope, method))
}

pub(crate) async fn authorize(app: &Application, parts: &Parts) -> Result<ApiKey> {
    let method = parts.method.as_str();
    let route = parts
        .extensions
        .get::<MatchedPath>()
        .ok_or(AuthError::TOKEN)?;
    let scope = matched(method, route.as_str())
        .filter(|s| enabled(app, s))
        .ok_or(AuthError::TOKEN)?;
    let grant = if parts
        .extensions
        .get::<crate::legacy::ProjectUsers>()
        .is_some()
    {
        if (scope.0, scope.1) != ("projects", "users_search") || method != "GET" {
            return Err(AuthError::TOKEN.into());
        }
        "projectusers"
    } else {
        scope.1
    };
    let key = app.0.auth.api_key(&parts.headers).await?;
    if (key.notification_only() && scope.3 != "/client/notifications/snapshot")
        || !key.allows(scope.0, grant)
        || (method == "GET" && !expansion_allowed(&key, parts.uri.query().unwrap_or_default()))
    {
        return Err(AuthError::TOKEN.into());
    }
    if parts.extensions.get::<crate::inbound::Loopback>().is_none() {
        app.0.auth.record_token_use(&key);
    }
    Ok(key)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn receipt_routes_preserve_single_and_batch_grants() {
        for (path, permission) in [
            ("/api/v2/projects/{project}/tasks", "create"),
            ("/api/v2/projects/{project}/tasks/bulk", "create_bulk"),
        ] {
            let alias = format!("{path}/with-receipt");
            assert_eq!(matched("POST", &alias).unwrap().1, permission);
            assert_eq!(matched("POST", path), matched("POST", &alias));
            assert!(matched("GET", &alias).is_none());
        }
    }
    #[test]
    fn search_is_a_username_only_on_write() {
        let path = "/api/v2/projects/{project}/users/search";
        assert_eq!(matched("GET", path).unwrap().1, "users_search");
        for verb in ["PUT", "DELETE"] {
            let s = matched(verb, path).unwrap();
            assert_eq!(s.0, "projects_users");
            assert_eq!(
                s,
                matched(verb, "/api/v2/projects/{project}/users/{username}").unwrap()
            );
        }
        assert!(matched("POST", path).is_none());
    }
    #[test]
    fn exact_path_and_method_only() {
        let mut seen = std::collections::BTreeSet::new();
        for row in all() {
            assert!(seen.insert((row.2, row.3)));
            assert_eq!(matched(row.2, &format!("/api/v2{}", row.3)), Some(row));
        }
        assert_eq!(
            matched("PATCH", "/api/v2/tasks/{task}/comments/{commentid}")
                .unwrap()
                .1,
            "update"
        );
        for path in ["/labels/{label}", "/tasks/{task}/routine", "/tasks/{task}"] {
            let path = format!("/api/v2{path}");
            let patch = matched("PATCH", &path).unwrap();
            let put = matched("PUT", &path).unwrap();
            assert_eq!(patch.2, "PATCH");
            assert_eq!(put.2, "PUT");
            assert_eq!((patch.0, patch.1), (put.0, put.1));
        }
        for (verb, path) in [
            ("PATCH", "/api/v2/tasks/bulk"),
            ("PATCH", "/api/v2/tasks/{task}/position"),
            ("PATCH", "/api/v2/tasks/{task}/read"),
            ("PATCH", "/api/v2/projects/{project}/backgrounds/upload"),
            ("HEAD", "/api/v2/tasks"),
            ("GET", "/api/v1/tasks"),
            ("DELETE", "/api/v2/tasks"),
            ("GET", "/api/v2/tasks/42"),
            ("GET", "/api/v2/tokens"),
            ("PUT", "/api/v2/projects/{project}/shares"),
        ] {
            assert!(matched(verb, path).is_none());
        }
    }
}
